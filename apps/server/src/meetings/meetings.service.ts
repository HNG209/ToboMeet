// src/meetings/meetings.service.ts
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Meeting, MeetingDocument } from "./schemas/meeting.schema";
import { User, UserDocument } from "../users/schemas/user.schema";
import {
  AccessToken,
  RoomServiceClient,
  TrackType,
  Room as LiveKitRoom,
  TrackSource,
  AgentDispatchClient,
} from "livekit-server-sdk";
import { Room, RoomDocument } from "../rooms/schemas/room.schema";
import {
  ErrorCode,
  LivekitRoomMetadata,
  MainRoomMetadata,
  MeetingDeviceStatus,
  MeetingJoinResponse,
  MeetingSessionResponse,
  PageResponse,
  ParticipantMetadata,
  PresignedUploadResponse,
  RoomMemberStatus,
} from "@tobomeet/shared/types";
import { MeetingsGateway } from "./meetings.gateway";
import { AppException } from "../core/exceptions/app.exception";
import { R2StorageService } from "../r2-storage/r2-storage.service";
import { isLoadTestMode, createMockLiveKitProxy } from "./utils/mock-livekit.util";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  MeetingSession,
  MeetingSessionDocument,
} from "./schemas/meeting-session.schema";
import { Attendance, AttendanceDocument } from "./schemas/attendance.schema";
import { RedisService } from "../redis/redis.service";

