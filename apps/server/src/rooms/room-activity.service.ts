import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { OnEvent } from "@nestjs/event-emitter";
import { Model } from "mongoose";
import {
  RoomActivity,
  RoomActivityDocument,
  RoomActivityType,
} from "./schemas/room-activity.schema";
import { User, UserDocument } from "../users/schemas/user.schema";

export const ROOM_ACTIVITY_EVENT = "room.activity";

export interface LogRoomActivityPayload {
  roomId: string;
  type: RoomActivityType;
  actorId?: string;
  actorName?: string;
  targetUserId?: string;
  targetUserName?: string;
  channelId?: string;
  channelName?: string;
  isPrivate?: boolean;
  oldName?: string;
  newName?: string;
  oldRole?: string;
  newRole?: string;
  reason?: string;
  adminEmail?: string;
  source?: "join_code" | "added_by_member" | "admin" | "owner_left" | "report";
  details?: string;
  extra?: Record<string, unknown>;
}

/**
 * Service ghi nhận nhật ký hoạt động phòng (RoomActivity) hoàn toàn bất đồng bộ.
 * - Không bao giờ chặn response của API chính.
 * - Tự động tra cứu displayName của actor/target ở background nếu chưa truyền sẵn.
 * - Mọi lỗi DB đều được bắt gọn để không ảnh hưởng tới luồng nghiệp vụ chính.
 */
@Injectable()
export class RoomActivityService {
  private readonly logger = new Logger(RoomActivityService.name);

