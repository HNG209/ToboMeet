// src/meetings/meetings.gateway.ts
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayDisconnect,
} from "@nestjs/websockets";
import { Server, Socket } from "socket.io";

interface MlsMember {
  socketId: string;
  userId: string;
  isHost: boolean;
  leafIndex: number;
  joinedAt: number;
  inGroup: boolean;
  keyPackage?: any;
}

type PendingMlsOp =
  | {
      type: "add";
      socketId: string;
      userId: string;
      keyPackage: any;
    }
  | {
      type: "remove";
      removedUserId: string;
      removedLeafIndex: number;
    };

interface InFlightMlsOp {
  op: PendingMlsOp;
  committerSocketId: string;
  startedAt: number;
}

@WebSocketGateway({
  cors: {
    origin: process.env.CLIENT_URL
      ? process.env.CLIENT_URL.split(",").map((o) => o.trim())
      : true,
    credentials: true,
  },
})
export class MeetingsGateway implements OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  // Quản lý danh sách thành viên tham gia nhóm MLS trong từng cuộc họp
  // meetingCode -> Map<socketId, MlsMember>
  private mlsRoomMembers = new Map<string, Map<string, MlsMember>>();

  // Hàng đợi tuần tự các thao tác Add/Remove MLS theo từng phòng (Delivery Service serialization)
  private mlsPendingOps = new Map<string, PendingMlsOp[]>();
  private mlsInFlightOp = new Map<string, InFlightMlsOp>();
  private readonly MLS_OP_TIMEOUT_MS = 10_000;

  /**
   * Cơ chế tự chọn Committer (Đầu mối điều phối Commit trong phòng):
   * Chỉ chọn trong các thành viên ĐÃ thực sự ở trong nhóm MLS (inGroup === true)
   * và khác excludeSocketId:
   * 1. Ưu tiên Host của cuộc họp nếu Host đã ở trong nhóm MLS.
   * 2. Nếu chưa có Host trong nhóm, chọn thành viên inGroup có leafIndex nhỏ nhất (hoặc tham gia sớm nhất).
   */
  private getCommitter(
    meetingCode: string,
    excludeSocketId?: string,
  ): MlsMember | null {
    const members = this.mlsRoomMembers.get(meetingCode);
    if (!members || members.size === 0) return null;

    const list = Array.from(members.values()).filter(
      (m) => m.inGroup && m.socketId !== excludeSocketId,
    );
    if (list.length === 0) return null;

    const host = list.find((m) => m.isHost);
    if (host) return host;

    list.sort((a, b) => {
      if (a.leafIndex !== b.leafIndex) return a.leafIndex - b.leafIndex;
      return a.joinedAt - b.joinedAt;
    });
    return list[0] || null;
  }

  /**
   * Gửi mls:commit_received chỉ tới các thành viên ĐÃ ở trong nhóm MLS (inGroup === true),
   * loại trừ Committer và thành viên mới (người nhận Welcome).
   */
  private broadcastCommitToGroup(
    meetingCode: string,
    committerSocketId: string,
    commitMessage: any,
    excludeSocketId?: string,
  ) {
    const members = this.mlsRoomMembers.get(meetingCode);
    if (!members) return;

    for (const member of members.values()) {
      if (
        member.inGroup &&
        member.socketId !== committerSocketId &&
        member.socketId !== excludeSocketId
      ) {
        this.server.to(member.socketId).emit("mls:commit_received", {
          commitMessage,
        });
      }
    }
  }

  /**
   * Đưa thao tác Add/Remove vào hàng đợi của phòng và xử lý tuần tự từng Epoch một
   */
  private enqueueMlsOp(meetingCode: string, op: PendingMlsOp) {
    let queue = this.mlsPendingOps.get(meetingCode);
    if (!queue) {
      queue = [];
      this.mlsPendingOps.set(meetingCode, queue);
    }
    queue.push(op);
    this.processNextMlsOp(meetingCode);
  }

  private processNextMlsOp(meetingCode: string) {
    const roomMembers = this.mlsRoomMembers.get(meetingCode);
    if (!roomMembers || roomMembers.size === 0) {
      this.mlsPendingOps.delete(meetingCode);
      this.mlsInFlightOp.delete(meetingCode);
      return;
    }

    const inFlight = this.mlsInFlightOp.get(meetingCode);
    if (inFlight) {
      const isTimedOut = Date.now() - inFlight.startedAt > this.MLS_OP_TIMEOUT_MS;
      const committerStillPresent = roomMembers.has(inFlight.committerSocketId);
      if (!isTimedOut && committerStillPresent) {
        return; // Đang có Commit chạy, chờ hoàn tất rồi mới chạy lệnh tiếp theo
      }
      console.warn(
        `[MLS] Thao tác in-flight (${inFlight.op.type}) trên phòng ${meetingCode} đã hết hạn hoặc Committer mất kết nối, giải phóng hàng đợi.`,
      );
      this.mlsInFlightOp.delete(meetingCode);
    }

    const queue = this.mlsPendingOps.get(meetingCode);
    if (!queue || queue.length === 0) return;

    while (queue.length > 0) {
      const op = queue.shift()!;

      if (op.type === "add") {
        const target = roomMembers.get(op.socketId);
        // Bỏ qua nếu thành viên đã rời phòng hoặc đã vào nhóm rồi
        if (!target || target.inGroup) continue;

        const committer = this.getCommitter(meetingCode, op.socketId);
        if (!committer) {
          // Không còn thành viên inGroup nào (VD: Creator cũ rời phòng trước khi kịp Add)
          // -> Thăng cấp thành viên đang chờ này thành Creator mới
          target.inGroup = true;
          target.leafIndex = 0;
          console.log(
            `[MLS] Không còn thành viên inGroup trong ${meetingCode}, thăng cấp ${target.userId} (${target.socketId}) làm Creator mới.`,
          );
          this.server.to(target.socketId).emit("mls:designated_as_creator", {
            meetingCode,
            leafIndex: 0,
          });
          // Tiếp tục vòng lặp để Add các thành viên đang chờ phía sau (nếu có)
          continue;
        }

        this.mlsInFlightOp.set(meetingCode, {
          op,
          committerSocketId: committer.socketId,
          startedAt: Date.now(),
        });

        console.log(
          `[MLS] Chọn Committer ${committer.userId} (${committer.socketId}, isHost=${committer.isHost}) để commit Add cho ${op.userId} (${op.socketId})`,
        );
        this.server.to(committer.socketId).emit("mls:request_add_member", {
          newMemberSocketId: op.socketId,
          userId: op.userId,
          leafIndex: target.leafIndex,
          keyPackage: target.keyPackage ?? op.keyPackage,
        });
        return;
      }

      if (op.type === "remove") {
        const committer = this.getCommitter(meetingCode);
        if (!committer) continue;

        this.mlsInFlightOp.set(meetingCode, {
          op,
          committerSocketId: committer.socketId,
          startedAt: Date.now(),
        });

        console.log(
          `[MLS] Chọn Committer ${committer.userId} (${committer.socketId}) để commit Remove cho ${op.removedUserId} (leafIndex: ${op.removedLeafIndex})`,
        );
        this.server.to(committer.socketId).emit("mls:request_remove_member", {
          removedUserId: op.removedUserId,
          removedLeafIndex: op.removedLeafIndex,
        });
        return;
      }
    }
  }

  /**
   * Dọn dẹp một socket khỏi nhóm MLS của phòng cụ thể và kích hoạt Remove / bầu lại Committer nếu cần
   */
  private removeSocketFromMlsRoom(meetingCode: string, socketId: string) {
    const members = this.mlsRoomMembers.get(meetingCode);
    if (!members || !members.has(socketId)) return;

    const removedMember = members.get(socketId)!;
    members.delete(socketId);

    console.log(
      `[MLS] Thành viên ${removedMember.userId} (socket ${socketId}, leafIndex: ${removedMember.leafIndex}, inGroup: ${removedMember.inGroup}) đã rời khỏi ${meetingCode}`,
    );

    // Xóa các thao tác Add đang chờ dành cho chính socket vừa rời
    const queue = this.mlsPendingOps.get(meetingCode);
    if (queue) {
      this.mlsPendingOps.set(
        meetingCode,
        queue.filter((op) => !(op.type === "add" && op.socketId === socketId)),
      );
    }

    // Kiểm tra xem socket vừa rời có đang liên quan tới thao tác in-flight không
    const inFlight = this.mlsInFlightOp.get(meetingCode);
    if (inFlight) {
      if (inFlight.op.type === "add" && inFlight.op.socketId === socketId) {
        // Người đang được Add vừa ngắt kết nối -> hủy trạng thái in-flight
        this.mlsInFlightOp.delete(meetingCode);
      } else if (inFlight.committerSocketId === socketId) {
        // Committer đang tạo Commit giữa chừng thì ngắt kết nối -> đưa lại thao tác lên đầu hàng đợi để Committer mới xử lý
        this.mlsInFlightOp.delete(meetingCode);
        const currentQueue = this.mlsPendingOps.get(meetingCode) || [];
        currentQueue.unshift(inFlight.op);
        this.mlsPendingOps.set(meetingCode, currentQueue);
      }
    }

    if (members.size === 0) {
      this.mlsRoomMembers.delete(meetingCode);
      this.mlsPendingOps.delete(meetingCode);
      this.mlsInFlightOp.delete(meetingCode);
      return;
    }

    const nextCommitter = this.getCommitter(meetingCode);
    if (nextCommitter) {
      this.server.to(nextCommitter.socketId).emit("mls:role_assigned", {
        isCommitter: true,
      });
    }

    // Chỉ tạo Commit Remove nếu thành viên đó thực sự đã được Add vào cây MLS
    if (removedMember.inGroup) {
      this.enqueueMlsOp(meetingCode, {
        type: "remove",
        removedUserId: removedMember.userId,
        removedLeafIndex: removedMember.leafIndex,
      });
    } else {
      this.processNextMlsOp(meetingCode);
    }
  }

  handleDisconnect(client: Socket) {
    // Dọn dẹp thành viên MLS khi socket ngắt kết nối khỏi tất cả các phòng đang tham gia
    for (const [meetingCode, members] of Array.from(
      this.mlsRoomMembers.entries(),
    )) {
      if (members.has(client.id)) {
        this.removeSocketFromMlsRoom(meetingCode, client.id);
      }
    }
  }

  // Khi User bấm vào 1 kênh ở Frontend, sẽ gửi event này lên
  @SubscribeMessage("join_channel")
  handleJoinChannel(
    @MessageBody() channelId: string,
    @ConnectedSocket() client: Socket,
  ) {
    client.join(channelId);
    console.log(`[Socket] Client ${client.id} joined channel: ${channelId}`);
  }

  // Khi User chuyển kênh khác, gửi event rời kênh cũ
  @SubscribeMessage("leave_channel")
  handleLeaveChannel(
    @MessageBody() channelId: string,
    @ConnectedSocket() client: Socket,
  ) {
    client.leave(channelId);
  }

  /**
   * Khi User truy cập vào phòng meeting (meeting/:code), đăng ký socket vào room của meeting
   */
  @SubscribeMessage("join_meeting")
  handleJoinMeeting(
    @MessageBody() data: { meetingCode: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const meetingCode = typeof data === "string" ? data : data?.meetingCode;
    if (meetingCode) {
      const room = `meeting:${meetingCode}`;
      client.join(room);
      console.log(`[Socket] Client ${client.id} joined meeting room: ${room}`);
    }
  }

  /**
   * Kiểm tra xem phòng họp có đang có nhóm MLS hoạt động hay không
   */
  hasActiveMlsGroup(meetingCode: string): boolean {
    const members = this.mlsRoomMembers.get(meetingCode);
    return Boolean(members && members.size > 0);
  }

  /**
   * Khi User ở màn hình Lobby chuẩn bị vào phòng -> lắng nghe trạng thái phòng realtime
   * (tách biệt với join_meeting/leave_meeting để không ảnh hưởng tới trạng thái MLS)
   */
  @SubscribeMessage("join_meeting_lobby")
  handleJoinMeetingLobby(
    @MessageBody() data: { meetingCode: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const meetingCode = typeof data === "string" ? data : data?.meetingCode;
    if (meetingCode) {
      client.join(`meeting_lobby:${meetingCode}`);
    }
  }

  @SubscribeMessage("leave_meeting_lobby")
  handleLeaveMeetingLobby(
    @MessageBody() data: { meetingCode: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const meetingCode = typeof data === "string" ? data : data?.meetingCode;
    if (meetingCode) {
      client.leave(`meeting_lobby:${meetingCode}`);
    }
  }

  /**
   * Khi User rời phòng meeting (chỉ rời room socket cho poll/sự kiện chung;
   * KHÔNG xóa trạng thái MLS tại đây để tránh React StrictMode unmount/remount của RoomContentGuard xóa nhầm Creator MLS)
   */
  @SubscribeMessage("leave_meeting")
  handleLeaveMeeting(
    @MessageBody() data: { meetingCode: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const meetingCode = typeof data === "string" ? data : data?.meetingCode;
    if (meetingCode) {
      const room = `meeting:${meetingCode}`;
      client.leave(room);
      console.log(`[Socket] Client ${client.id} left meeting room: ${room}`);
    }
  }

  /**
   * Client chủ động rời khỏi nhóm MLS (chỉ gọi khi người dùng thực sự bấm rời phòng họp)
   */
  @SubscribeMessage("mls:leave_member")
  handleMlsLeaveMember(
    @MessageBody() data: { meetingCode: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const meetingCode = typeof data === "string" ? data : data?.meetingCode;
    if (!meetingCode) return;
    this.removeSocketFromMlsRoom(meetingCode, client.id);
  }

  // -------------------------------------------------------------
  // MLS E2EE DELIVERY SERVICE HANDLERS
  // -------------------------------------------------------------

  /**
   * Client sẵn sàng tham gia nhóm MLS, gửi KeyPackage lên BE.
   * BE kiểm tra: nếu chưa có thành viên nào inGroup -> Gán làm Group Creator.
   * Nếu đã có nhóm -> Thêm vào hàng đợi để Committer (đã inGroup) tạo Commit & Welcome.
   */
  @SubscribeMessage("mls:init_member")
  handleMlsInitMember(
    @MessageBody()
    data: {
      meetingCode: string;
      userId: string;
      isHost: boolean;
      keyPackage: any;
    },
    @ConnectedSocket() client: Socket,
  ) {
    const { meetingCode, userId, isHost, keyPackage } = data;
    if (!meetingCode || !userId) return;

    // Đảm bảo socket tham gia room meeting ngay lập tức
    client.join(`meeting:${meetingCode}`);

    let roomMembers = this.mlsRoomMembers.get(meetingCode);
    if (!roomMembers) {
      roomMembers = new Map();
      this.mlsRoomMembers.set(meetingCode, roomMembers);
    }

    // Chống đăng ký trùng từ cùng một socket (VD: React StrictMode hoặc cập nhật isHost)
    const existing = roomMembers.get(client.id);
    if (existing) {
      existing.isHost = isHost;
      if (keyPackage) {
        existing.keyPackage = keyPackage;
      }
      if (existing.inGroup) {
        console.log(
          `[MLS] Bỏ qua mls:init_member trùng lặp cho thành viên đã inGroup ${userId} (socket ${client.id}, isHost: ${isHost})`,
        );
        return;
      }
      // Nếu đang chờ trong hàng đợi, cập nhật KeyPackage mới nhất rồi xử lý hàng đợi
      const queue = this.mlsPendingOps.get(meetingCode);
      if (queue) {
        for (const op of queue) {
          if (op.type === "add" && op.socketId === client.id && keyPackage) {
            op.keyPackage = keyPackage;
          }
        }
      }
      this.processNextMlsOp(meetingCode);
      return;
    }

    const hasActiveGroup = Array.from(roomMembers.values()).some(
      (m) => m.inGroup,
    );

    if (!hasActiveGroup) {
      const creator: MlsMember = {
        socketId: client.id,
        userId,
        isHost,
        leafIndex: 0,
        joinedAt: Date.now(),
        inGroup: true,
        keyPackage,
      };
      roomMembers.set(client.id, creator);

      console.log(
        `[MLS] Thành viên đầu tiên ${userId} (socket ${client.id}, isHost: ${isHost}) được chỉ định làm Creator cho ${meetingCode}`,
      );

      client.emit("mls:designated_as_creator", {
        meetingCode,
        leafIndex: 0,
      });

      this.processNextMlsOp(meetingCode);
    } else {
      const newMember: MlsMember = {
        socketId: client.id,
        userId,
        isHost,
        leafIndex: -1, // Sẽ được cập nhật theo leafIndex thực tế từ Committer sau khi Add
        joinedAt: Date.now(),
        inGroup: false,
        keyPackage,
      };
      roomMembers.set(client.id, newMember);

      console.log(
        `[MLS] Thành viên mới ${userId} (socket ${client.id}, isHost: ${isHost}) đăng ký vào hàng đợi Add của ${meetingCode}`,
      );

      this.enqueueMlsOp(meetingCode, {
        type: "add",
        socketId: client.id,
        userId,
        keyPackage,
      });
    }
  }

  /**
   * Committer hoàn tất việc tạo Commit & Welcome message cho thành viên mới:
   * 1. Cập nhật trạng thái inGroup = true và leafIndex thực tế cho thành viên mới.
   * 2. Gửi Welcome message bí mật riêng cho thành viên mới gia nhập.
   * 3. Gửi Commit message CHỈ cho các thành viên đã inGroup còn lại (loại trừ committer và thành viên mới).
   * 4. Giải phóng hàng đợi và xử lý thao tác tiếp theo.
   */
  @SubscribeMessage("mls:submit_add_commit")
  handleSubmitAddCommit(
    @MessageBody()
    data: {
      meetingCode: string;
      targetSocketId: string;
      welcomeMessage: any;
      commitMessage: any;
      assignedLeafIndex?: number;
    },
    @ConnectedSocket() client: Socket,
  ) {
    const {
      meetingCode,
      targetSocketId,
      welcomeMessage,
      commitMessage,
      assignedLeafIndex,
    } = data;
    if (!meetingCode) return;

    const roomMembers = this.mlsRoomMembers.get(meetingCode);
    if (roomMembers && targetSocketId) {
      const targetMember = roomMembers.get(targetSocketId);
      if (targetMember) {
        targetMember.inGroup = true;
        if (typeof assignedLeafIndex === "number" && assignedLeafIndex >= 0) {
          targetMember.leafIndex = assignedLeafIndex;
        } else if (targetMember.leafIndex < 0) {
          const maxLeaf = Math.max(
            -1,
            ...Array.from(roomMembers.values())
              .filter((m) => m.socketId !== targetSocketId && m.leafIndex >= 0)
              .map((m) => m.leafIndex),
          );
          targetMember.leafIndex = maxLeaf + 1;
        }
        console.log(
          `[MLS] Thành viên ${targetMember.userId} (socket ${targetSocketId}, isHost: ${targetMember.isHost}) đã vào nhóm ${meetingCode} tại leafIndex ${targetMember.leafIndex}`,
        );
      }
    }

    // 1. Chuyển riêng Welcome message cho thành viên mới
    if (targetSocketId) {
      this.server.to(targetSocketId).emit("mls:welcome_received", {
        welcomeMessage,
      });
    }

    // 2. Chỉ gửi Commit cho các thành viên đã inGroup khác (loại trừ committer và targetSocketId)
    this.broadcastCommitToGroup(
      meetingCode,
      client.id,
      commitMessage,
      targetSocketId,
    );

    // 3. Giải phóng thao tác in-flight và xử lý thao tác kế tiếp trong hàng đợi
    const inFlight = this.mlsInFlightOp.get(meetingCode);
    if (inFlight && inFlight.committerSocketId === client.id) {
      this.mlsInFlightOp.delete(meetingCode);
    }
    this.processNextMlsOp(meetingCode);
  }

  /**
   * Committer gửi Commit sau khi Remove một thành viên
   */
  @SubscribeMessage("mls:submit_remove_commit")
  handleSubmitRemoveCommit(
    @MessageBody()
    data: {
      meetingCode: string;
      commitMessage: any;
    },
    @ConnectedSocket() client: Socket,
  ) {
    const { meetingCode, commitMessage } = data;
    if (!meetingCode) return;

    // Gửi Commit cho các thành viên đã inGroup còn lại (loại trừ committer)
    this.broadcastCommitToGroup(meetingCode, client.id, commitMessage);

    const inFlight = this.mlsInFlightOp.get(meetingCode);
    if (inFlight && inFlight.committerSocketId === client.id) {
      this.mlsInFlightOp.delete(meetingCode);
    }
    this.processNextMlsOp(meetingCode);
  }

  /**
   * Committer báo lỗi khi tạo Commit để giải phóng hàng đợi, tránh treo phòng
   */
  @SubscribeMessage("mls:commit_failed")
  handleCommitFailed(
    @MessageBody()
    data: {
      meetingCode: string;
      reason?: string;
    },
    @ConnectedSocket() client: Socket,
  ) {
    const { meetingCode, reason } = data || {};
    if (!meetingCode) return;

    console.warn(
      `[MLS] Committer ${client.id} báo lỗi commit trên phòng ${meetingCode}: ${reason || "unknown"}`,
    );

    const inFlight = this.mlsInFlightOp.get(meetingCode);
    if (inFlight && inFlight.committerSocketId === client.id) {
      this.mlsInFlightOp.delete(meetingCode);
    }
    this.processNextMlsOp(meetingCode);
  }

  /**
   * Cập nhật trạng thái cuộc họp mới cho tất cả người dùng trong kênh
   */
  notifyMeetingStatus(
    channelId: string,
    data: { isOngoing: boolean; meetingCode?: string },
  ) {
    if (!channelId) return;
    this.server.to(channelId).emit("meeting_status_changed", data);
  }

  /**
   * Cập nhật trạng thái phòng realtime tới những người đang đứng chờ ở màn hình Lobby
   */
  notifyMeetingLobbyStatus(
    meetingCode: string,
    data: { isOngoing: boolean; isE2EE?: boolean; meetingCode: string },
  ) {
    if (!meetingCode) return;
    this.server
      .to(`meeting_lobby:${meetingCode}`)
      .emit("meeting_lobby_status_changed", data);
  }

  /**
   * Broadcast các sự kiện bình chọn tới phòng meeting tương ứng
   */
  notifyPollCreated(meetingCode: string, poll: any) {
    this.server.to(`meeting:${meetingCode}`).emit("poll_created", poll);
  }

  notifyPollVoted(meetingCode: string, poll: any) {
    this.server.to(`meeting:${meetingCode}`).emit("poll_voted", poll);
  }

  notifyPollClosed(meetingCode: string, poll: any) {
    this.server.to(`meeting:${meetingCode}`).emit("poll_closed", poll);
  }

  notifyPollDeleted(meetingCode: string, pollId: string) {
    this.server.to(`meeting:${meetingCode}`).emit("poll_deleted", { pollId });
  }
}
