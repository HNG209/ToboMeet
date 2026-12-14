import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
  forwardRef,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Room, RoomDocument } from "../rooms/schemas/room.schema";
import {
  RoomReport,
  RoomReportDocument,
} from "../rooms/schemas/room-report.schema";
import {
  RoomActivity,
  RoomActivityDocument,
} from "../rooms/schemas/room-activity.schema";
import { Meeting, MeetingDocument } from "../meetings/schemas/meeting.schema";
import {
  MeetingSession,
  MeetingSessionDocument,
} from "../meetings/schemas/meeting-session.schema";
import { User, UserDocument } from "../users/schemas/user.schema";
import { MeetingsService } from "../meetings/meetings.service";
import { MeetingsGateway } from "../meetings/meetings.gateway";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { ROOM_ACTIVITY_EVENT } from "../rooms/room-activity.service";
import * as path from "path";
import * as fs from "fs";
import * as nodemailer from "nodemailer";

@Injectable()
export class AdminRoomsService {
  private transporter: nodemailer.Transporter;

  constructor(
    @InjectModel(Room.name) private roomModel: Model<RoomDocument>,
    @InjectModel(RoomReport.name)
    private reportModel: Model<RoomReportDocument>,
    @InjectModel(RoomActivity.name)
    private activityModel: Model<RoomActivityDocument>,
    @InjectModel(Meeting.name) private meetingModel: Model<MeetingDocument>,
    @InjectModel(MeetingSession.name)
    private meetingSessionModel: Model<MeetingSessionDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private readonly meetingsService: MeetingsService,
    @Inject(forwardRef(() => MeetingsGateway))
    private readonly meetingsGateway: MeetingsGateway,
    private readonly eventEmitter: EventEmitter2,
  ) {
    // Khởi tạo mailer tương tự admin.service
    const host = process.env.SMTP_HOST || "smtp.gmail.com";
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    const secure = process.env.SMTP_SECURE === "true";
    const userMail = process.env.SMTP_USER || "";
    const pass = process.env.SMTP_PASS || "";

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: {
        user: userMail,
        pass,
      },
    });
  }

  private logAudit(action: string, adminEmail: string, details: string) {
    try {
      const logPath = path.join(process.cwd(), "audit.log");
      const timestamp = new Date().toISOString();
      const logLine = `[${timestamp}] ADMIN_ROOM_ACTION - ${adminEmail} - Action: ${action} - Details: ${details}\n`;
      fs.appendFileSync(logPath, logLine, "utf8");
    } catch (e) {
      console.error("Không thể ghi file audit.log", e);
    }
  }

  async getStats() {
    const [total, active, disbanded] = await Promise.all([
      this.roomModel.countDocuments({}),
      this.roomModel.countDocuments({
        isDeleted: { $ne: true },
        $or: [{ status: "active" }, { status: { $exists: false } }],
      }),
      this.roomModel.countDocuments({
        $or: [{ status: "disbanded" }, { isDeleted: true }],
      }),
    ]);

    // Đếm số phòng bị báo cáo (có ít nhất 1 report)
    const reportedRooms = await this.reportModel.distinct("roomId");
    const reported = reportedRooms.length;

    return {
      total,
      active,
      disbanded,
      reported,
    };
  }

  async getRoomsList(queryDto: {
    q?: string;
    status?: string;
    timeRange?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: string;
  }) {
    const page = queryDto.page || 1;
    const limit = queryDto.limit || 10;
    const skip = (page - 1) * limit;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const andConditions: any[] = [];

    // Search query q
    if (queryDto.q && queryDto.q.trim()) {
      const q = queryDto.q.trim();
      const ownerIds = await this.userModel
        .find({
          $or: [
            { displayName: { $regex: q, $options: "i" } },
            { email: { $regex: q, $options: "i" } },
          ],
        })
        .select("supabaseId")
        .lean()
        .exec();

      const ownerSupabaseIds = ownerIds.map((u) => u.supabaseId);

      andConditions.push({
        $or: [
          { name: { $regex: q, $options: "i" } },
          { code: { $regex: q, $options: "i" } },
          { ownerId: { $in: ownerSupabaseIds } },
        ],
      });
    }

    // Filter status (hỗ trợ cả phòng đã giải tán bởi chủ phòng có isDeleted: true)
    if (queryDto.status && queryDto.status !== "all") {
      if (queryDto.status === "disbanded") {
        andConditions.push({
          $or: [{ status: "disbanded" }, { isDeleted: true }],
        });
      } else if (queryDto.status === "active") {
        andConditions.push({
          isDeleted: { $ne: true },
          $or: [{ status: "active" }, { status: { $exists: false } }],
        });
      } else {
        andConditions.push({
          status: queryDto.status,
          isDeleted: { $ne: true },
        });
      }
    }

    // Filter time range
    if (queryDto.timeRange && queryDto.timeRange !== "all") {
      const now = new Date();
      if (queryDto.timeRange === "today") {
        const startOfToday = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate(),
        );
        andConditions.push({ createdAt: { $gte: startOfToday } });
      } else if (queryDto.timeRange === "7days") {
        const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        andConditions.push({ createdAt: { $gte: sevenDaysAgo } });
      } else if (queryDto.timeRange === "30days") {
        const thirtyDaysAgo = new Date(
          now.getTime() - 30 * 24 * 60 * 60 * 1000,
        );
        andConditions.push({ createdAt: { $gte: thirtyDaysAgo } });
      } else if (
        queryDto.timeRange === "custom" &&
        (queryDto.startDate || queryDto.endDate)
      ) {
        const dateFilter: Record<string, Date> = {};
        if (queryDto.startDate) {
          dateFilter.$gte = new Date(queryDto.startDate);
        }
        if (queryDto.endDate) {
          const end = new Date(queryDto.endDate);
          end.setHours(23, 59, 59, 999);
          dateFilter.$lte = end;
        }
        andConditions.push({ createdAt: dateFilter });
      }
    }

    const filter = andConditions.length > 0 ? { $and: andConditions } : {};

    // Sort mapping
    const sort: Record<string, 1 | -1> = {};
    const sortBy = queryDto.sortBy || "createdAt";
    const sortOrder = queryDto.sortOrder === "asc" ? 1 : -1;
    if (sortBy === "name") {
      sort.name = sortOrder;
    } else {
      sort.createdAt = sortOrder;
    }

    const [rooms, total] = await Promise.all([
      this.roomModel.find(filter).sort(sort).skip(skip).limit(limit).exec(),
      this.roomModel.countDocuments(filter),
    ]);

    // Fetch owners' user details
    const ownerIds = rooms.map((r) => r.ownerId);
    const users = await this.userModel
      .find({ supabaseId: { $in: ownerIds } })
      .exec();

    const roomsData = rooms.map((room) => {
      const owner = users.find((u) => u.supabaseId === room.ownerId);
      const effectiveStatus =
        room.isDeleted || room.status === "disbanded"
          ? "disbanded"
          : room.status || "active";
      return {
        id: room._id,
        name: room.name,
        code: room.code,
        status: effectiveStatus,
        createdAt: (room as unknown as { createdAt: Date }).createdAt,
        membersCount: room.members?.length || 0,
        owner: {
          displayName: owner?.displayName || "Người dùng ẩn danh",
          email: owner?.email || "",
        },
      };
    });

    return {
      rooms: roomsData,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getRoomDetails(roomId: string) {
    const room = await this.roomModel.findById(roomId).exec();
    if (!room) {
      throw new NotFoundException("Phòng không tồn tại");
    }

    // Fetch owner details
    const owner = await this.userModel
      .findOne({ supabaseId: room.ownerId })
      .exec();

    // Fetch all members' detailed info
    const memberUserIds = room.members.map((m) => m.userId);
    const users = await this.userModel
      .find({ supabaseId: { $in: memberUserIds } })
      .exec();

    const membersList = room.members.map((member) => {
      const u = users.find((userItem) => userItem.supabaseId === member.userId);
      return {
        userId: member.userId,
        role: member.role,
        joinedAt: member.joinedAt,
        displayName: u?.displayName || "Người dùng ẩn danh",
        email: u?.email || "",
        avatarUrl: u?.avatarUrl || "",
        status: member.status === "left" ? "Đã rời" : "Đang trong phòng",
      };
    });

    // Fetch reports
    const reports = await this.reportModel.find({ roomId }).exec();
    const reporterIds = reports.map((rep) => rep.reporterId);
    const reporters = await this.userModel
      .find({ supabaseId: { $in: reporterIds } })
      .exec();

    const reportsList = reports.map((rep) => {
      const reporter = reporters.find((u) => u.supabaseId === rep.reporterId);
      return {
        id: rep._id,
        reporterName: reporter?.displayName || "Người dùng ẩn danh",
        reason: rep.reason,
        details: rep.description || "",
        status: rep.status,
        createdAt: (rep as unknown as { createdAt: Date }).createdAt,
      };
    });

    // Fetch activity log (timeline — mới nhất lên đầu)
    const activities = await this.activityModel
      .find({ roomId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean()
      .exec();

    // Stats calculations
    const totalParticipants =
      room.members?.filter((m) => m.status !== "left" && m.status !== "removed")
        .length || 0;

    let onlineParticipants = 0;
    if (room.members && room.members.length > 0) {
      for (const m of room.members) {
        if (m.status !== "left" && m.status !== "removed") {
          const userSocketRoom =
            this.meetingsGateway.server?.sockets?.adapter?.rooms?.get(
              `user_${m.userId}`,
            );
          if (userSocketRoom && userSocketRoom.size > 0) {
            onlineParticipants++;
          }
        }
      }
    }

    const totalChannels = (room.channels || []).filter(
      (c: any) => c.isDeleted !== true,
    ).length;
    const roomMeetings = await this.meetingModel
      .find({ roomId })
      .select("meetingCode")
      .lean()
      .exec();
    const roomMeetingCodes = roomMeetings
      .map((m) => m.meetingCode)
      .filter(Boolean);
    const totalMeetings =
      roomMeetingCodes.length > 0
        ? await this.meetingSessionModel
            .countDocuments({ meetingCode: { $in: roomMeetingCodes } })
            .exec()
        : 0;
    const totalMessages =
      (await this.activityModel
        .countDocuments({ roomId, type: "MESSAGE_SENT" })
        .exec()) || 0;
    const totalPolls =
      (await this.activityModel
        .countDocuments({ roomId, type: "POLL_CREATED" })
        .exec()) || 0;
    const totalWhiteboards =
      (await this.activityModel
        .countDocuments({ roomId, type: "WHITEBOARD_CREATED" })
        .exec()) || 0;

    const stats = {
      totalParticipants,
      onlineParticipants,
      totalChannels,
      totalMeetings,
      totalMessages,
      totalPolls,
      totalWhiteboards,
    };

    const effectiveStatus =
      room.isDeleted || room.status === "disbanded"
        ? "disbanded"
        : room.status || "active";

    return {
      id: room._id,
      name: room.name,
      code: room.code,
      status: effectiveStatus,
      createdAt: (room as unknown as { createdAt: Date }).createdAt,
      owner: {
        displayName: owner?.displayName || "Người dùng ẩn danh",
        email: owner?.email || "",
      },
      members: membersList,
      reports: reportsList,
      activities,
      stats,
    };
  }

  async disbandRoom(roomId: string, reason: string, adminEmail: string) {
    const room = await this.roomModel.findById(roomId).exec();
    if (!room) {
      throw new NotFoundException("Phòng không tồn tại");
    }

    if (room.status === "disbanded" || room.isDeleted) {
      throw new BadRequestException("Phòng họp đã được giải tán trước đó");
    }

    // 1. Kick all participants using LiveKit server SDK via meetingsService
    try {
      // Tìm các phiên họp đang hoạt động thuộc phòng này (qua Meeting -> MeetingSession) và kết thúc chúng
      const roomMeetings = await this.meetingModel
        .find({ roomId: room._id.toString() })
        .select("meetingCode")
        .lean()
        .exec();
      const meetingCodes = roomMeetings.map((m) => m.meetingCode).filter(Boolean);
      if (meetingCodes.length > 0) {
        const activeSessions = await this.meetingSessionModel
          .find({ meetingCode: { $in: meetingCodes }, status: "ongoing" })
          .select("meetingCode")
          .lean()
          .exec();
        for (const session of activeSessions) {
          await this.meetingsService.endMeetingByCode(session.meetingCode);
        }
      }
    } catch (err) {
      console.error("Lỗi khi kết thúc cuộc họp trên LiveKit:", err);
    }

    // 2. Update status to disbanded (đồng bộ với RoomsService.disbandRoom)
    room.status = "disbanded";
    room.isDeleted = true;
    await room.save();

    // 3. Log RoomActivity bất đồng bộ (không chặn HTTP response)
    this.eventEmitter.emit(ROOM_ACTIVITY_EVENT, {
      roomId: room._id.toString(),
      type: "DISBANDED",
      adminEmail,
      reason,
      source: "admin",
    });

    // 4. Log Audit Log
    this.logAudit(
      "DISBAND_ROOM",
      adminEmail,
      `Room: ${room.name} (${room.code}) - Reason: ${reason}`,
    );

    // 5. Send Email to Host
    const host = await this.userModel
      .findOne({ supabaseId: room.ownerId })
      .exec();
    if (host && host.email) {
      try {
        const mailOptions = {
          from: `"ToboMeet System" <${process.env.SMTP_USER}>`,
          to: host.email,
          subject: `[ToboMeet] Thông báo giải tán phòng họp: ${room.name}`,
          text: `Xin chào ${host.displayName || "chủ phòng"},\n\nPhòng họp "${room.name}" (Mã phòng: ${room.code}) của bạn đã bị Quản trị viên giải tán do vi phạm chính sách: ${reason}.\n\nMọi kết nối đến phòng đã bị ngắt. Vui lòng liên hệ hỗ trợ nếu cần thêm thông tin.\n\nTrân trọng,\nĐội ngũ ToboMeet.`,
          html: `<p>Xin chào <strong>${host.displayName || "chủ phòng"}</strong>,</p><p>Phòng họp <strong>"${room.name}"</strong> (Mã phòng: ${room.code}) của bạn đã bị Quản trị viên giải tán do vi phạm chính sách: <strong>${reason}</strong>.</p><p>Mọi kết nối đến phòng đã bị ngắt. Vui lòng liên hệ bộ phận hỗ trợ nếu cần biết thêm thông tin chi tiết.</p><p>Trân trọng,<br>Đội ngũ ToboMeet.</p>`,
        };
        await this.transporter.sendMail(mailOptions);
      } catch (mailErr) {
        console.error(
          `Không thể gửi email giải tán phòng đến ${host.email}:`,
          mailErr,
        );
      }
    }

    return { success: true, message: "Giải tán phòng họp thành công" };
  }
}