  constructor(
    @InjectModel(RoomActivity.name)
    private readonly activityModel: Model<RoomActivityDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * Lên lịch ghi log bất đồng bộ (non-blocking) qua setImmediate
   */
  logAsync(payload: LogRoomActivityPayload): void {
    if (!payload?.roomId || !payload?.type) return;
    setImmediate(() => {
      this.persistActivity(payload).catch((err) => {
        this.logger.error(
          `[RoomActivity] Lỗi ghi activity ${payload.type} cho phòng ${payload.roomId}:`,
          err,
        );
      });
    });
  }

  /**
   * Lắng nghe sự kiện "room.activity" từ các module khác (Admin, Reports, Meetings...)
   */
  @OnEvent(ROOM_ACTIVITY_EVENT, { async: true })
  async handleRoomActivityEvent(payload: LogRoomActivityPayload): Promise<void> {
    if (!payload?.roomId || !payload?.type) return;
    try {
      await this.persistActivity(payload);
    } catch (err) {
      this.logger.error(
        `[RoomActivity] Lỗi xử lý event ${payload.type} cho phòng ${payload.roomId}:`,
        err,
      );
    }
  }

  private async persistActivity(payload: LogRoomActivityPayload): Promise<void> {
    let actorName = payload.actorName;
    let targetUserName = payload.targetUserName;

    // Tự động tra cứu tên hiển thị ở background nếu chỉ truyền ID
    const idsToLookup: string[] = [];
    if (payload.actorId && !actorName) idsToLookup.push(payload.actorId);
    if (payload.targetUserId && !targetUserName) {
      idsToLookup.push(payload.targetUserId);
    }

    if (idsToLookup.length > 0) {
      const uniqueIds = Array.from(new Set(idsToLookup));
      const users = await this.userModel
        .find({ supabaseId: { $in: uniqueIds } })
        .select("supabaseId displayName email")
        .lean()
        .exec();

      const userMap = new Map(users.map((u) => [u.supabaseId, u]));
      if (payload.actorId && !actorName) {
        const u = userMap.get(payload.actorId);
        actorName = u?.displayName || u?.email || undefined;
      }
      if (payload.targetUserId && !targetUserName) {
        const u = userMap.get(payload.targetUserId);
        targetUserName = u?.displayName || u?.email || undefined;
      }
    }

    const details =
      payload.details ||
      this.buildFallbackDetails({
        ...payload,
        actorName,
        targetUserName,
      });

    await this.activityModel.create({
      roomId: payload.roomId.toString(),
      type: payload.type,
      metadata: {
        ...(payload.extra || {}),
        ...(payload.actorId && {
          userId: payload.actorId,
          actorId: payload.actorId,
        }),
        ...(actorName && { actorName }),
        ...(payload.targetUserId && { targetUserId: payload.targetUserId }),
        ...(targetUserName && { targetUserName }),
        ...(payload.channelId && { channelId: payload.channelId }),
        ...(payload.channelName && { channelName: payload.channelName }),
        ...(payload.isPrivate !== undefined && {
          isPrivate: payload.isPrivate,
        }),
        ...(payload.oldName && { oldName: payload.oldName }),
        ...(payload.newName && { newName: payload.newName }),
        ...(payload.oldRole && { oldRole: payload.oldRole }),
        ...(payload.newRole && { newRole: payload.newRole }),
        ...(payload.reason && { reason: payload.reason }),
        ...(payload.adminEmail && { adminEmail: payload.adminEmail }),
        ...(payload.source && { source: payload.source }),
        details,
      },
    });
  }

  private buildFallbackDetails(p: LogRoomActivityPayload): string {
    const actor = p.actorName || p.adminEmail || "Người dùng";
    const target = p.targetUserName || "Thành viên";
    const channel = p.channelName ? `#${p.channelName}` : "kênh";

    switch (p.type) {
      case "CREATED":
        return `${actor} đã tạo phòng${p.newName ? ` "${p.newName}"` : ""}.`;
      case "RENAMED":
        return `${actor} đã đổi tên phòng từ "${p.oldName || ""}" thành "${p.newName || ""}".`;
      case "DISBANDED":
        if (p.source === "admin") {
          return `Admin (${p.adminEmail || "Hệ thống"}) đã giải tán phòng${p.reason ? `: ${p.reason}` : "."}`;
        }
        if (p.source === "owner_left") {
          return `${actor} (thành viên cuối cùng) đã rời phòng, phòng tự động giải tán.`;
        }
        return `${actor} đã giải tán phòng.`;
      case "BLOCKED":
        return `Admin đã khóa phòng vi phạm${p.reason ? `: ${p.reason}` : "."}`;
      case "USER_JOINED":
        if (p.source === "added_by_member") {
          return `${actor} đã thêm ${target} vào phòng.`;
        }
        return `${actor} đã tham gia phòng bằng mã mời.`;
      case "USER_LEFT":
        return `${actor} đã rời khỏi phòng.`;
      case "MEMBER_REMOVED":
        return `${actor} đã xóa ${target} khỏi phòng.`;
      case "ROLE_UPDATED":
        return p.newRole === "admin"
          ? `${actor} đã bổ nhiệm ${target} làm Phó phòng.`
          : `${actor} đã thu hồi quyền Phó phòng của ${target}.`;
      case "OWNER_TRANSFERRED":
        return `${actor} đã chuyển quyền Chủ phòng cho ${target}.`;
      case "CHANNEL_CREATED":
        return `${actor} đã tạo ${p.isPrivate ? "kênh riêng tư" : "kênh công khai"} ${channel}.`;
      case "CHANNEL_RENAMED":
        return `${actor} đã đổi tên kênh từ "${p.oldName || ""}" thành "${p.newName || ""}".`;
      case "CHANNEL_DELETED":
        return `${actor} đã xóa kênh ${channel}.`;
      case "CHANNEL_MEMBER_ADDED":
        return `${actor} đã thêm ${target} vào kênh ${channel}.`;
      case "CHANNEL_MEMBER_REMOVED":
        return `${actor} đã xóa ${target} khỏi kênh ${channel}.`;
      case "CHANNEL_MEMBER_LEFT":
        return `${actor} đã rời khỏi kênh ${channel}.`;
      case "CHANNEL_ROLE_UPDATED":
        return p.newRole === "admin"
          ? `${actor} đã bổ nhiệm ${target} làm Phó nhóm trong kênh ${channel}.`
          : `${actor} đã chuyển vai trò của ${target} thành Thành viên trong kênh ${channel}.`;
      default:
        return p.type;
    }
  }
}

