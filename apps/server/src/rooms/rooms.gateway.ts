// src/meetings/meetings.gateway.ts
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from "@nestjs/websockets";
import { Server, Socket } from "socket.io";

@WebSocketGateway({
  cors: {
    origin: process.env.CLIENT_URL
      ? process.env.CLIENT_URL.split(",").map((o) => o.trim())
      : true,
    credentials: true,
  },
})
export class RoomsGateway {
  @WebSocketServer()
  server: Server;

  @SubscribeMessage("join_room")
  handleJoinRoom(
    @MessageBody() roomId: string,
    @ConnectedSocket() client: Socket,
  ) {
    client.join(`room_${roomId}`);
    console.log(
      `[Socket] Client ${client.id} joined room channel: room_${roomId}`,
    );
  }

  @SubscribeMessage("leave_room")
  handleLeaveRoom(
    @MessageBody() roomId: string,
    @ConnectedSocket() client: Socket,
  ) {
    client.leave(`room_${roomId}`);
    console.log(
      `[Socket] Client ${client.id} left room channel: room_${roomId}`,
    );
  }

  /**
   * Phát tín hiệu cập nhật phòng họp realtime tới các socket đang join room_${roomId}
   */
  notifyRoomUpdated(
    roomId: string,
    data: { type: string; [key: string]: any },
  ) {
    this.server.to(`room_${roomId}`).emit("room_updated", data);
  }

  /**
   * Phát sự kiện bất đồng bộ qua room cá nhân `user_${userId}` cho danh sách thành viên.
   * Đảm bảo client nhận được cập nhật kể cả khi không ở trong phòng (không join `room_${roomId}`).
   * Thực thi non-blocking qua setImmediate và dùng multi-room `server.to(rooms).emit(...)`
   * để Socket.IO chỉ serialize payload 1 lần duy nhất.
   */
  notifyUsersAsync(
    userIds: string[],
    event: string,
    payloadOrFactory: any | ((userId: string) => any),
  ): void {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueUserIds.length === 0) return;