@Injectable()
export class MeetingsService {
  private livekitRoomService: RoomServiceClient;
  private agentDispatchClient: AgentDispatchClient | null = null;
  private readonly MEETING_CHAT_FOLDER = "meeting-chat";
  private readonly STT_AGENT_NAME = "stt-transcriber";
  constructor(
    private eventEmitter: EventEmitter2,
    private readonly r2StorageService: R2StorageService,
    private readonly redisService: RedisService,
    @InjectModel(Meeting.name) private meetingModel: Model<MeetingDocument>,
    @InjectModel(MeetingSession.name)
    private sessionModel: Model<MeetingSessionDocument>,
    @InjectModel(Attendance.name)
    private attendanceModel: Model<AttendanceDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Room.name) private roomModel: Model<RoomDocument>,
    private readonly meetingsGateway: MeetingsGateway,
  ) {
    const livekitHost = process.env.LIVEKIT_API_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;

    if (isLoadTestMode()) {
      this.livekitRoomService = createMockLiveKitProxy<RoomServiceClient>("MeetingsService");
      this.agentDispatchClient = createMockLiveKitProxy<AgentDispatchClient>("MeetingsService.AgentDispatch");
    } else if (livekitHost && apiKey && apiSecret) {
      this.livekitRoomService = new RoomServiceClient(
        livekitHost,
        apiKey,
        apiSecret,
      );

      this.agentDispatchClient = new AgentDispatchClient(
        livekitHost,
        apiKey,
        apiSecret,
      );
    }
  }

  /**
   * Lấy hoặc tạo mới session ongoing an toàn trước race condition (E11000).
   */
  private async findOrCreateOngoingSession(
    meetingCode: string,
  ): Promise<string> {
    const existing = await this.sessionModel
      .findOne({ meetingCode, status: "ongoing" })
      .select("_id")
      .lean()
      .exec();
    if (existing) return existing._id.toString();

    try {
      const created = await this.sessionModel.create({
        meetingCode,
        status: "ongoing",
      });
      return created._id.toString();
    } catch {
      const fallback = await this.sessionModel
        .findOne({ meetingCode, status: "ongoing" })
        .select("_id")
        .lean()
        .exec();
      if (fallback) return fallback._id.toString();
      throw new AppException(ErrorCode.SERVER_ERROR);
    }
  }

  /**
   * Tính role và quyền start đồng bộ từ meeting + roomDoc đã tải sẵn (tránh query lặp DB).
   */
  private computeRoleFromDocs(
    meeting: Pick<Meeting, "type" | "ownerId" | "roomId" | "channelId">,
    userId: string,
    roomDoc?: any,
  ): { role: string; hasAdminPowers: boolean; canStart: boolean } {
    if (meeting.type === "personal") {
      const isOwner = meeting.ownerId === userId;
      return {
        role: isOwner ? "owner" : "guest",
        hasAdminPowers: isOwner,
        canStart: isOwner,
      };
    }

    if (!meeting.roomId || !meeting.channelId || !roomDoc) {
      return { role: "guest", hasAdminPowers: false, canStart: false };
    }

    const role = this.getUserRoleInChannel(roomDoc, meeting.channelId, userId);
    return {
      role,
      hasAdminPowers: role === "owner" || role === "admin",
      canStart: role === "owner" || role === "admin" || role === "member",
    };
  }

  async joinMeeting(
    meetingCode: string,
    userId: string,
    deviceId: string,
    displayName?: string,
    forceSwitch = false,
    allowStart = false,
    skipWaitingRoom = false,
    isE2EE = false,
    isReturningFromBreakout = false,
  ): Promise<MeetingJoinResponse> {
    if (this.isBreakoutRoomCode(meetingCode)) {
      throw new AppException(ErrorCode.INVALID_BREAKOUT_ROOM);
    }

    const apiKey =
      process.env.LIVEKIT_API_KEY ||
      (isLoadTestMode() ? "mock_livekit_api_key_load_test" : "");
    const apiSecret =
      process.env.LIVEKIT_API_SECRET ||
      (isLoadTestMode() ? "mock_livekit_api_secret_load_test_32chars" : "");

    if (!apiKey || !apiSecret) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    // Đợt 1: Tải song song meeting, user và kiểm tra trạng thái phòng LiveKit
    const [meeting, user, initialLivekitRoom] = await Promise.all([
      this.meetingModel.findOne({ meetingCode }).lean().exec(),
      this.userModel
        .findOne({ supabaseId: userId })
        .select("displayName avatarUrl")
        .lean()
        .exec(),
      this.isRoomActive(meetingCode),
    ]);

    if (!meeting) {
      throw new AppException(ErrorCode.MEETING_NOT_FOUND);
    }

    const finalDisplayName = displayName || user?.displayName || "Người dùng ẩn danh";
    const avatarUrl = user?.avatarUrl || "";
    let livekitRoom: LiveKitRoom | null = initialLivekitRoom;

    // Đợt 2: Tải song song thông tin phòng/chủ phòng (1 lần duy nhất), participants và ongoing session
    const [roomDoc, ownerUser, initialParticipants, initialOngoingSession] =
      await Promise.all([
        meeting.type === "channel" && meeting.roomId
          ? this.roomModel
              .findById(meeting.roomId)
              .select("name ownerId channels members isDeleted")
              .lean()
              .exec()
          : Promise.resolve(null),
        meeting.type === "personal" && meeting.ownerId
          ? meeting.ownerId === userId
            ? Promise.resolve(user)
            : this.userModel
                .findOne({ supabaseId: meeting.ownerId })
                .select("displayName")
                .lean()
                .exec()
          : Promise.resolve(null),
        livekitRoom && this.livekitRoomService
          ? this.livekitRoomService
              .listParticipants(meeting.meetingCode)
              .catch(() => [])
          : Promise.resolve([]),
        livekitRoom
          ? this.sessionModel
              .findOne({ meetingCode: meeting.meetingCode, status: "ongoing" })
              .select("_id")
              .lean()
              .exec()
          : Promise.resolve(null),
      ]);

    const participants: any[] = initialParticipants || [];

    // Tính tên phòng/kênh và quyền tham gia ngay từ dữ liệu đã tải
    let channelName: string | undefined;
    let ownerName: string | undefined;
    let roomTitle = "";

    if (meeting.type === "personal") {
      if (meeting.ownerId) {
        ownerName = ownerUser?.displayName || "Người dùng";
      }
      roomTitle = ownerName
        ? `Cuộc họp cá nhân của ${ownerName}`
        : "Cuộc họp cá nhân";
    } else if (meeting.type === "channel") {
      if (!roomDoc || roomDoc.isDeleted === true) {
        throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
      }
      const channel = roomDoc.channels?.find(
        (c: any) =>
          c._id?.toString() === meeting.channelId?.toString() &&
          c.isDeleted !== true,
      );
      if (!channel) {
        throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
      }
      channelName = channel.name || roomDoc.name || "Kênh";
      roomTitle = channelName || "Cuộc họp kênh";
    }

    const { role, hasAdminPowers, canStart } = this.computeRoleFromDocs(
      meeting,
      userId,
      roomDoc,
    );

    const isAgentParticipant = (p: any) => {
      const id = p.identity || "";
      const name = p.name || "";
      return (
        id.startsWith("EG_") ||
        id.startsWith("agent-") ||
        id.includes(this.STT_AGENT_NAME) ||
        name.includes(this.STT_AGENT_NAME) ||
        p.kind === 2 ||
        Boolean(p.isAgent)
      );
    };

    let hasAgent = false;
    let isSwitchingFromJoined = false;

    if (livekitRoom && this.livekitRoomService && participants.length > 0) {
      const humanParticipantsCount = participants.filter(
        (p) => !isAgentParticipant(p) && !this.isWaitingParticipant(p),
      ).length;
      hasAgent = participants.some((p) => isAgentParticipant(p));

      // Chỉ kiểm tra breakout khi còn mỗi Agent trong phòng (không gọi thừa ở luồng join thường)
      if (
        humanParticipantsCount === 0 &&
        hasAgent &&
        !isReturningFromBreakout
      ) {
        const hasActiveBreakout = await this.hasActiveBreakoutRooms(
          meeting.meetingCode,
          livekitRoom,
        );
        if (!hasActiveBreakout) {
          throw new AppException(ErrorCode.MEETING_CLOSING);
        }
      }

      // Chặn user đang join ở thiết bị khác và kiểm tra phòng đầy
      const existingParticipant = participants.find((p) => p.identity === userId);
      const isAlreadyInThisRoom = Boolean(existingParticipant);

      if (isAlreadyInThisRoom && !forceSwitch) {
        throw new AppException(ErrorCode.ALREADY_IN_MEETING);
      }

      if (
        isAlreadyInThisRoom &&
        forceSwitch &&
        !this.isWaitingParticipant(existingParticipant)
      ) {
        isSwitchingFromJoined = true;
      }

      const nonAgentParticipants = participants.filter(
        (p) => !isAgentParticipant(p),
      );
      if (!isAlreadyInThisRoom && nonAgentParticipants.length >= 100) {
        throw new AppException(ErrorCode.MEETING_FULL);
      }
    }

    // Quản lý Session & Khởi tạo phòng LiveKit (bọc Redis Lock khi cần tạo phòng mới để chống race condition)
    let currentSessionId = initialOngoingSession?._id?.toString() || "";
    let didStartNewMeeting = false;

    if (!livekitRoom) {
      const lockKey = `meeting:join-start-lock:${meeting.meetingCode}`;
      const lockToken = await this.redisService.acquireLock(lockKey, 6000, 5000, 50);

      try {
        // Double-check sau khi giữ lock (phòng trường hợp request khác vừa tạo xong ngay trước đó)
        livekitRoom = await this.isRoomActive(meeting.meetingCode);

        if (!livekitRoom) {
          const hasActiveBreakout = isReturningFromBreakout
            ? true
            : await this.hasActiveBreakoutRooms(meeting.meetingCode, null);

          const existingOngoingSession = hasActiveBreakout
            ? await this.sessionModel
                .findOne({ meetingCode: meeting.meetingCode, status: "ongoing" })
                .select("_id")
                .lean()
                .exec()
            : null;

          const isRestoringMainRoomForBreakout = Boolean(existingOngoingSession);
          const isMeetingStarting = !isRestoringMainRoomForBreakout;

          if (isMeetingStarting) {
            if (!allowStart) {
              throw new AppException(ErrorCode.MEETING_NOT_STARTED_OR_ENDED);
            }
            if (!canStart) {
              throw new AppException(ErrorCode.INVALID_PERMISSION);
            }

            // Chỉ đóng session cũ còn treo khi chắc chắn đang nắm lock & chưa có phòng LiveKit
            if (lockToken) {
              await this.sessionModel.updateMany(
                { meetingCode: meeting.meetingCode, status: "ongoing" },
                { $set: { status: "ended", endedAt: new Date() } },
              );
            }

            currentSessionId = await this.findOrCreateOngoingSession(
              meeting.meetingCode,
            );
            didStartNewMeeting = true;
          } else {
            currentSessionId = existingOngoingSession!._id.toString();
          }

          if (this.livekitRoomService) {
            try {
              livekitRoom = await this.livekitRoomService.createRoom({
                name: meeting.meetingCode,
                emptyTimeout: 5 * 60,
                departureTimeout: 5 * 60,
                metadata: JSON.stringify({
                  roomName: roomTitle,
                  roomType: "main",
                  meetingType:
                    meeting.type === "personal" ? "personal" : "channel",
                  sessionId: currentSessionId,
                  isWaitingRoomEnabled: false,
                  isChatEnabled: true,
                  approvalPermission: "admin_only",
                  isE2EE: Boolean(isE2EE),
                  channelName,
                  ownerName,
                } as MainRoomMetadata),
              });

              // Chạy nền việc điều phối STT agent để không chặn tốc độ vào phòng
              if (!isE2EE) {
                this.dispatchSttAgent(
                  meeting.meetingCode,
                  currentSessionId,
                ).catch((err) => {
                  console.warn("Lỗi dispatch STT agent khi tạo phòng:", err?.message);
                });
              }
            } catch (e) {
              console.error("Lỗi tạo phòng LiveKit:", e);
            }
          }
        } else {
          // Request khác vừa tạo phòng xong trong lúc ta chờ lock -> dùng chung session hiện tại
          currentSessionId = await this.findOrCreateOngoingSession(
            meeting.meetingCode,
          );
        }
      } finally {
        await this.redisService.releaseLock(lockKey, lockToken);
      }
    } else {
      // Cuộc họp đang diễn ra: lấy/tạo session an toàn nếu thiếu
      if (!currentSessionId) {
        currentSessionId = await this.findOrCreateOngoingSession(
          meeting.meetingCode,
        );
      }

      // Kiểm tra & bổ sung metadata còn thiếu (đọc trạng thái E2EE trực tiếp từ LiveKit room metadata)
      const hasActiveMls = this.meetingsGateway.hasActiveMlsGroup(
        meeting.meetingCode,
      );
      let roomIsE2EE = hasActiveMls;
      try {
        let meta: any = {};
        if (livekitRoom.metadata) {
          meta = JSON.parse(livekitRoom.metadata);
          if (typeof meta.isE2EE === "boolean") {
            roomIsE2EE = meta.isE2EE;
          }
        }

        let needsUpdate = false;
        if (typeof meta.isE2EE !== "boolean" && roomIsE2EE) {
          meta.isE2EE = true;
          needsUpdate = true;
        }
        if (!meta.roomName && roomTitle) {
          meta.roomName = roomTitle;
          needsUpdate = true;
        }
        if (!meta.channelName && channelName) {
          meta.channelName = channelName;
          needsUpdate = true;
        }
        if (!meta.ownerName && ownerName) {
          meta.ownerName = ownerName;
          needsUpdate = true;
        }
        if (!meta.meetingType) {
          meta.meetingType = meeting.type === "personal" ? "personal" : "channel";
          needsUpdate = true;
        }

        if (needsUpdate && this.livekitRoomService) {
          const newMetaStr = JSON.stringify(meta);
          await this.livekitRoomService.updateRoomMetadata(
            meeting.meetingCode,
            newMetaStr,
          );
          livekitRoom.metadata = newMetaStr;
        }
      } catch (err) {
        console.warn("Lỗi kiểm tra/cập nhật metadata phòng:", err);
      }

      // Chỉ chạy nền ensure STT agent nếu phòng không E2EE và chưa thấy Agent trong phòng
      if (!roomIsE2EE && !hasAgent) {
        this.dispatchSttAgent(meeting.meetingCode, currentSessionId).catch((err) => {
          console.warn("Lỗi ensure STT agent khi join:", err?.message);
        });
      }
    }

    // Thông báo status khi bắt đầu cuộc họp mới
    if (didStartNewMeeting) {
      if (meeting.type === "channel" && meeting.channelId) {
        this.meetingsGateway.notifyMeetingStatus(meeting.channelId, {
          isOngoing: true,
          meetingCode: meeting.meetingCode,
        });
      }
      // Báo realtime tới các màn hình Lobby đang chờ của meetingCode này (cả channel lẫn personal)
      this.meetingsGateway.notifyMeetingLobbyStatus(meeting.meetingCode, {
        isOngoing: true,
        isE2EE: Boolean(isE2EE),
        meetingCode: meeting.meetingCode,
      });
    }

    // Waiting room & E2EE logic (đọc trực tiếp từ LiveKit room metadata)
    const shouldSkipWaitingRoom = skipWaitingRoom || isSwitchingFromJoined;
    let isWaitingRoomEnabled = false;
    let isRoomE2EE = didStartNewMeeting ? Boolean(isE2EE) : false;

    if (livekitRoom?.metadata) {
      try {
        const meta = JSON.parse(livekitRoom.metadata);
        if (!shouldSkipWaitingRoom) {
          isWaitingRoomEnabled = meta.isWaitingRoomEnabled === true;
        }
        if (typeof meta.isE2EE === "boolean") {
          isRoomE2EE = meta.isE2EE;
        }
      } catch {}
    }

    // Fallback an toàn nếu phòng đã có nhóm MLS hoạt động nhưng metadata chưa có trường isE2EE
    if (
      !didStartNewMeeting &&
      !isRoomE2EE &&
      this.meetingsGateway.hasActiveMlsGroup(meeting.meetingCode)
    ) {
      isRoomE2EE = true;
    }

    const isWaiting = !shouldSkipWaitingRoom && isWaitingRoomEnabled && !hasAdminPowers;
    const participantStatus = isWaiting ? "waiting" : "joined";

    const at = new AccessToken(apiKey, apiSecret, {
      identity: userId,
      name: finalDisplayName,
      ttl: "5m",
      metadata: JSON.stringify({
        deviceId,
        avatarUrl,
        hasAdminPowers,
        role,
        status: participantStatus,
        isE2EE: isRoomE2EE,
      } as any),
    });

    at.addGrant({
      roomJoin: true,
      room: meeting.meetingCode,
      canPublish: !isWaiting,
      canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
      canSubscribe: !isWaiting,
      canUpdateOwnMetadata: true,
    });

    return {
      token: await at.toJwt(),
      meetingCode: meeting.meetingCode,
      status: "ongoing",
      displayName: finalDisplayName,
      isE2EE: isRoomE2EE,
      roomName: roomTitle,
      channelName,
      ownerName,
      meetingType: meeting.type === "personal" ? "personal" : "channel",

      // Chỉ trả về khi người dùng là thành viên trong kênh
      roomId: role !== "guest" && meeting.roomId?.toString(),
      channelId: role !== "guest" && meeting.channelId?.toString(),
    };
  }

  /**
   * Gọi agent STT vào room khi meeting start.
   */
  private async dispatchSttAgent(
    roomName: string,
    sessionId?: string,
  ): Promise<void> {
    await this.ensureSttAgent(roomName, sessionId);
  }

  /**
   * Đảm bảo agent STT đã được dispatch vào phòng cuộc họp.
   * Nếu đã dispatch rồi thì không gọi lại, nếu chưa thì gọi createDispatch.
   */
  async ensureSttAgent(
    roomName: string,
    sessionId?: string,
  ): Promise<{ dispatched: boolean; message?: string }> {
    if (this.isBreakoutRoomCode(roomName)) {
      return { dispatched: false, message: "Captions are disabled in breakout rooms" };
    }
    if (!this.agentDispatchClient) {
      return { dispatched: false, message: "Agent dispatch client not initialized" };
    }

    try {
      // 1. Kiểm tra xem agent có thực sự đang trong phòng không
      let agentIsLive = false;
      if (this.livekitRoomService) {
        try {
          const participants = await this.livekitRoomService.listParticipants(roomName);
          agentIsLive = participants.some(
            (p) =>
              p.identity?.startsWith("agent-") ||
              p.identity?.includes(this.STT_AGENT_NAME) ||
              p.name?.includes(this.STT_AGENT_NAME) ||
              p.kind === 2 ||
              (p.kind as any) === "agent",
          );
        } catch { }
      }

      if (agentIsLive) {
        return { dispatched: true, message: "Agent already active in room" };
      }

      // 2. Lấy danh sách tất cả các dispatch hiện tại của room
      const dispatches = await this.agentDispatchClient.listDispatch(roomName);
      const activeDispatches = dispatches.filter(
        (d) =>
          d.agentName === this.STT_AGENT_NAME &&
          !(d.state?.deletedAt && d.state.deletedAt > 0n),
      );

      // 3. Nếu agent chưa vào phòng, dọn dẹp các dispatch cũ quá hạn (>5s) hoặc kiểm tra cold-start (<5s)
      let isColdStarting = false;
      if (activeDispatches.length > 0) {
        for (const d of activeDispatches) {
          const createdAtRaw = d.state?.createdAt;
          let createdAtSeconds = 0;
          if (createdAtRaw) {
            const num = Number(createdAtRaw);
            createdAtSeconds = num > 1e14 ? num / 1e9 : (num > 1e11 ? num / 1e3 : num);
          }
          const ageSeconds = createdAtSeconds > 0 ? (Date.now() / 1000 - createdAtSeconds) : Infinity;

          if (ageSeconds < 5) {
            isColdStarting = true;
          } else {
            // Xóa dispatch cũ đã quá hạn hoặc không còn hiệu lực
            try {
              await this.agentDispatchClient.deleteDispatch(d.id, roomName);
            } catch { }
          }
        }
      }

      if (isColdStarting) {
        return { dispatched: true, message: "Agent dispatch pending (cold-start)" };
      }

      // 4. Tạo dispatch mới để LiveKit điều phối agent vào phòng
      await this.agentDispatchClient.createDispatch(
        roomName,
        this.STT_AGENT_NAME,
        {
          metadata: JSON.stringify({
            sessionId: sessionId || "",
            purpose: "stt",
          }),
        },
      );
      return { dispatched: true };
    } catch (err: any) {
      return { dispatched: false, message: err?.message };
    }
  }


  /**
   * Kiểm tra user có quyền start meeting này không
   * (dùng cho frontend hiện nút Start + backend validate)
   */
  async canStartMeeting(
    meetingCode: string,
    userId: string,
  ): Promise<{
    canStart: boolean;
    reason?: string;
    isOngoing?: boolean;
    isE2EE?: boolean;
    meetingType?: "personal" | "channel";
    roomName?: string;
    channelName?: string;
    ownerName?: string;
  }> {
    const meeting = await this.meetingModel.findOne({ meetingCode }).exec();
    if (!meeting) {
      return { canStart: false, reason: "MEETING_NOT_FOUND" };
    }

    // Kiểm tra phòng LiveKit thực tế có người tham gia hoặc đang có breakout/MLS hoạt động không
    const livekitRoom = await this.isRoomActive(meeting.meetingCode);
    const hasActiveMls = this.meetingsGateway.hasActiveMlsGroup(
      meeting.meetingCode,
    );
    let roomIsE2EE = hasActiveMls;
    if (livekitRoom?.metadata) {
      try {
        const meta = JSON.parse(livekitRoom.metadata);
        if (typeof meta.isE2EE === "boolean") {
          roomIsE2EE = meta.isE2EE || hasActiveMls;
        }
      } catch {}
    }

    const hasActiveBreakout = await this.hasActiveBreakoutRooms(
      meeting.meetingCode,
      livekitRoom,
    );
    if (hasActiveBreakout) {
      return {
        canStart: false,
        reason: "ALREADY_ONGOING",
        isOngoing: true,
        isE2EE: roomIsE2EE,
      };
    }

    if (livekitRoom) {
      const humanCount = await this.getHumanParticipantsCount(meeting.meetingCode);
      // Grace period 20s cho phòng vừa tạo (tránh xóa nhầm phòng khi người đầu tiên đang khởi tạo MLS / kết nối WebRTC)
      const creationSec = Number(livekitRoom.creationTime || 0);
      const isRecentlyCreated =
        creationSec > 0 && Date.now() / 1000 - creationSec < 20;

      if (humanCount > 0 || hasActiveMls || isRecentlyCreated) {
        return {
          canStart: false,
          reason: "ALREADY_ONGOING",
          isOngoing: true,
          isE2EE: roomIsE2EE,
        };
      }
      const hasAgent = await this.hasAgentInRoom(meeting.meetingCode);
      if (hasAgent) {
        return { canStart: false, reason: "MEETING_CLOSING" };
      }
      // Không có người & agent đã thoát & không có breakout & không phải phòng vừa tạo: dọn dẹp phòng cũ và đóng session cũ
      await this.endMeetingByCode(meeting.meetingCode);
      await this.forceDeleteLiveKitRoom(meeting.meetingCode);
    } else if (hasActiveMls) {
      return {
        canStart: false,
        reason: "ALREADY_ONGOING",
        isOngoing: true,
        isE2EE: true,
      };
    } else {
      // LiveKit không có phòng và không có breakout, đảm bảo kết thúc mọi session ongoing bị treo
      await this.sessionModel.updateMany(
        { meetingCode: meeting.meetingCode, status: "ongoing" },
        { $set: { status: "ended", endedAt: new Date() } },
      );
    }

    // Kiểm tra quyền theo type
    if (meeting.type === "personal") {
      const isOwner = meeting.ownerId === userId;
      let ownerName: string | undefined;
      if (meeting.ownerId) {
        const ownerUser = await this.userModel
          .findOne({ supabaseId: meeting.ownerId })
          .select("displayName")
          .lean()
          .exec();
        ownerName = ownerUser?.displayName;
      }
      return {
        canStart: isOwner,
        reason: isOwner ? undefined : "NOT_OWNER",
        meetingType: "personal",
        ownerName,
        roomName: ownerName ? `Cuộc họp cá nhân của ${ownerName}` : "Cuộc họp cá nhân",
      };
    }

    // type === "channel"
    if (!meeting.roomId || !meeting.channelId) {
      return { canStart: false, reason: "INVALID_MEETING" };
    }

    const room = await this.roomModel
      .findById(meeting.roomId)
      .select("name ownerId channels members isDeleted")
      .lean()
      .exec();
    if (!room || room.isDeleted === true) {
      return { canStart: false, reason: "ROOM_NOT_FOUND" };
    }

    const channel = room.channels?.find(
      (c: any) =>
        c._id?.toString() === meeting.channelId?.toString() &&
        c.isDeleted !== true,
    );
    if (!channel) {
      return { canStart: false, reason: "CHANNEL_NOT_FOUND" };
    }

    const role = this.getUserRoleInChannel(room as any, meeting.channelId, userId);
    const allowed = role === "owner" || role === "admin" || role === "member";
    const channelName = channel.name || room.name;

    return {
      canStart: allowed,
      reason: allowed ? undefined : "INVALID_PERMISSION",
      meetingType: "channel",
      channelName,
      roomName: channelName || "Cuộc họp kênh",
    };
  }

  /** Lấy role của participant trong cuộc họp */
  async resolveParticipantRole(
    meeting: MeetingDocument,
    userId: string,
  ): Promise<{ role: string; hasAdminPowers: boolean }> {
    if (meeting.type === "personal") {
      const isOwner = meeting.ownerId === userId;
      return {
        role: isOwner ? "owner" : "guest",
        hasAdminPowers: isOwner,
      };
    }

    // Channel meeting
    const room = await this.roomModel
      .findById(meeting.roomId)
      .select("ownerId channels members isDeleted")
      .lean()
      .exec();
    if (!room || room.isDeleted === true) {
      return { role: "guest", hasAdminPowers: false };
    }

    const role = this.getUserRoleInChannel(room as any, meeting.channelId!, userId);
    const hasAdminPowers = role === "owner" || role === "admin";
    return { role, hasAdminPowers };
  }

  /**
 * Lấy hoặc tạo meetingCode cho một channel.
 * Chỉ member trở lên mới được tạo mới.
 */
  async ensureChannelMeeting(
    roomId: string,
    channelId: string,
    userId: string,
  ): Promise<{ meetingCode: string }> {
    // Luôn kiểm tra phòng & kênh còn hoạt động (chặn kênh đã xóa mềm)
    const room = await this.roomModel
      .findOne({ _id: roomId, isDeleted: { $ne: true } })
      .select("ownerId channels members isDeleted")
      .lean()
      .exec();
    if (!room) {
      throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
    }

    const activeChannel = room.channels?.find(
      (c: any) =>
        c._id?.toString() === channelId.toString() && c.isDeleted !== true,
    );
    if (!activeChannel) {
      throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
    }

    // Tìm meeting hiện có
    let meeting = await this.meetingModel
      .findOne({ roomId, channelId, type: "channel" })
      .exec();

    if (meeting) {
      return { meetingCode: meeting.meetingCode };
    }

    // Chưa có → kiểm tra quyền tạo
    const role = this.getUserRoleInChannel(room as any, channelId, userId);
    if (role === "guest") {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }

    // Tạo meeting mới
    const randomString = Math.random().toString(36).substring(2, 9);
    const meetingCode = `meet-${roomId.substring(0, 4)}-${randomString}`;

    meeting = await this.meetingModel.create({
      type: "channel",
      roomId,
      channelId,
      meetingCode,
    });

    return { meetingCode: meeting.meetingCode };
  }

  /**
 * Lấy hoặc tạo personal meeting cho user.
 * Mỗi user chỉ có 1 personal meeting (dựa vào ownerId + type).
 */
  async ensurePersonalMeeting(userId: string): Promise<{ meetingCode: string }> {
    let meeting = await this.meetingModel
      .findOne({ type: "personal", ownerId: userId })
      .exec();

    if (meeting) {
      return { meetingCode: meeting.meetingCode };
    }

    // Tạo mới
    const meetingCode = `p-${userId.substring(0, 8)}-${Math.random().toString(36).substring(2, 7)}`;

    meeting = await this.meetingModel.create({
      type: "personal",
      meetingCode,
      ownerId: userId,
    });

    return { meetingCode: meeting.meetingCode };
  }

  /**
   * Lấy hoặc tạo meetingCode tương ứng dựa trên loại meeting:
   * - Nếu là cuộc họp kênh (channel_meeting): gọi ensureChannelMeeting
   * - Nếu là cuộc họp cá nhân (personal/meeting): gọi ensurePersonalMeeting
   */
  async ensureMeetingCode(params: {
    roomType?: "meeting" | "classroom" | "channel_meeting" | string;
    userId: string;
    roomId?: string;
    channelId?: string;
  }): Promise<{ meetingCode: string }> {
    if (params.roomType === "channel_meeting" && params.roomId && params.channelId) {
      return this.ensureChannelMeeting(params.roomId, params.channelId, params.userId);
    }
    return this.ensurePersonalMeeting(params.userId);
  }

  /**
   * Bật tắt chế độ phòng chờ (Waiting Room)
   */
  async toggleWaitingRoom(meetingCode: string, isWaitingRoomEnabled: boolean) {
    if (this.isBreakoutRoomCode(meetingCode)) {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }
    if (!this.livekitRoomService) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    try {
      // Cập nhật trạng thái phòng chờ vào Room Metadata
      const rooms = await this.livekitRoomService.listRooms([meetingCode]);
      let currentMeta = {};

      if (rooms && rooms.length > 0 && rooms[0].metadata) {
        try {
          currentMeta = JSON.parse(rooms[0].metadata);
        } catch (e) {
          console.error("Lỗi parse metadata phòng", e);
        }
      }

      const metadataString = JSON.stringify({
        ...currentMeta,
        isWaitingRoomEnabled,
      });

      await this.livekitRoomService.updateRoomMetadata(
        meetingCode,
        metadataString,
      );

      // Tự động duyệt tất cả người đang chờ vào phòng chính nếu tắt phòng chờ
      if (!isWaitingRoomEnabled) {
        const participants =
          await this.livekitRoomService.listParticipants(meetingCode);

        const approvePromises = participants.map(async (participant) => {
          let pMeta: ParticipantMetadata = {} as ParticipantMetadata;

          if (participant.metadata) {
            try {
              pMeta = JSON.parse(participant.metadata);
            } catch (e) {
              console.error("Lỗi parse metadata của participant", e);
            }
          }

          // Kiểm tra xem người này có đang bị nhốt ở phòng chờ không
          if (pMeta.status === "waiting") {
            pMeta.status = "joined";

            // Cập nhật lại Metadata và mở toàn bộ quyền (Micro, Camera, Data)
            return this.livekitRoomService.updateParticipant(
              meetingCode,
              participant.identity,
              JSON.stringify(pMeta),
              {
                canPublish: true,
                canSubscribe: true,
                canPublishData: true,
                canUpdateMetadata: true,
              },
            );
          }
        });

        await Promise.all(approvePromises);
      }
    } catch (error) {
      throw new AppException(ErrorCode.WAITING_ROOM_UPDATE_FAILED);
    }
  }

  /**
   * Duyệt người dùng từ phòng chờ vào phòng chính
   */
  async approveParticipant(
    requesterId: string,
    meetingCode: string,
    participantIdentity: string,
  ) {
    if (!this.livekitRoomService) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    const meeting = await this.meetingModel.findOne({ meetingCode }).exec();
    if (!meeting) {
      throw new AppException(ErrorCode.MEETING_NOT_FOUND);
    }

    // Lấy thông tin quyền duyệt từ metadata của phòng LiveKit để kiểm tra xem requester có quyền duyệt hay không
    let approvalPermission = "admin_only"; // Mặc định nếu chưa setup
    try {
      const rooms = await this.livekitRoomService.listRooms([meetingCode]);
      if (rooms && rooms.length > 0 && rooms[0].metadata) {
        const meta = JSON.parse(rooms[0].metadata);
        if (meta.approvalPermission) {
          approvalPermission = meta.approvalPermission;
        }
      }
    } catch (e) {
      console.error("Lỗi parse metadata phòng khi check quyền", e);
    }

    let hasPermission = false;

    // TH1: Cuộc họp cá nhân (personal meeting)
    // Không có channel/room. Chỉ căn cứ nếu người duyệt là host (ownerId) hoặc mở quyền duyệt cho tất cả (everyone).
    // Không có trường hợp member_and_admin.
    if (meeting.type === "personal") {
      const isHost = meeting.ownerId === requesterId;
      if (isHost || approvalPermission === "everyone") {
        hasPermission = true;
      }
    } else {
      // TH2: Cuộc họp theo kênh (channel meeting)
      if (!meeting.roomId || !meeting.channelId) {
        throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
      }

      const room = await this.roomModel
        .findOne({ _id: meeting.roomId, isDeleted: { $ne: true } })
        .exec();
      if (!room) {
        throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
      }

      const channel = room.channels.find(
        (c) =>
          c._id?.toString() === meeting.channelId?.toString() &&
          c.isDeleted !== true,
      );
      if (!channel) {
        throw new AppException(ErrorCode.ROOM_OR_CHANNEL_NOT_FOUND);
      }

      // Xác định role của requester trong kênh để kiểm tra quyền
      const requesterRole = this.getUserRoleInChannel(
        room,
        channel._id.toString(),
        requesterId,
      );

      // Owner và Admin LUÔN CÓ QUYỀN
      if (requesterRole === "owner" || requesterRole === "admin") {
        hasPermission = true;
      }
      // Nếu phòng setup cho mọi người (everyone)
      else if (approvalPermission === "everyone") {
        hasPermission = true;
      }
      // Nếu phòng setup cho member_and_admin và người này là member
      else if (
        approvalPermission === "member_and_admin" &&
        requesterRole === "member"
      ) {
        hasPermission = true;
      }
    }

    if (!hasPermission) {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }

    try {
      if (participantIdentity === "all") {
        // Logic duyệt tất cả người dùng đang chờ
        const participants =
          await this.livekitRoomService.listParticipants(meetingCode);

        const approvePromises = participants.map(async (participant) => {
          let pMeta: ParticipantMetadata = {} as ParticipantMetadata;
          if (participant.metadata) {
            try {
              pMeta = JSON.parse(participant.metadata);
            } catch (e) {
              console.error("Lỗi parse metadata của participant", e);
            }
          }

          if (pMeta.status === "waiting") {
            pMeta.status = "joined";
            return this.livekitRoomService.updateParticipant(
              meetingCode,
              participant.identity,
              JSON.stringify(pMeta),
              {
                canPublish: true,
                canSubscribe: true,
                canPublishData: true,
                canUpdateMetadata: true,
              },
            );
          }
        });

        await Promise.all(approvePromises);
      } else {
        // Logic duyệt 1 người dùng cũ
        const participant = await this.livekitRoomService.getParticipant(
          meetingCode,
          participantIdentity,
        );

        let currentMeta = {};
        if (participant.metadata) {
          currentMeta = JSON.parse(participant.metadata);
        }

        // Mở lại toàn bộ quyền cho người dùng
        await this.livekitRoomService.updateParticipant(
          meetingCode,
          participantIdentity,
          JSON.stringify({ ...currentMeta, status: "joined" }), // Update metadata thành "joined"
          {
            canPublish: true,
            canSubscribe: true,
            canPublishData: true,
            canUpdateMetadata: true,
          },
        );
      }
    } catch (error) {
      throw new AppException(ErrorCode.APPROVE_PARTICIPANT_FAILED);
    }
  }

  /**
   * Cập nhật cấu hình: Ai có quyền duyệt người từ phòng chờ
   * @param permission "admin_only" | "member_and_admin" | "everyone"
   */
  async updateApprovalPermission(
    meetingCode: string,
    permission: "admin_only" | "member_and_admin" | "everyone",
  ) {
    if (this.isBreakoutRoomCode(meetingCode)) {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }
    if (!this.livekitRoomService) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    try {
      const rooms = await this.livekitRoomService.listRooms([meetingCode]);
      let currentMeta = {};

      if (rooms && rooms.length > 0 && rooms[0].metadata) {
        try {
          currentMeta = JSON.parse(rooms[0].metadata);
        } catch (e) {
          console.error("Lỗi parse metadata phòng", e);
        }
      }

      // Gộp thuộc tính quyền duyệt mới vào metadata cũ
      const metadataString = JSON.stringify({
        ...currentMeta,
        approvalPermission: permission,
      });

      await this.livekitRoomService.updateRoomMetadata(
        meetingCode,
        metadataString,
      );
    } catch (error) {
      throw new AppException(ErrorCode.APPROVAL_PERMISSION_UPDATE_FAILED);
    }
  }

  /**
   * Xin cấp quyền chia sẻ màn hình (Dynamic Permission)
   * Chặn nếu đã có người khác đang chia sẻ
   */
  async requestScreenShare(
    meetingCode: string,
    identity: string,
  ): Promise<void> {
    if (isLoadTestMode()) {
      return;
    }

    if (!this.livekitRoomService) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    const participants =
      await this.livekitRoomService.listParticipants(meetingCode);

    const participant = participants.find((p) => p.identity === identity);
    if (!participant) {
      throw new AppException(ErrorCode.PARTICIPANT_NOT_IN_MEETING);
    }

    // Tìm xem có ai ĐÃ ĐƯỢC CẤP QUYỀN chia sẻ màn hình chưa (ngoại trừ chính mình)
    const isSomeoneSharing = participants.some(
      (p) =>
        p.permission?.canPublishSources?.includes(TrackSource.SCREEN_SHARE) &&
        p.identity !== identity,
    );

    if (isSomeoneSharing) {
      throw new AppException(ErrorCode.SCREEN_SHARE_ALREADY_ACTIVE);
    }

    await this.livekitRoomService.updateParticipant(
      meetingCode,
      identity,
      participant.metadata, // Giữ nguyên tên, avatar, role...
      {
        canPublish: participant.permission?.canPublish ?? true,
        canSubscribe: participant.permission?.canSubscribe ?? true,
        canPublishData: participant.permission?.canPublishData ?? true,
        canUpdateMetadata: participant.permission?.canUpdateMetadata ?? true,
        canPublishSources: [
          TrackSource.CAMERA,
          TrackSource.MICROPHONE,
          TrackSource.SCREEN_SHARE,
          TrackSource.SCREEN_SHARE_AUDIO,
        ],
      },
    );
  }

  /**
   * Thu hồi quyền chia sẻ màn hình
   */
  async revokeScreenShare(
    meetingCode: string,
    identity: string,
  ): Promise<void> {
    if (isLoadTestMode()) {
      return;
    }

    if (!this.livekitRoomService) return;

    try {
      const participant = await this.livekitRoomService.getParticipant(
        meetingCode,
        identity,
      );

      // Thu hồi quyền, trả người dùng về trạng thái mặc định ban đầu
      await this.livekitRoomService.updateParticipant(
        meetingCode,
        identity,
        participant.metadata,
        {
          canPublish: participant.permission?.canPublish,
          canSubscribe: participant.permission?.canSubscribe,
          canPublishData: participant.permission?.canPublishData,
          canUpdateMetadata: participant.permission?.canUpdateMetadata,
          canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
        },
      );
    } catch (error) {
      console.log(
        `Lỗi khi thu hồi quyền share màn hình của ${identity}:`,
        error,
      );
    }
  }

  /**
   * Kiểm tra xem một người dùng có phải là thành viên chính thức của phòng hay không
   * (Dựa vào mã cuộc họp meetingCode)
   * Phục vụ việc chuyển hướng (Redirect) khi rời phòng hoặc phòng đã kết thúc.
   */
  async getMemberStatus(
    meetingCode: string,
    userId: string,
  ): Promise<RoomMemberStatus> {
    const meeting = await this.meetingModel.findOne({ meetingCode }).exec();

    if (!meeting) {
      return { isMember: false, roomId: null };
    }

    const room = await this.roomModel.findById(meeting.roomId).exec();

    if (!room) {
      return { isMember: false, roomId: null };
    }

    const userInRoom = room.members.find(
      (m) => m.userId === userId && m.status === "active",
    );
    const isMember = !!userInRoom;

    return {
      isMember,
      roomId: isMember ? meeting.roomId : undefined,
    };
  }

  /**
   * Sinh presigned url upload cho meeting chat
   */
  async generatePresignedUrl(
    originalFileName: string,
    meetingCode: string,
  ): Promise<PresignedUploadResponse> {
    try {
      // Chống trùng lặp tên file (Thêm timestamp và chuỗi ngẫu nhiên)
      const fileExtension = originalFileName.includes(".")
        ? originalFileName.split(".").pop()
        : "bin";
      const safeName = originalFileName
        .replace(/[^a-zA-Z0-9]/g, "_")
        .substring(0, 20);
      const uniqueFileName = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}-${safeName}.${fileExtension}`;

      // Phân loại theo thư mục con meeting-chat/<meetingCode> trong bucket R2
      const filePath = `${this.MEETING_CHAT_FOLDER}/${meetingCode}/${uniqueFileName}`;

      // Tạo presigned PUT URL upload trực tiếp lên Cloudflare R2
      const { signedUrl, publicUrl } =
        await this.r2StorageService.createPresignedUploadUrl(filePath);

      return {
        presignedUrl: signedUrl,
        publicUrl,
      };
    } catch (error) {
      console.error(error);
      throw new AppException(ErrorCode.SERVER_ERROR);
    }
  }

  /**
   * Lấy trạng thái cuộc họp hiện tại của một kênh
   * (Nâng cấp: Xác thực trạng thái thực tế trực tiếp từ LiveKit)
   */
  async getActiveMeeting(roomId: string, channelId: string) {
    // Kiểm tra phòng và kênh còn hoạt động (chặn kênh đã xóa mềm)
    const room = await this.roomModel
      .findOne({ _id: roomId, isDeleted: { $ne: true } })
      .select("channels")
      .lean()
      .exec();
    const activeChannel = room?.channels?.find(
      (c: any) =>
        c._id?.toString() === channelId.toString() && c.isDeleted !== true,
    );
    if (!activeChannel) {
      return {
        isOngoing: false,
        meetingCode: null,
        hostId: null,
      };
    }

    const meeting = await this.meetingModel
      .findOne({
        roomId,
        channelId,
      })
      .select("meetingCode hostId")
      .lean()
      .exec();

    if (!meeting) {
      return {
        isOngoing: false,
        meetingCode: null,
        hostId: null,
      };
    }

    // 1. Kiểm tra nhanh trong MongoDB: Nếu không có session nào đang 'ongoing'
    // thì chắc chắn không có cuộc họp đang diễn ra (tiết kiệm gọi LiveKit Cloud ~1.5s - 4s)
    const ongoingSession = await this.sessionModel
      .findOne({
        meetingCode: meeting.meetingCode,
        status: "ongoing",
      })
      .select("_id")
      .lean()
      .exec();

    if (!ongoingSession) {
      return {
        isOngoing: false,
        meetingCode: meeting.meetingCode,
      };
    }

    // 2. Chỉ khi MongoDB ghi nhận có session ongoing, ta mới gọi LiveKit đối soát thực tế
    const livekitRoom = await this.isRoomActive(meeting.meetingCode);
    let isActuallyOngoing = false;

    if (livekitRoom) {
      let humanCount = 0;
      if ((livekitRoom as any).numParticipants > 0) {
        humanCount = await this.getHumanParticipantsCount(meeting.meetingCode);
      }
      if (humanCount > 0) {
        isActuallyOngoing = true;
      } else {
        // Kiểm tra xem mọi người có đang ở trong breakout room không
        const hasActiveBreakout = await this.hasActiveBreakoutRooms(meeting.meetingCode);
        if (hasActiveBreakout) {
          isActuallyOngoing = true;
        } else {
          // Phòng tồn tại trên LiveKit nhưng không có người và không có breakout: đóng session và xoá phòng
          await this.endMeetingByCode(meeting.meetingCode);
          await this.forceDeleteLiveKitRoom(meeting.meetingCode);
        }
      }
    } else {
      // Phòng chính chưa có trên LiveKit nhưng nếu vẫn còn breakout đang chạy thì giữ nguyên phiên
      const hasActiveBreakout = await this.hasActiveBreakoutRooms(meeting.meetingCode);
      if (hasActiveBreakout) {
        isActuallyOngoing = true;
      } else {
        await this.endMeetingByCode(meeting.meetingCode);
      }
    }

    return {
      isOngoing: isActuallyOngoing,
      meetingCode: meeting.meetingCode,
    };
  }

  /**
   * Xoá người dùng ra khỏi cuộc họp
   */
  async removeParticipant(meetingCode: string, participantIdentity: string) {
    if (isLoadTestMode()) {
      return;
    }

    if (!this.livekitRoomService) {
      console.error("LiveKit Admin Client chưa được cấu hình");
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    try {
      await this.livekitRoomService.removeParticipant(
        meetingCode,
        participantIdentity,
      );

      this.eventEmitter.emit("notification.participant_removed", {
        userId: participantIdentity, // Gửi thông báo cho người bị xoá
        metadata: {
          meetingCode: meetingCode,
        },
      });
    } catch (error) {
      console.error("Lỗi khi kick:", error);
      throw new AppException(ErrorCode.REMOVE_PARTICIPANT_FAILED);
    }
  }

  /**
   * Ép LiveKit xóa phòng ngay lập tức không cần đợi Timeout
   */
  async forceDeleteLiveKitRoom(meetingCode: string) {
    if (!this.livekitRoomService) return;
    try {
      await this.livekitRoomService.deleteRoom(meetingCode);
    } catch (error) {
      console.error(
        `Không thể xóa phòng ${meetingCode} (có thể đã tự xóa):`,
        error,
      );
    }
  }

  /**
   * Kiểm tra xem meetingCode có phải là phòng breakout (_sub_) không
   */
  isBreakoutRoomCode(meetingCode?: string): boolean {
    return Boolean(meetingCode && meetingCode.includes("_sub_"));
  }

  /**
   * Kiểm tra xem phòng chính có đang có phiên breakout hoạt động hoặc phòng breakout con đang mở không
   */
  async hasActiveBreakoutRooms(
    mainMeetingCode: string,
    existingMainRoom?: LiveKitRoom | null,
  ): Promise<boolean> {
    if (
      !this.livekitRoomService ||
      !mainMeetingCode ||
      this.isBreakoutRoomCode(mainMeetingCode)
    ) {
      return false;
    }

    try {
      // 1. Kiểm tra metadata phòng chính nếu vẫn còn trên LiveKit (tái sử dụng nếu đã query sẵn)
      const mainRoom =
        existingMainRoom !== undefined
          ? existingMainRoom
          : (await this.livekitRoomService.listRooms([mainMeetingCode]))?.[0] || null;
      if (mainRoom?.metadata) {
        try {
          const meta: LivekitRoomMetadata = JSON.parse(mainRoom.metadata);
          if (
            meta.roomType === "main" &&
            meta.breakoutSession?.status === "active"
          ) {
            return true;
          }
        } catch {
          // ignore
        }
      }

      // 2. Kiểm tra danh sách phòng breakout con đang tồn tại trên LiveKit
      const allRooms = await this.livekitRoomService.listRooms();
      const prefix = `${mainMeetingCode}_sub_`;
      for (const room of allRooms || []) {
        if (!room.name?.startsWith(prefix)) continue;
        if (room.numParticipants > 0) {
          return true;
        }
        if (room.metadata) {
          try {
            const subMeta = JSON.parse(room.metadata);
            if (subMeta.status === "active") {
              return true;
            }
          } catch {
            // ignore
          }
        }
      }
    } catch (error) {
      console.warn(
        `[MeetingsService] Lỗi kiểm tra breakout rooms cho ${mainMeetingCode}:`,
        error,
      );
    }

    return false;
  }

  /**
   * Kiểm tra thực tế số người trong phòng, nếu bằng 0 thì ép xóa, bỏ qua nếu là phòng breakout
   * hoặc nếu phòng chính đang có phiên breakout hoạt động
   */
  async checkAndCloseEmptyRoom(meetingCode: string) {
    if (!this.livekitRoomService || this.isBreakoutRoomCode(meetingCode)) return;

    try {
      // Bỏ qua nếu đang có breakout hoạt động (tránh đóng phòng chính khi người cuối vào breakout)
      if (await this.hasActiveBreakoutRooms(meetingCode)) {
        console.log(
          `Bỏ qua tự động dọn dẹp phòng chính ${meetingCode} vì đang có phiên breakout hoạt động.`,
        );
        return;
      }

      // Lấy thông tin phòng để kiểm tra metadata trước
      const rooms = await this.livekitRoomService.listRooms([meetingCode]);
      if (rooms && rooms.length > 0) {
        const room = rooms[0];

        if (room.metadata) {
          try {
            const meta: LivekitRoomMetadata = JSON.parse(room.metadata);
            if (meta.roomType === "breakout") {
              console.log(
                `Bỏ qua tự động dọn dẹp cho phòng breakout: ${meetingCode}`,
              );
              return;
            }
            if (meta.breakoutSession?.status === "active") {
              console.log(
                `Bỏ qua tự động dọn dẹp phòng chính ${meetingCode} vì đang có người trong breakout.`,
              );
              return;
            }
          } catch (e) {
            console.error("Lỗi parse metadata phòng khi check empty:", e);
          }
        }
      }

      const participants =
        await this.livekitRoomService.listParticipants(meetingCode);

      // Chỉ tính những người đã thực sự vào phòng (loại trừ bot/agent và người đang ở phòng chờ)
      const activeHumanParticipants = participants.filter((p) => {
        const id = p.identity || "";
        const name = p.name || "";
        const isHuman =
          !id.startsWith("EG_") &&
          !id.startsWith("agent-") &&
          !id.includes(this.STT_AGENT_NAME) &&
          !name.includes(this.STT_AGENT_NAME) &&
          (p as any).kind !== 2 &&
          !(p as any).isAgent;
        return isHuman && !this.isWaitingParticipant(p);
      });

      if (activeHumanParticipants.length === 0) {
        // Kiểm tra lại lần nữa trước khi kết thúc phòng (tránh race condition khi vừa bấm start breakout)
        if (await this.hasActiveBreakoutRooms(meetingCode)) {
          return;
        }
        await this.endMeetingByCode(meetingCode);
        await this.forceDeleteLiveKitRoom(meetingCode);
      }
    } catch (error) {
      console.log(`Phòng ${meetingCode} có thể đã được dọn dẹp.`, error);
      // Chỉ đóng session nếu chắc chắn không còn phòng breakout nào đang hoạt động
      if (!(await this.hasActiveBreakoutRooms(meetingCode))) {
        await this.endMeetingByCode(meetingCode);
      }
    }
  }

  /**
   * Bật tắt chat trong cuộc họp
   */
  async toggleRoomChat(meetingCode: string, isChatEnabled: boolean) {
    if (this.isBreakoutRoomCode(meetingCode)) {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }
    if (!this.livekitRoomService) {
      throw new AppException(ErrorCode.SERVER_ERROR);
    }

    try {
      const rooms = await this.livekitRoomService.listRooms([meetingCode]);
      let currentMeta = {};

      if (rooms && rooms.length > 0 && rooms[0].metadata) {
        try {
          currentMeta = JSON.parse(rooms[0].metadata);
        } catch (e) {
          console.error("Lỗi parse metadata phòng", e);
        }
      }

      const metadataString = JSON.stringify({ ...currentMeta, isChatEnabled });

      await this.livekitRoomService.updateRoomMetadata(
        meetingCode,
        metadataString,
      );
    } catch (error) {
      console.error("Lỗi khi cập nhật trạng thái chat:", error);
      throw new AppException(ErrorCode.TOGGLE_CHAT_FAILED);
    }
  }

  /**
   * Tắt Mic hoặc Camera của người dùng
   */
  async muteParticipantTrack(
    meetingCode: string,
    participantIdentity: string,
    trackType: "audio" | "video",
  ) {
    if (isLoadTestMode()) {
      return;
    }

    if (!this.livekitRoomService) return;
    try {
      const participant = await this.livekitRoomService.getParticipant(
        meetingCode,
        participantIdentity,
      );
      const targetTrackType =
        trackType === "audio" ? TrackType.AUDIO : TrackType.VIDEO;

      // Tìm track (luồng dữ liệu) tương ứng đang được phát
      const track = participant.tracks.find((t) => t.type === targetTrackType);
      if (track) {
        // Ép tắt track đó
        await this.livekitRoomService.mutePublishedTrack(
          meetingCode,
          participantIdentity,
          track.sid,
          true,
        );
      }
    } catch (error) {
      console.error(`Lỗi khi tắt ${trackType}:`, error);
      throw new AppException(ErrorCode.MUTE_PARTICIPANT_FAILED);
    }
  }

  // utils, helpers

  /**
   * Xác định Role của User trong một Kênh cụ thể
   */
  getUserRoleInChannel(
    room: RoomDocument | any,
    channelId: string,
    userId: string,
  ): string {
    if (!room || room.isDeleted === true) return "guest";

    const channel = room.channels?.find(
      (c) =>
        c._id?.toString() === channelId.toString() && c.isDeleted !== true,
    );
    if (!channel) return "guest";

    const isRoomOwner = room.ownerId === userId;
    const roomMember = room.members.find(
      (m) => m.userId === userId && m.status === "active",
    );
    const channelMember = channel.members?.find((m) => m.userId === userId);

    let userRole = "guest";
    if (isRoomOwner) {
      userRole = "owner";
    } else if (channelMember) {
      userRole = channelMember.role;
    } else if (!channel.isPrivate && roomMember) {
      userRole = roomMember.role;
    }

    return userRole;
  }

  /**
   * Đồng bộ cập nhật Role của người dùng trực tiếp trong cuộc họp đang diễn ra
   */
  async updateParticipantRole(
    roomId: string,
    channelId: string,
    participantIdentity: string,
    newRole: "admin" | "member" | "owner",
  ) {
    if (!this.livekitRoomService) return;

    const meeting = await this.meetingModel
      .findOne({ roomId, channelId })
      .exec();
    if (!meeting) return;
    const hasAdminPowers = newRole === "admin";

    try {
      // Lấy thông tin người dùng từ phòng LiveKit
      const participant = await this.livekitRoomService.getParticipant(
        meeting.meetingCode,
        participantIdentity,
      );

      // Nếu người dùng đang có mặt trong phòng, tiến hành cập nhật Metadata
      if (participant && participant.metadata) {
        const meta: ParticipantMetadata = JSON.parse(participant.metadata);

        // Cập nhật role mới
        meta.role = newRole;
        meta.hasAdminPowers = hasAdminPowers;

        // Ghi đè lại Metadata lên LiveKit Server
        await this.livekitRoomService.updateParticipant(
          meeting.meetingCode,
          participantIdentity,
          JSON.stringify(meta),
        );
      }
    } catch (error) {
      // Bỏ qua lỗi nếu người dùng không có mặt trong phòng lúc này
      console.log(
        `Người dùng ${participantIdentity} không trực tuyến trong phòng họp. ${error}`,
      );
    }
  }

  async endMeetingByCode(meetingCode: string) {
    if (this.isBreakoutRoomCode(meetingCode)) return;

    const meeting = await this.meetingModel.findOne({
      meetingCode,
    });

    if (meeting) {
      // Đóng Session hiện tại (vô hiệu hoá lời mời)
      await this.sessionModel.updateMany(
        { meetingCode, status: "ongoing" },
        { $set: { status: "ended", endedAt: new Date() } },
      );

      // Cập nhật trạng thái cuộc họp mới cho tất cả người dùng đang ở kênh này và ở màn hình Lobby
      if (meeting.channelId) {
        this.meetingsGateway.notifyMeetingStatus(meeting.channelId, {
          isOngoing: false,
          meetingCode: meeting.meetingCode,
        });
      }
      this.meetingsGateway.notifyMeetingLobbyStatus(meeting.meetingCode, {
        isOngoing: false,
        isE2EE: false,
        meetingCode: meeting.meetingCode,
      });
    }
  }

  /**
   * Kết thúc cuộc họp đang diễn ra của một kênh khi kênh đó bị xóa mềm
   */
  async endChannelMeetingIfActive(roomId: string, channelId: string) {
    const meeting = await this.meetingModel
      .findOne({ roomId, channelId, type: "channel" })
      .select("meetingCode")
      .lean()
      .exec();
    if (!meeting?.meetingCode) return;

    await this.endMeetingByCode(meeting.meetingCode);
    await this.forceDeleteLiveKitRoom(meeting.meetingCode);
  }

  /**
   * Kiểm tra xem participant có đang ở trạng thái phòng chờ (waiting room) hay không
   */
  private isWaitingParticipant(p: any): boolean {
    if (!p?.metadata) return false;
    try {
      const meta = JSON.parse(p.metadata);
      return meta?.status === "waiting";
    } catch {
      return false;
    }
  }

  /**
   * Đếm số lượng người dùng thực tế đã vào phòng (loại trừ agent bot/egress và người đang ở phòng chờ)
   */
  async getHumanParticipantsCount(meetingCode: string): Promise<number> {
    if (!this.livekitRoomService) return 0;
    try {
      const participants = await this.livekitRoomService.listParticipants(meetingCode);
      const humanParticipants = participants.filter((p) => {
        const id = p.identity || '';
        const name = p.name || '';
        const isHuman =
          !id.startsWith('EG_') &&
          !id.startsWith('agent-') &&
          !id.includes(this.STT_AGENT_NAME) &&
          !name.includes(this.STT_AGENT_NAME) &&
          (p as any).kind !== 2 &&
          !(p as any).isAgent;
        return isHuman && !this.isWaitingParticipant(p);
      });
      return humanParticipants.length;
    } catch {
      return 0;
    }
  }

  /**
   * Kiểm tra xem trong phòng có còn Bot / Agent nào đang hoạt động không
   */
  async hasAgentInRoom(meetingCode: string): Promise<boolean> {
    if (!this.livekitRoomService) return false;
    try {
      const participants = await this.livekitRoomService.listParticipants(meetingCode);
      return participants.some((p) => {
        const id = p.identity || '';
        const name = p.name || '';
        return (
          id.startsWith('agent-') ||
          id.includes(this.STT_AGENT_NAME) ||
          name.includes(this.STT_AGENT_NAME) ||
          (p as any).kind === 2 ||
          (p as any).isAgent
        );
      });
    } catch {
      return false;
    }
  }

  async isRoomActive(meetingCode: string): Promise<LiveKitRoom | null> {
    if (this.livekitRoomService) {
      if (isLoadTestMode()) {
        const ongoing = await this.sessionModel
          .findOne({ meetingCode, status: "ongoing" })
          .select("_id")
          .lean();
        if (ongoing) {
          return {
            sid: `RM_${meetingCode}`,
            name: meetingCode,
            emptyTimeout: 300,
            maxParticipants: 100,
            creationTime: BigInt(Math.floor(Date.now() / 1000)),
            turnPassword: "",
            enabledCodecs: [],
            metadata: "{}",
            numParticipants: 2,
            numPublishers: 1,
            activeRecording: false,
          } as any;
        }
        return null;
      }
      try {
        const rooms = await this.livekitRoomService.listRooms([meetingCode]);

        // Trả về object phòng của LiveKit để tái sử dụng metadata, tránh gọi 2 lần
        if (rooms && rooms.length > 0) {
          return rooms[0];
        }
      } catch (error) {
        console.log("Lỗi kiểm tra phòng LiveKit:", error);
      }
    }
    return null;
  }

  /**
   * Kiểm tra quyền truy cập phiên họp cho cuộc họp cá nhân (personal meeting)
   * Chỉ chủ cuộc họp mới có quyền xem lịch sử phiên họp
   */
  async checkPersonalMeetingAccess(meetingCode: string, userId?: string) {
    if (!meetingCode) return null;
    const cleanCode = meetingCode.trim();
    const meeting = await this.meetingModel
      .findOne({ meetingCode: cleanCode })
      .lean()
      .exec();
    if (!meeting) {
      throw new AppException(ErrorCode.MEETING_NOT_FOUND);
    }
    if (meeting.type === "personal" && userId && meeting.ownerId !== userId) {
      throw new AppException(ErrorCode.INVALID_PERMISSION);
    }
    return meeting;
  }

  /**
   * Lấy danh sách các session của 1 meetingCode có phân trang
   */
  async getMeetingSessions(
    meetingCode: string,
    userId?: string,
    cursor?: string,
    limit: number = 50,
  ): Promise<PageResponse<MeetingSessionResponse>> {
    if (!meetingCode || !meetingCode.trim()) {
      return {
        items: [],
        nextCursor: null,
        hasNext: false,
        limit,
      };
    }

    const cleanCode = meetingCode.trim();
    await this.checkPersonalMeetingAccess(cleanCode, userId);

    const filter: Record<string, any> = { meetingCode: cleanCode };

    if (cursor && Types.ObjectId.isValid(cursor)) {
      filter._id = { $lt: new Types.ObjectId(cursor) };
    }

    // Query limit + 1 phần tử để kiểm tra hasNext mà không cần countDocuments
    const sessions = await this.sessionModel
      .find(filter)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean()
      .exec();

    const hasNext = sessions.length > limit;
    const pagedSessions = hasNext ? sessions.slice(0, limit) : sessions;
    const sessionIds = pagedSessions.map((s: any) => s._id.toString());

    // Đếm số người tham gia (attendance) cho từng session trong trang hiện tại
    const participantCountsMap = new Map<string, number>();
    if (sessionIds.length > 0) {
      try {
        const counts = await this.attendanceModel.aggregate([
          { $match: { sessionId: { $in: sessionIds } } },
          { $group: { _id: "$sessionId", count: { $sum: 1 } } },
        ]);
        counts.forEach((c) => {
          participantCountsMap.set(c._id.toString(), c.count);
        });
      } catch (e) {
        console.error("Lỗi khi lấy số lượng người tham gia:", e);
      }
    }

    const items: MeetingSessionResponse[] = pagedSessions.map((doc: any) => {
      const started = doc.startedAt
        ? new Date(doc.startedAt)
        : doc.createdAt
          ? new Date(doc.createdAt)
          : new Date();
      let durationSeconds = 0;
      if (doc.endedAt) {
        durationSeconds = Math.max(
          0,
          Math.floor(
            (new Date(doc.endedAt).getTime() - started.getTime()) / 1000,
          ),
        );
      } else if (doc.status === "ongoing") {
        durationSeconds = Math.max(
          0,
          Math.floor((Date.now() - started.getTime()) / 1000),
        );
      }

      return {
        _id: doc._id.toString(),
        meetingCode: doc.meetingCode,
        status: doc.status as "ongoing" | "ended",
        sessionFolder: doc.sessionFolder,
        recordings: doc.recordings || [],
        summary: doc.summary,
        summaryStatus: doc.summaryStatus || "none",
        summaryReason: doc.summaryReason,
        startedAt: doc.startedAt || doc.createdAt,
        endedAt: doc.endedAt,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        durationSeconds,
        totalParticipants: participantCountsMap.get(doc._id.toString()) || 0,
      };
    });

    const nextCursor =
      hasNext && items.length > 0 ? items[items.length - 1]._id : null;

    return {
      items,
      nextCursor,
      hasNext,
      limit,
    };
  }

  /**
   * Lấy chi tiết của một phiên họp cụ thể
   */
  async getMeetingSessionDetails(
    meetingCode: string,
    sessionId: string,
    userId?: string,
  ): Promise<MeetingSessionResponse> {
    if (!meetingCode || !sessionId) {
      throw new AppException(ErrorCode.MEETING_NOT_FOUND);
    }

    const cleanCode = meetingCode.trim();
    await this.checkPersonalMeetingAccess(cleanCode, userId);

    const doc: any = await this.sessionModel
      .findOne({ _id: sessionId, meetingCode: cleanCode })
      .lean()
      .exec();

    if (!doc) {
      throw new AppException(ErrorCode.MEETING_INVITE_SESSION_NOT_FOUND);
    }

    let participantCount = 0;
    try {
      participantCount = await this.attendanceModel.countDocuments({
        sessionId: doc._id.toString(),
      });
    } catch (e) {
      console.error("Lỗi khi đếm người tham gia session:", e);
    }

    const started = doc.startedAt
      ? new Date(doc.startedAt)
      : doc.createdAt
        ? new Date(doc.createdAt)
        : new Date();
    let durationSeconds = 0;
    if (doc.endedAt) {
      durationSeconds = Math.max(
        0,
        Math.floor(
          (new Date(doc.endedAt).getTime() - started.getTime()) / 1000,
        ),
      );
    } else if (doc.status === "ongoing") {
      durationSeconds = Math.max(
        0,
        Math.floor((Date.now() - started.getTime()) / 1000),
      );
    }

    return {
      _id: doc._id.toString(),
      meetingCode: doc.meetingCode,
      status: doc.status as "ongoing" | "ended",
      sessionFolder: doc.sessionFolder,
      recordings: doc.recordings || [],
      summary: doc.summary,
      summaryStatus: doc.summaryStatus || "none",
      summaryReason: doc.summaryReason,
      startedAt: doc.startedAt || doc.createdAt,
      endedAt: doc.endedAt,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      durationSeconds,
      totalParticipants: participantCount,
    };
  }
}