    setImmediate(() => {
      try {
        if (!this.server) return;
        if (typeof payloadOrFactory === "function") {
          for (const uid of uniqueUserIds) {
            const payload = payloadOrFactory(uid);
            this.server.to(`user_${uid}`).emit(event, payload);
          }
        } else {
          const userRooms = uniqueUserIds.map((uid) => `user_${uid}`);
          this.server.to(userRooms).emit(event, payloadOrFactory);
        }
      } catch (err) {
        console.error(
          `[RoomsGateway] Failed to emit async event "${event}":`,
          err,
        );
      }
    });
  }

  /**
   * Phát tín hiệu cập nhật phòng/kênh bất đồng bộ tới từng user qua `user_${userId}`
   * Dùng sự kiện "user_room_updated" để client xử lý toàn cục (GlobalSocketListeners)
   * và chỉ cập nhật cache khi đã tồn tại cache trước đó.
   */
  notifyUsersRoomUpdatedAsync(
    userIds: string[],
    data: { type: string; roomId: string; [key: string]: any },
  ): void {
    this.notifyUsersAsync(userIds, "user_room_updated", data);
  }

  /**
   * Xử lý realtime khi chủ phòng xóa mềm một kênh:
   * 1. Rời toàn bộ socket đang subscribe kênh `channelId`
   * 2. Phát bất đồng bộ qua `user_${userId}` tới tất cả thành viên liên quan
   */
  notifyChannelDeletedAsync(
    channelId: string,
    userIds: string[],
    data: {
      type: "channel_deleted";
      roomId: string;
      channelId: string;
      channelName: string;
      deletedBy: string;
    },
  ): void {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    setImmediate(() => {
      try {
        if (!this.server) return;
        this.server.in(channelId).socketsLeave(channelId);
        if (uniqueUserIds.length > 0) {
          const userRooms = uniqueUserIds.map((uid) => `user_${uid}`);
          this.server.to(userRooms).emit("user_room_updated", data);
        }
      } catch (err) {
        console.error(
          `[RoomsGateway] Failed to broadcast channel_deleted for ${channelId}:`,
          err,
        );
      }
    });
  }

  /**
   * Xử lý khi user chủ động rời khỏi một kênh riêng tư:
   * 1. Buộc tất cả socket của user đó rời Socket.IO room của channel (socket.leave)
   *    → user sẽ không nhận thêm bất kỳ event nào của channel sau khi rời.
   * 2. Phát bất đồng bộ `user_room_updated(channel_member_left)` qua `user_${uid}` tới các thành viên liên quan
   *    → kể cả khi không ở trong phòng, cache vẫn cập nhật nếu đã từng fetch.
   */
  notifyUserLeftChannel(
    roomId: string,
    channelId: string,
    userId: string,
    data: { type: string; [key: string]: any },
    recipientUserIds?: string[],
  ) {
    // Buộc tất cả socket của user vừa rời khỏi Socket.IO room của kênh đó
    this.server.in(`user_${userId}`).socketsLeave(channelId);

    if (recipientUserIds && recipientUserIds.length > 0) {
      this.notifyUsersRoomUpdatedAsync(recipientUserIds, {
        ...data,
        roomId,
      });
    } else {
      // Fallback cũ nếu chưa truyền recipientUserIds
      this.server.to(`room_${roomId}`).emit("room_updated", data);
    }
  }

  /**
   * Thông báo trực tiếp cho người dùng vừa được thêm vào phòng
   * - Emit trực tiếp đến channel cá nhân của user: user_${targetUserId}
   * - Tự động cho tất cả các socket kết nối của user đó join vào room_${roomId}
   */
  notifyUserRoomAdded(targetUserId: string, roomId: string, payload: any) {
    // 1. Tự động join tất cả socket đang online của user vào room_${roomId}
    const userRoomName = `user_${targetUserId}`;
    this.server.in(userRoomName).socketsJoin(`room_${roomId}`);

    // 2. Emit sự kiện đến channel của user để client làm mới danh sách phòng và RTK cache
    this.server.to(userRoomName).emit("user_room_added", {
      roomId,
      addedUserId: targetUserId,
      room: payload,
    });
  }

  /**
   * Đồng bộ phòng mới (tạo mới hoặc tự tham gia) sang tất cả thiết bị khác của chính người dùng
   */
  notifyUserRoomSynced(
    targetUserId: string,
    room: any,
    action: "created" | "joined",
  ) {
    const userRoomName = `user_${targetUserId}`;
    const roomId = room?._id?.toString?.() || room?._id || "";
    if (roomId) {
      this.server.in(userRoomName).socketsJoin(`room_${roomId}`);
    }

    this.server.to(userRoomName).emit("user_room_synced", {
      action,
      roomId,
      room,
    });
  }

  /**
   * Đồng bộ khi chính người dùng rời phòng hoặc giải tán phòng sang tất cả thiết bị khác của họ
   * - Rời khỏi room_${roomId} trên tất cả socket đang online của user
   * - Phát sự kiện user_room_removed để client xóa cache và tự động thoát nếu đang đứng trong phòng
   */
  notifyUserRoomRemoved(
    targetUserId: string,
    roomId: string,
    reason: "left" | "disbanded",
    roomName?: string,
  ) {
    const userRoomName = `user_${targetUserId}`;
    this.server.in(userRoomName).socketsLeave(`room_${roomId}`);

    this.server.to(userRoomName).emit("user_room_removed", {
      roomId,
      reason,
      roomName,
    });
  }

  /**
   * Phát tín hiệu khi có file mới được upload vào kênh
   */
  notifyFileUploaded(roomId: string, channelId: string, file: any) {
    this.server.to(`room_${roomId}`).emit("room_updated", {
      type: "channel_file_uploaded",
      roomId,
      channelId,
      file,
    });
  }

  /**
   * Phát tín hiệu khi tệp trong kênh được đổi tên
   */
  notifyFileRenamed(
    roomId: string,
    channelId: string,
    fileId: string,
    newName: string,
  ) {
    this.server.to(`room_${roomId}`).emit("room_updated", {
      type: "channel_file_renamed",
      roomId,
      channelId,
      fileId,
      newName,
    });
  }

  /**
   * Phát tín hiệu khi tệp trong kênh bị xóa
   */
  notifyFileDeleted(roomId: string, channelId: string, fileId: string) {
    this.server.to(`room_${roomId}`).emit("room_updated", {
      type: "channel_file_deleted",
      roomId,
      channelId,
      fileId,
    });
  }

  /**
   * Phát tín hiệu khi tệp trong kênh được ghim
   */
  notifyFilePinned(
    roomId: string,
    channelId: string,
    fileId: string,
    userId: string,
  ) {
    this.server.to(`room_${roomId}`).emit("room_updated", {
      type: "channel_file_pinned",
      roomId,
      channelId,
      fileId,
      userId,
      isPinned: true,
    });
  }

  /**
   * Phát tín hiệu khi tệp trong kênh bị bỏ ghim
   */
  notifyFileUnpinned(
    roomId: string,
    channelId: string,
    fileId: string,
    userId: string,
  ) {
    this.server.to(`room_${roomId}`).emit("room_updated", {
      type: "channel_file_unpinned",
      roomId,
      channelId,
      fileId,
      userId,
      isPinned: false,
    });
  }
}
