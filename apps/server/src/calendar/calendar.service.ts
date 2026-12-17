import { BadRequestException, ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

import { CalendarEvent, CalendarEventDocument } from "./schemas/calendar-event.schema";
import { User, UserDocument } from "../users/schemas/user.schema";
import { Room, RoomDocument } from "../rooms/schemas/room.schema";
import { rrulestr } from "rrule";
import { AppGateway } from "../core/gateways/app.gateway";
import { UpdateEventDto } from "./dto/update-event.dto";
import { CreateEventDto } from "./dto/create-event.dto";
import {
  CalendarRSVPMember,
  CalendarRSVPStatus,
  ErrorCode,
} from "@tobomeet/shared/types";
import { AppException } from "../core/exceptions/app.exception";
import { MeetingsService } from "../meetings/meetings.service";
import { EventEmitter2 } from "@nestjs/event-emitter";

import { Assignment, AssignmentDocument } from "../assignments/schemas/assignment.schema";
import {
  AssignmentSubmission,
  AssignmentSubmissionDocument,
} from "../assignments/schemas/submission.schema";
import { SchedulerClientService } from "../scheduler-client/scheduler-client.service";
import { VectorDbService } from "../vector-db/vector-db.service";

@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);
  // Tuần tự hóa và gộp đồng bộ acceptedUserIds lên Pinecone theo từng eventId để tránh ghi đè ngược metadata cũ
  private readonly pineconeSyncInFlight = new Set<string>();
  private readonly pineconeSyncDirty = new Set<string>();

  constructor(
    @InjectModel(CalendarEvent.name)
    private calendarEventModel: Model<CalendarEventDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Room.name) private roomModel: Model<RoomDocument>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    @InjectModel("Post") private postModel: Model<any>,
    @InjectModel(Assignment.name)
    private assignmentModel: Model<AssignmentDocument>,
    @InjectModel(AssignmentSubmission.name)
    private submissionModel: Model<AssignmentSubmissionDocument>,
    private readonly appGateway: AppGateway,
    private readonly meetingsService: MeetingsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly schedulerClientService: SchedulerClientService,
    private readonly vectorDbService: VectorDbService,
  ) { }

  /**
   * Tạo lịch họp mới
   */
  async createEvent(userId: string, data: CreateEventDto) {
    const start = new Date(data.startDate);
    const end = new Date(data.endDate);

    // Kiểm tra tính hợp lệ của Room và Channel trong DB cho channel_meeting
    if (data.roomType === "channel_meeting" && data.roomId && data.channelId) {
      const room = await this.roomModel.findOne({
        _id: data.roomId,
        isDeleted: { $ne: true },
      });
      if (!room) {
        throw new AppException(ErrorCode.CALENDAR_ROOM_NOT_FOUND);
      }
      const channelExists = room.channels.some(
        (ch) => ch._id?.toString() === data.channelId && ch.isDeleted !== true,
      );
      if (!channelExists) {
        throw new AppException(ErrorCode.CALENDAR_CHANNEL_NOT_FOUND);
      }
    }

    // Lấy meeting code từ MeetingService thay cho random string
    const { meetingCode } = await this.meetingsService.ensureMeetingCode({
      roomType: data.roomType,
      userId,
      roomId: data.roomId,
      channelId: data.channelId,
    });

    const isChannelMeeting = Boolean(
      (data.roomType === "channel_meeting" || data.channelId) &&
      data.roomId &&
      data.channelId,
    );

    // Lấy mảng userIds cho khách mời riêng lẻ (không phải lịch trong kênh)
    // Tối ưu: Dùng trực tiếp userId từ request/FE (0 query DB). Nếu chỉ có email (ví dụ từ AI Agent), query gộp 1 lần.
    const inviteeUserIds: string[] = [];
    if (!isChannelMeeting && data.invitees && data.invitees.length > 0) {
      const emailOnlyInvitees: string[] = [];
      for (const invitee of data.invitees) {
        const uId = invitee.userId || (invitee as any).id || (invitee as any)._id;
        if (uId && uId !== userId && !inviteeUserIds.includes(uId)) {
          inviteeUserIds.push(uId);
        } else if (!uId && invitee.email) {
          emailOnlyInvitees.push(invitee.email.trim().toLowerCase());
        }
      }

      if (emailOnlyInvitees.length > 0) {
        const foundUsers = await this.userModel
          .find({ email: { $in: emailOnlyInvitees } })
          .select("supabaseId")
          .lean()
          .exec();
        for (const u of foundUsers) {
          if (u.supabaseId && u.supabaseId !== userId && !inviteeUserIds.includes(u.supabaseId)) {
            inviteeUserIds.push(u.supabaseId);
          }
        }
      }
    }

    // Nghiệp vụ: Người tạo lịch luôn là acceptedUser
    // Đối với lịch trong kênh: CHỈ gán người tạo vào acceptedUserIds, thành viên khác trong kênh sẽ bấm tham gia (RSVP) sau
    const acceptedUserIds: string[] = [userId];

    // Trích xuất recurrenceEndDate từ RRULE (nếu có UNTIL)
    let isRecurring = false;
    let recurrenceEndDate: Date | null = null;
    if (data.recurrenceRule) {
      isRecurring = true;
      const match = data.recurrenceRule.match(/UNTIL=([^;]+)/);
      if (match) {
        const untilStr = match[1];
        const formattedStr = untilStr.replace(
          /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
          "$1-$2-$3T$4:$5:$6Z",
        );
        recurrenceEndDate = new Date(formattedStr);
      }
    }

    // Tạo Event mới
    const event = await this.calendarEventModel.create({
      ...data,
      hostId: userId,
      meetingCode,
      startDate: start,
      endDate: end,
      isRecurring,
      recurrenceEndDate,
      acceptedUserIds,
      pendingUserIds: isChannelMeeting ? [] : inviteeUserIds,
      notificationsEnabledUserIds: [userId],
    });

    // Đồng bộ vector lên Pinecone (Chạy ngầm bất đồng bộ non-blocking để không chặn response)
    this.vectorDbService
      .upsertEventVector(
        event._id.toString(),
        event.title,
        event.description,
        userId,
        event.acceptedUserIds || [],
      )
      .catch((err: any) => {
        this.logger.warn(`Failed to upsert event vector: ${err?.message}`);
      });

    // Lấy thông tin host một lần duy nhất với .lean() để tái sử dụng, tránh query lặp 3 lần
    const hostUser = await this.userModel
      .findOne({ supabaseId: userId })
      .select("email displayName avatarUrl")
      .lean()
      .exec();
    const hostDisplayName =
      hostUser?.displayName ||
      hostUser?.email?.split("@")[0] ||
      "Người tổ chức";
    const hostAvatarUrl = hostUser?.avatarUrl || "";
    const hostEmail = hostUser?.email || "";

    // Đính kèm thông tin host để FE hiển thị ngay không cần fetch lại
    const eventWithHost = {
      ...event.toObject(),
      _id: event._id.toString(),
      hostEmail,
      hostDisplayName,
      hostAvatarUrl,
    };

    // Gửi thông báo lời mời cho những người được mời riêng lẻ (không gửi thông báo riêng cho thành viên kênh nếu là cuộc họp kênh)
    if (!isChannelMeeting && inviteeUserIds.length > 0) {
      this.eventEmitter.emit("notification.calendar_invite", {
        userIds: inviteeUserIds,
        referenceId: event._id.toString(),
        metadata: {
          eventId: event._id.toString(),
          title: event.title,
          startDate: event.startDate.toISOString(),
          inviterName: hostDisplayName,
        },
      });
    }

    let channelMeetingPost: any = null;

    // Nếu tạo trong Group/Channel, gửi cho mọi thành viên trong kênh qua Socket
    if (data.channelId && data.roomType === "channel_meeting" && data.roomId) {
      this.appGateway.server
        .to(data.channelId)
        .emit("channel_calendar_event_created", eventWithHost);

      // Tự động tạo meeting post trong bảng tin kênh
      try {
        const meetingPost = await this.postModel.create({
          roomId: data.roomId,
          channelId: data.channelId,
          authorId: userId,
          content: "Đã lên lịch cuộc họp",
          isMeeting: true,
          eventId: event._id.toString(),
          meetingCode: event.meetingCode,
          attachments: [],
          reactions: [],
          isEdited: false,
        });

        // Tái sử dụng hostUser đã fetch ở trên
        const postWithAuthor = {
          ...meetingPost.toObject(),
          _id: meetingPost._id.toString(),
          author: {
            userId: userId,
            displayName: hostDisplayName,
            avatarUrl: hostAvatarUrl,
            role: "member",
          },
          calendarEvent: {
            _id: event._id.toString(),
            title: event.title,
            startDate: event.startDate,
            endDate: event.endDate,
            meetingCode: event.meetingCode,
            hostId: event.hostId,
            roomId: event.roomId,
            channelId: event.channelId,
            roomType: event.roomType,
            isJoined: true,
          },
          commentsCount: 0,
          reactionStats: [],
          userReaction: null,
        };

        // Phát realtime qua Socket IO cho kênh bảng tin
        this.appGateway.server
          .to(`room_${data.roomId}`)
          .emit("post_created", postWithAuthor);

        channelMeetingPost = {
          ...postWithAuthor,
          calendarEvent: {
            ...postWithAuthor.calendarEvent,
            isJoined: false,
            isHost: false,
          },
        };
      } catch (err) {
        console.error("Lỗi khi tự động tạo post lịch họp kênh:", err);
      }

      // Gửi thông báo sự kiện kênh cho toàn bộ thành viên trong phòng (giao NotificationService xử lý bất đồng bộ)
      if (isChannelMeeting && data.roomId && data.channelId) {
        try {
          this.eventEmitter.emit("notification.channel_event_created", {
            roomId: data.roomId,
            channelId: data.channelId,
            hostId: userId,
            hostName: hostDisplayName,
            hostAvatarUrl: hostAvatarUrl,
            title: event.title,
            startDate: event.startDate.toISOString(),
            endDate: event.endDate.toISOString(),
            location: event.location,
            roomType: event.roomType,
            referenceId: event._id.toString(),
            eventData: eventWithHost,
            postData: channelMeetingPost,
          });
        } catch (err) {
          console.error("Lỗi khi phát thông báo lịch kênh mới:", err);
        }
      }
    } else if (data.channelId) {
      this.appGateway.server
        .to(data.channelId)
        .emit("channel_calendar_event_created", eventWithHost);
    }

    // Luôn đồng bộ sự kiện vừa tạo (cả lịch cá nhân lẫn lịch kênh) bất đồng bộ qua AppGateway
    if (acceptedUserIds.length > 0) {
      this.appGateway.emitToUsersAsync(
        acceptedUserIds,
        "calendar_event_created",
        eventWithHost,
      );
    }

    // Tính toán thời điểm đầu tiên để gọi scheduler service
    const firstTriggerDate = this.calculateFirstOccurrence(
      event.startDate,
      event.isRecurring,
      event.recurrenceRule,
      event.recurrenceExceptions,
    );

    this.schedulerClientService
      .scheduleJob({
        targetQueue: "calendar",
        triggerAt: firstTriggerDate,
        payload: {
          eventId: event._id.toString(),
          occurrenceDate: firstTriggerDate.toISOString(),
          title: event.title,
          meetingCode: event.meetingCode,
        },
      })
      .catch((err) => {
        this.logger.error(
          `Lỗi khi gửi lịch trình ban đầu sang Scheduler Service cho sự kiện ${event._id}:`,
          err,
        );
      });

    return { event: eventWithHost };
  }

  /**
   * Truy vấn lịch họp theo khoảng thời gian và sinh chuỗi lặp ảo
   */
  async getEvents(
    userId: string,
    startRange: string,
    endRange: string,
    filters?: { roomId?: string; createdByMe?: boolean },
  ) {
    const rangeStart = new Date(startRange);
    const rangeEnd = new Date(endRange);

    const andConditions: any[] = [];

    // Điều kiện quyền truy cập
    if (filters?.createdByMe) {
      andConditions.push({ hostId: userId });
    } else if (filters?.roomId) {
      andConditions.push({ roomId: filters.roomId });
    } else {
      // Lấy sự kiện tôi làm host HOẶC tôi đã ACCEPT
      andConditions.push({
        $or: [{ hostId: userId }, { acceptedUserIds: userId }],
      });
    }

    // Điều kiện thời gian
    // TH1: Sự kiện đơn lẻ — nằm trong khoảng range (overlap)
    // TH2: Sự kiện lặp — chuỗi đã bắt đầu trước rangeEnd và chưa kết thúc trước rangeStart
    andConditions.push({
      $or: [
        // TH1: Sự kiện đơn lẻ (isRecurring = false hoặc không có)
        {
          $and: [
            { isRecurring: { $ne: true } },
            { startDate: { $lte: rangeEnd } },
            { endDate: { $gte: rangeStart } },
          ],
        },
        // TH2: Sự kiện Lặp (isRecurring = true)
        {
          $and: [
            { isRecurring: true },
            { startDate: { $lte: rangeEnd } }, // Chuỗi đã bắt đầu trước khi range kết thúc
            {
              $or: [
                { recurrenceEndDate: null },           // Lặp vô hạn
                { recurrenceEndDate: { $exists: false } },
                { recurrenceEndDate: { $gte: rangeStart } }, // Kết thúc sau khi range bắt đầu
              ],
            },
          ],
        },
      ],
    });

    const query = { $and: andConditions };

    // Chạy song song: truy vấn CalendarEvent và danh sách phòng user đang tham gia (Room-first)
    const [events, userRooms] = await Promise.all([
      this.calendarEventModel.find(query).lean().exec(),
      filters?.createdByMe
        ? Promise.resolve([] as any[])
        : this.roomModel
            .find(
              {
                ...(filters?.roomId ? { _id: filters.roomId } : {}),
                isDeleted: { $ne: true },
                $or: [
                  { members: { $elemMatch: { userId, status: "active" } } },
                  { ownerId: userId },
                ],
              },
              {
                _id: 1,
                members: { $elemMatch: { userId, status: "active" } },
              },
            )
            .lean()
            .exec(),
    ]);

    const resultEvents: any[] = [];

    for (const event of events) {
      if (!event.isRecurring) {
        // Sự kiện đơn lẻ thông thường
        resultEvents.push(event);
      } else {
        // Sự kiện lặp chuẩn RFC 5545
        try {
          const offsetMs = 7 * 60 * 60 * 1000; // GMT+07:00 (Asia/Ho_Chi_Minh)
          const startMs = (event.startDate as any)?.getTime
            ? (event.startDate as any).getTime()
            : new Date(event.startDate).getTime();
          const endMs = (event.endDate as any)?.getTime
            ? (event.endDate as any).getTime()
            : new Date(event.endDate).getTime();

          const localStart = new Date(startMs + offsetMs);
          const localRangeStart = new Date(rangeStart.getTime() + offsetMs);
          const localRangeEnd = new Date(rangeEnd.getTime() + offsetMs);

          const rule = rrulestr(event.recurrenceRule, { dtstart: localStart });
          const occurrences = rule.between(localRangeStart, localRangeEnd, true);

          const duration = endMs - startMs;

          for (const occ of occurrences) {
            const dateStr = occ.toISOString().substring(0, 10);

            // Bỏ qua nếu ngày này nằm trong danh sách ngoại lệ (bị hủy)
            if (event.recurrenceExceptions?.includes(dateStr)) {
              continue;
            }

            const occStart = new Date(occ.getTime() - offsetMs);
            const occEnd = new Date(occStart.getTime() + duration);

            // Clone Event
            resultEvents.push({
              ...event,
              startDate: occStart,
              endDate: occEnd,
              isOccurrence: true,
              occurrenceDate: dateStr,
            });
          }
        } catch (e) {
          console.error("Lỗi parse RRULE:", e);
        }
      }
    }

    // Truy vấn Assignment đã được thu hẹp phạm vi theo phòng & đẩy điều kiện phân quyền xuống MongoDB
    // Hỗ trợ lấy cả nhiệm vụ có mốc bắt đầu (startDate) hoặc hạn nộp (deadline) nằm trong khoảng [rangeStart, rangeEnd]
    const assignmentTimeCondition = {
      $or: [
        { deadline: { $gte: rangeStart, $lte: rangeEnd } },
        { startDate: { $gte: rangeStart, $lte: rangeEnd } },
      ],
    };

    const userRoomIds = userRooms.map((r: any) => r._id.toString());
    let assignments: any[] = [];

    if (filters?.createdByMe) {
      const createdByMeQuery: Record<string, unknown> = {
        status: "published",
        createdBy: userId,
        ...assignmentTimeCondition,
      };
      if (filters.roomId) {
        createdByMeQuery.roomId = filters.roomId;
      }
      assignments = await this.assignmentModel
        .find(createdByMeQuery)
        .select(
          "title description roomId channelIds startDate createdAt deadline submissionPolicy createdBy",
        )
        .lean()
        .exec();
    } else if (userRoomIds.length > 0) {
      const memberIdentifiers = Array.from(
        new Set([
          userId,
          ...userRooms
            .map((r: any) => r.members?.[0]?._id?.toString())
            .filter(Boolean),
        ]),
      );

      const assignmentQuery = {
        $and: [
          { status: "published" },
          { roomId: { $in: userRoomIds } },
          assignmentTimeCondition,
          {
            $or: [
              { createdBy: userId },
              {
                recipientType: {
                  $nin: ["specific_members", "current_members"],
                },
              },
              { recipientMemberIds: { $size: 0 } },
              { recipientMemberIds: { $in: memberIdentifiers } },
            ],
          },
        ],
      };

      assignments = await this.assignmentModel
        .find(assignmentQuery)
        .select(
          "title description roomId channelIds startDate createdAt deadline submissionPolicy createdBy",
        )
        .lean()
        .exec();
    }

    // Gộp 1 lần query User duy nhất cho cả host của CalendarEvent và người giao của Assignment,
    // chạy song song với query AssignmentSubmission (chỉ select các trường cần thiết)
    const allUserIds = Array.from(
      new Set([
        ...resultEvents.map((e) => e.hostId).filter(Boolean),
        ...assignments.map((a) => a.createdBy).filter(Boolean),
      ]),
    );
    const assignmentIds = assignments.map((a) => a._id.toString());

    const [users, submissions] = await Promise.all([
      allUserIds.length > 0
        ? this.userModel
            .find({ supabaseId: { $in: allUserIds } })
            .select("supabaseId email displayName avatarUrl")
            .lean()
            .exec()
        : Promise.resolve([] as any[]),
      assignmentIds.length > 0
        ? this.submissionModel
            .find({
              studentId: userId,
              assignmentId: { $in: assignmentIds },
            })
            .select("assignmentId score submittedAt attemptNumber")
            .sort({ attemptNumber: -1 })
            .lean()
            .exec()
        : Promise.resolve([] as any[]),
    ]);

    const userMap = new Map<string, any>(
      users.map((u: any) => [u.supabaseId, u] as [string, any]),
    );

    const finalEvents: any[] = resultEvents.map((e) => {
      const hostUser = userMap.get(e.hostId);
      const eventObj = typeof e.toObject === "function" ? e.toObject() : e;
      return {
        ...eventObj,
        hostEmail: hostUser ? hostUser.email : "",
        hostDisplayName: hostUser
          ? hostUser.displayName || hostUser.email?.split("@")[0] || ""
          : "",
        hostAvatarUrl: hostUser ? hostUser.avatarUrl : "",
      };
    });

    if (assignments.length > 0) {
      const now = new Date();

      // Với nhiều lượt nộp (attemptNumber), ưu tiên bản đã chấm điểm, nếu không thì lấy lượt mới nhất
      const hasScore = (sub: any) =>
        sub?.score !== undefined && sub?.score !== null;
      const submissionMap = new Map<string, any>();
      for (const s of submissions) {
        const existing = submissionMap.get(s.assignmentId);
        if (!existing || (!hasScore(existing) && hasScore(s))) {
          submissionMap.set(s.assignmentId, s);
        }
      }

      for (const assignment of assignments) {
        // Xác định trạng thái của nhiệm vụ đối với người dùng này từ Cache Map O(1)
        let assignmentStatus:
          | "in_progress"
          | "submitted"
          | "graded"
          | "overdue"
          | "closed" = "in_progress";

        const submission = submissionMap.get(assignment._id.toString());

        if (
          assignment.submissionPolicy === "lock_after_deadline" &&
          assignment.deadline &&
          now > new Date(assignment.deadline)
        ) {
          assignmentStatus = "closed";
        }

        if (submission) {
          if (submission.score !== undefined && submission.score !== null) {
            assignmentStatus = "graded";
          } else {
            assignmentStatus = "submitted";
          }
        } else if (assignment.deadline && now > new Date(assignment.deadline)) {
          if (assignmentStatus !== "closed") {
            assignmentStatus = "overdue";
          }
        }

        // Thông tin người giao từ Map O(1)
        const creatorUser = userMap.get(assignment.createdBy);
        const anchorDate =
          assignment.deadline ||
          assignment.startDate ||
          (assignment as any).createdAt;

        finalEvents.push({
          _id: `assignment_${assignment._id}`,
          assignmentId: assignment._id.toString(),
          title: assignment.title || "Nhiệm vụ",
          description: assignment.description || "",
          startDate: anchorDate,
          endDate: anchorDate,
          assignmentStartDate:
            assignment.startDate || (assignment as any).createdAt,
          assignmentDueDate: assignment.deadline,
          eventType: "assignment",
          assignmentStatus,
          roomId: assignment.roomId,
          channelIds: assignment.channelIds || [],
          meetingCode: "",
          hostId: assignment.createdBy,
          hostEmail: creatorUser ? creatorUser.email : "",
          hostDisplayName: creatorUser
            ? creatorUser.displayName || creatorUser.email?.split("@")[0] || ""
            : "",
          hostAvatarUrl: creatorUser ? creatorUser.avatarUrl : "",
          roomType: "classroom",
          status: "active",
        });
      }
    }

    return finalEvents;
  }

  /**
   * Cập nhật lịch họp (Chỉ lần này / Toàn chuỗi)
   */
  async updateEvent(
    userId: string,
    eventId: string,
    updateType: "single" | "all",
    data: Partial<UpdateEventDto>,
    occurrenceDate?: string,
  ) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Kiểm tra quyền (Chỉ host mới có quyền sửa đổi)
    if (event.hostId !== userId) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_FORBIDDEN);
    }

    // Chặn cập nhật sự kiện nếu kênh của channel_meeting đã bị xóa mềm
    const targetRoomType = data.roomType || event.roomType;
    const targetRoomId = data.roomId || event.roomId;
    const targetChannelId = data.channelId || event.channelId;
    if (targetRoomType === "channel_meeting" && targetRoomId && targetChannelId) {
      const room = await this.roomModel.findOne({
        _id: targetRoomId,
        isDeleted: { $ne: true },
      });
      if (!room) {
        throw new AppException(ErrorCode.CALENDAR_ROOM_NOT_FOUND);
      }
      const channelExists = room.channels.some(
        (ch) => ch._id?.toString() === targetChannelId && ch.isDeleted !== true,
      );
      if (!channelExists) {
        throw new AppException(ErrorCode.CALENDAR_CHANNEL_NOT_FOUND);
      }
    }

    if (updateType === "single" && event.recurrenceRule && occurrenceDate) {
      // Chỉ chỉnh sửa 1 buổi đơn lẻ trong chuỗi lặp
      event.recurrenceExceptions.push(occurrenceDate);
      await event.save();

      // Tạo một CalendarEvent mới không lặp riêng biệt cho ngày này
      const originalStart = new Date(data.startDate || event.startDate);
      const originalEnd = new Date(data.endDate || event.endDate);

      const newEvent = await this.calendarEventModel.create({
        ...event.toObject(),
        _id: undefined,
        startDate: originalStart,
        endDate: originalEnd,
        recurrenceRule: undefined,
        recurrenceExceptions: [],
        title: data.title || event.title,
        description: data.description || event.description,
      });

      // Upsert vector cho sự kiện tách lẻ
      this.vectorDbService
        .upsertEventVector(
          newEvent._id.toString(),
          newEvent.title,
          newEvent.description,
          newEvent.hostId,
          newEvent.acceptedUserIds || [],
        )
        .catch((err) => {
          this.logger.warn(`Failed to upsert newEvent vector: ${err?.message}`);
        });

      const hostUser = await this.userModel
        .findOne({ supabaseId: event.hostId })
        .select("email displayName avatarUrl")
        .exec();
      const newEventWithHost = {
        ...newEvent.toObject(),
        hostEmail: hostUser?.email || "",
        hostDisplayName:
          hostUser?.displayName || hostUser?.email?.split("@")[0] || "",
        hostAvatarUrl: hostUser?.avatarUrl || "",
      };

      // Chỉ gửi realtime thông báo cho những người đã chấp nhận (acceptedUserIds) và host
      const targetUserIds = Array.from(
        new Set([event.hostId, ...(event.acceptedUserIds || [])]),
      ).filter(Boolean);

      const updatePayload = {
        eventId,
        updateType,
        occurrenceDate,
        event: newEventWithHost,
      };

      this.appGateway.emitToUsersAsync(
        targetUserIds,
        "calendar_event_updated",
        updatePayload,
      );
      return newEventWithHost;
    } else {
      // Chỉnh sửa toàn bộ chuỗi
      const updateData: any = {};
      if (data.title !== undefined) updateData.title = data.title;
      if (data.description !== undefined) updateData.description = data.description;
      if (data.location !== undefined) updateData.location = data.location;
      if (data.roomType !== undefined) updateData.roomType = data.roomType;
      if (data.startDate) updateData.startDate = new Date(data.startDate);
      if (data.endDate) updateData.endDate = new Date(data.endDate);

      if (data.recurrenceRule !== undefined) {
        if (data.recurrenceRule && data.recurrenceRule !== "NONE") {
          updateData.isRecurring = true;
          updateData.recurrenceRule = data.recurrenceRule;
          const match = data.recurrenceRule.match(/UNTIL=([^;]+)/);
          if (match) {
            const untilStr = match[1];
            const formattedStr = untilStr.replace(
              /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
              "$1-$2-$3T$4:$5:$6Z",
            );
            updateData.recurrenceEndDate = new Date(formattedStr);
          } else {
            updateData.recurrenceEndDate = null;
          }
        } else {
          updateData.isRecurring = false;
          updateData.recurrenceRule = null;
          updateData.recurrenceEndDate = null;
        }
      }

      const updatedEvent = await this.calendarEventModel.findByIdAndUpdate(
        eventId,
        { $set: updateData },
        { new: true },
      );

      if (!updatedEvent) {
        throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
      }

      // Cập nhật vector sự kiện lên Pinecone
      this.vectorDbService
        .upsertEventVector(
          updatedEvent._id.toString(),
          updatedEvent.title,
          updatedEvent.description,
          updatedEvent.hostId,
          updatedEvent.acceptedUserIds || [],
        )
        .catch((err) => {
          this.logger.warn(`Failed to update event vector: ${err?.message}`);
        });

      // Cập nhật lại bài đăng meeting post nếu là cuộc họp kênh
      if (
        updatedEvent.roomType === "channel_meeting" &&
        updatedEvent.roomId &&
        updatedEvent.channelId
      ) {
        try {
          const post = await this.postModel.findOneAndUpdate(
            { eventId: eventId, isDeleted: { $ne: true } },
            {
              $set: {
                meetingCode: updatedEvent.meetingCode,
              },
            },
            { new: true },
          );

          if (post) {
            const authorUser = await this.userModel
              .findOne({ supabaseId: post.authorId })
              .exec();
            const postWithAuthor = {
              ...post.toObject(),
              author: {
                userId: post.authorId,
                displayName:
                  authorUser?.displayName ||
                  authorUser?.email?.split("@")[0] ||
                  "Người dùng ẩn danh",
                avatarUrl: authorUser?.avatarUrl || "",
                role: "member",
              },
              calendarEvent: {
                _id: updatedEvent._id.toString(),
                title: updatedEvent.title,
                startDate: updatedEvent.startDate,
                endDate: updatedEvent.endDate,
                meetingCode: updatedEvent.meetingCode,
                hostId: updatedEvent.hostId,
                roomId: updatedEvent.roomId,
                channelId: updatedEvent.channelId,
                roomType: updatedEvent.roomType,
              },
            };
            this.appGateway.server
              .to(`room_${updatedEvent.roomId}`)
              .emit("post_updated", postWithAuthor);
          }
        } catch (err) {
          console.error("Lỗi cập nhật post lịch họp:", err);
        }
      }

      const hostUser = await this.userModel
        .findOne({ supabaseId: updatedEvent.hostId })
        .select("email displayName avatarUrl")
        .exec();
      const updatedEventWithHost = {
        ...updatedEvent.toObject(),
        hostEmail: hostUser?.email || "",
        hostDisplayName:
          hostUser?.displayName || hostUser?.email?.split("@")[0] || "",
        hostAvatarUrl: hostUser?.avatarUrl || "",
      };

      // Chỉ gửi realtime thông báo cho những người đã chấp nhận (acceptedUserIds) và host
      const targetUserIds = Array.from(
        new Set([updatedEvent.hostId, ...(updatedEvent.acceptedUserIds || [])]),
      ).filter(Boolean);

      const updatePayload = {
        eventId,
        updateType,
        event: updatedEventWithHost,
      };

      this.appGateway.emitToUsersAsync(
        targetUserIds,
        "calendar_event_updated",
        updatePayload,
      );
      return updatedEventWithHost;
    }
  }

  /**
   * Hủy lịch họp (Chỉ lần này / Toàn chuỗi)
   */
  async deleteEvent(
    userId: string,
    eventId: string,
    deleteType: "single" | "all",
    occurrenceDate?: string,
  ) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    if (event.hostId !== userId) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_FORBIDDEN);
    }

    if (
      deleteType === "single" &&
      (event.recurrenceRule || event.isRecurring) &&
      occurrenceDate
    ) {
      // Chỉ hủy buổi này: Thêm ngày hủy vào danh sách exceptions
      const cleanDate = occurrenceDate.substring(0, 10);
      if (!event.recurrenceExceptions) {
        event.recurrenceExceptions = [];
      }
      if (!event.recurrenceExceptions.includes(cleanDate)) {
        event.recurrenceExceptions.push(cleanDate);
        await event.save();
      }

      const targetUserIds = Array.from(
        new Set([event.hostId, ...(event.acceptedUserIds || [])]),
      ).filter(Boolean);

      const deletePayload = {
        eventId,
        deleteType,
        occurrenceDate: cleanDate,
        recurrenceExceptions: event.recurrenceExceptions,
      };

      this.appGateway.emitToUsersAsync(
        targetUserIds,
        "calendar_event_deleted",
        deletePayload,
      );

      return { success: true, recurrenceExceptions: event.recurrenceExceptions };
    } else {
      // Xử lý xóa bài đăng cuộc họp kênh trong bảng tin khi xóa toàn bộ
      if (
        event.roomType === "channel_meeting" &&
        event.roomId &&
        event.channelId
      ) {
        try {
          const post = await this.postModel.findOneAndUpdate(
            { eventId: eventId, isDeleted: { $ne: true } },
            { $set: { isDeleted: true } },
            { new: true },
          );
          if (post) {
            this.appGateway.server
              .to(`room_${event.roomId}`)
              .emit("post_deleted", { postId: post._id });
          }
        } catch (err) {
          console.error("Lỗi xóa bài đăng lịch họp:", err);
        }
      }

      const targetUserIds = Array.from(
        new Set([event.hostId, ...(event.acceptedUserIds || [])]),
      ).filter(Boolean);

      // Hủy toàn bộ chuỗi
      await this.calendarEventModel.findByIdAndDelete(eventId);

      // Xóa vector tương ứng trên Pinecone
      this.vectorDbService.deleteEventVector(eventId).catch((err) => {
        this.logger.warn(`Failed to delete event vector: ${err?.message}`);
      });

      // Hủy / xóa job tương ứng trong Scheduler Service
      this.schedulerClientService.cancelJobByEvent(eventId).catch((err) => {
        this.logger.error(
          `Lỗi khi hủy job trong Scheduler Service cho sự kiện ${eventId}:`,
          err,
        );
      });

      const deletePayload = {
        eventId,
        deleteType,
      };

      this.appGateway.emitToUsersAsync(
        targetUserIds,
        "calendar_event_deleted",
        deletePayload,
      );

      return { success: true };
    }
  }

  /**
   * Khôi phục 1 ngày đã hủy trong chuỗi lặp
   */
  async restoreOccurrence(
    userId: string,
    eventId: string,
    occurrenceDate: string,
  ) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    if (event.hostId !== userId) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_FORBIDDEN);
    }

    const cleanDate = occurrenceDate.substring(0, 10);
    if (
      event.recurrenceExceptions &&
      event.recurrenceExceptions.includes(cleanDate)
    ) {
      event.recurrenceExceptions = event.recurrenceExceptions.filter(
        (d) => d !== cleanDate,
      );
      await event.save();
    }

    const hostUser = await this.userModel
      .findOne({ supabaseId: event.hostId })
      .select("email displayName avatarUrl")
      .exec();
    const eventWithHost = {
      ...event.toObject(),
      hostEmail: hostUser?.email || "",
      hostDisplayName:
        hostUser?.displayName || hostUser?.email?.split("@")[0] || "",
      hostAvatarUrl: hostUser?.avatarUrl || "",
    };

    const targetUserIds = Array.from(
      new Set([event.hostId, ...(event.acceptedUserIds || [])]),
    ).filter(Boolean);

    const restorePayload = {
      eventId,
      updateType: "restore",
      occurrenceDate: cleanDate,
      event: eventWithHost,
    };

    this.appGateway.emitToUsersAsync(
      targetUserIds,
      "calendar_event_updated",
      restorePayload,
    );

    return {
      success: true,
      recurrenceExceptions: event.recurrenceExceptions || [],
      event: eventWithHost,
    };
  }

  /**
   * Phản hồi trạng thái RSVP
   */
  async updateRSVP(
    userId: string,
    eventId: string,
    status: CalendarRSVPStatus,
  ) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Host luôn là người tổ chức, không cần lưu vào mảng RSVP
    if (event.hostId === userId) {
      return { success: true, status: "ACCEPTED" };
    }

    // Nếu là sự kiện trong kênh: chỉ thành viên trong kênh mới được tham gia
    if (event.roomType === "channel_meeting" && event.roomId && event.channelId) {
      const room = await this.roomModel.findOne({
        _id: event.roomId,
        isDeleted: { $ne: true },
      });
      if (!room) {
        throw new BadRequestException("Phòng họp không tồn tại");
      }

      const channel = room.channels.find(
        (ch) => ch._id?.toString() === event.channelId && ch.isDeleted !== true,
      );
      if (!channel) {
        throw new BadRequestException("Kênh không tồn tại hoặc đã bị xóa");
      }

      const isRoomOwner = room.ownerId === userId;
      let isMember = false;
      if (channel.isPrivate) {
        isMember =
          isRoomOwner ||
          Boolean(channel.members?.some((m) => m.userId === userId));
      } else {
        isMember =
          isRoomOwner ||
          Boolean(
            room.members?.some(
              (m) =>
                m.userId === userId &&
                m.status !== "left" &&
                m.status !== "removed",
            ),
          );
      }

      if (!isMember) {
        throw new ForbiddenException(
          "Bạn không phải là thành viên của kênh này nên không thể tham gia sự kiện.",
        );
      }
    }

    const wasAlreadyAccepted = Boolean(event.acceptedUserIds?.includes(userId));

    // Gộp $pull và $addToSet vào 1 lệnh findByIdAndUpdate nguyên tử duy nhất (các field tách biệt nhau)
    // để tránh 1 user nằm đồng thời trong 2 mảng hoặc tạm thời biến mất giữa 2 lệnh ghi.
    let updateOp: Record<string, Record<string, string>>;
    if (status === "ACCEPTED") {
      const addToSetFields: Record<string, string> = {
        acceptedUserIds: userId,
      };
      // Khi mới chấp nhận lần đầu thì tự động bật thông báo; nếu đã chấp nhận trước đó thì giữ nguyên cấu hình chuông
      if (!wasAlreadyAccepted) {
        addToSetFields.notificationsEnabledUserIds = userId;
      }
      updateOp = {
        $pull: {
          pendingUserIds: userId,
          declinedUserIds: userId,
        },
        $addToSet: addToSetFields,
      };
    } else if (status === "DECLINED") {
      updateOp = {
        $pull: {
          pendingUserIds: userId,
          acceptedUserIds: userId,
          notificationsEnabledUserIds: userId,
        },
        $addToSet: {
          declinedUserIds: userId,
        },
      };
    } else {
      updateOp = {
        $pull: {
          acceptedUserIds: userId,
          declinedUserIds: userId,
          notificationsEnabledUserIds: userId,
        },
        $addToSet: {
          pendingUserIds: userId,
        },
      };
    }

    const updatedEvent = await this.calendarEventModel.findByIdAndUpdate(
      eventId,
      updateOp,
      { new: true },
    );

    if (!updatedEvent) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Đợi NotificationService cập nhật trạng thái thông báo xong trước khi trả response để tránh race condition khi FE refetch
    await this.eventEmitter.emitAsync("notification.calendar_rsvp", {
      userId,
      eventId,
      status,
    });

    // Đồng bộ metadata acceptedUserIds lên Pinecone theo cơ chế tuần tự hóa & đọc lại bản mới nhất theo từng eventId
    this.scheduleAcceptedUsersVectorSync(eventId);

    // Đồng bộ lịch sang tất cả thiết bị khác của chính người phản hồi RSVP
    if (status === "ACCEPTED") {
      const hostUser = await this.userModel
        .findOne({ supabaseId: updatedEvent.hostId })
        .select("email displayName avatarUrl")
        .lean()
        .exec();

      const updatedEventWithHost = {
        ...updatedEvent.toObject(),
        _id: updatedEvent._id.toString(),
        hostEmail: hostUser?.email || "",
        hostDisplayName:
          hostUser?.displayName ||
          hostUser?.email?.split("@")[0] ||
          "Người tổ chức",
        hostAvatarUrl: hostUser?.avatarUrl || "",
      };

      this.appGateway.server
        .to(`user_${userId}`)
        .emit("calendar_event_created", updatedEventWithHost);
    } else if (status === "DECLINED") {
      this.appGateway.server
        .to(`user_${userId}`)
        .emit("calendar_event_deleted", {
          eventId,
          deleteType: "all",
        });
    }

    // Emit Realtime cho host, chính userId (các thiết bị khác) và các thành viên đã chấp nhận
    const rsvpTargetUsers = Array.from(
      new Set([
        updatedEvent.hostId,
        userId,
        ...(updatedEvent.acceptedUserIds || []),
      ]),
    ).filter(Boolean);

    this.appGateway.emitToUsersAsync(rsvpTargetUsers, "rsvp_updated", {
      eventId,
      userId,
      status,
    });

    // Nếu sự kiện gắn với room, emit cho room để News Feed cập nhật ngay
    if (updatedEvent.roomId) {
      this.appGateway.server
        .to(`room_${updatedEvent.roomId}`)
        .emit("rsvp_updated", { eventId, userId, status });
    }

    return { success: true, status };
  }

  /**
   * Lấy chi tiết RSVP của sự kiện bao gồm người tổ chức (hostId) và các thành viên được mời
   */
  async getRSVPList(eventId: string): Promise<CalendarRSVPMember[]> {
    const event = await this.calendarEventModel.findById(eventId).lean().exec();
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    const hostId = event.hostId;
    const acceptedIds = (event.acceptedUserIds || []).filter(
      (id) => id && id !== hostId,
    );
    const pendingIds = (event.pendingUserIds || []).filter(
      (id) => id && id !== hostId,
    );
    const declinedIds = (event.declinedUserIds || []).filter(
      (id) => id && id !== hostId,
    );

    // Luôn đưa hostId lên đầu danh sách, tiếp theo là accepted, pending, declined
    const allUserIds = Array.from(
      new Set([
        ...(hostId ? [hostId] : []),
        ...acceptedIds,
        ...pendingIds,
        ...declinedIds,
      ]),
    );

    if (allUserIds.length === 0) {
      return [];
    }

    const isValidObjectId = (id: string) => /^[0-9a-fA-F]{24}$/.test(id);
    const validObjectIds = allUserIds.filter(isValidObjectId);

    const users = await this.userModel
      .find({
        $or: [
          { supabaseId: { $in: allUserIds } },
          ...(validObjectIds.length > 0 ? [{ _id: { $in: validObjectIds } }] : []),
        ],
      })
      .select("_id supabaseId email displayName avatarUrl")
      .lean()
      .exec();

    const userMap = new Map<string, any>();
    users.forEach((u) => {
      if (u.supabaseId) userMap.set(u.supabaseId, u);
      if (u._id) userMap.set(u._id.toString(), u);
    });

    return allUserIds.map((uid) => {
      const u = userMap.get(uid);
      const isHost = uid === hostId;

      let status: CalendarRSVPStatus = "PENDING";
      if (isHost || acceptedIds.includes(uid)) {
        status = "ACCEPTED";
      } else if (declinedIds.includes(uid)) {
        status = "DECLINED";
      }

      return {
        userId: uid,
        email: u?.email || "",
        displayName:
          u?.displayName ||
          u?.email?.split("@")[0] ||
          (isHost ? "Người tổ chức" : "Người dùng"),
        avatarUrl: u?.avatarUrl || "",
        status,
        isHost,
      };
    });
  }


  /**
   * Tìm kiếm sự kiện của người dùng theo từ khóa (gần đúng, không phân biệt hoa thường)
   */
  async searchEvents(userId: string, queryText: string) {
    if (!queryText || queryText.trim() === "") {
      return [];
    }

    const trimmedQuery = queryText.trim();

    const query: Record<string, unknown> = {
      $and: [
        { $or: [{ hostId: userId }, { acceptedUserIds: userId }] },
        { title: { $regex: trimmedQuery, $options: "i" } },
      ],
    };

    const events = await this.calendarEventModel
      .find(query)
      .select("_id title startDate endDate roomType hostId")
      .sort({ startDate: -1 })
      .limit(10)
      .exec();

    const results = [];
    for (const event of events) {
      const hostUser = await this.userModel
        .findOne({ supabaseId: event.hostId })
        .select("email")
        .exec();
      results.push({
        ...event.toObject(),
        hostEmail: hostUser ? hostUser.email : "",
      });
    }
    return results;
  }

  /**
   * Mời thêm người dùng vào sự kiện đã có
   */
  async inviteUsers(
    userId: string,
    eventId: string,
    data: { invitees?: any[]; userIds?: string[] },
  ) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Host hoặc người tham gia đã được chấp nhận đều có thể mời (hoặc ưu tiên host)
    if (event.hostId !== userId && !event.acceptedUserIds?.includes(userId)) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_FORBIDDEN);
    }

    // Sự kiện trong kênh: không cho phép mời người ngoài kênh
    if (event.roomType === "channel_meeting" && event.roomId && event.channelId) {
      throw new BadRequestException(
        "Sự kiện cuộc họp kênh chỉ dành cho các thành viên trong kênh, không thể mời thêm người ngoài.",
      );
    }

    const candidateIds = new Set<string>();

    if (data.userIds && Array.isArray(data.userIds)) {
      data.userIds.forEach((id) => {
        if (id && typeof id === "string") candidateIds.add(id);
      });
    }

    if (data.invitees && Array.isArray(data.invitees)) {
      for (const inv of data.invitees) {
        let uId = inv.userId;
        if (!uId && inv.email) {
          const userObj = await this.userModel.findOne({ email: inv.email }).exec();
          if (userObj) uId = userObj.supabaseId;
        }
        if (uId) candidateIds.add(uId);
      }
    }

    // Loại bỏ các ID đã có trong sự kiện mà không thể mời lại:
    // hostId, acceptedUserIds, pendingUserIds
    // (Nếu ai đó trong declinedUserIds mà host mời lại, sẽ cho phép mời và chuyển sang pending)
    const existingIds = new Set<string>([
      event.hostId,
      ...(event.acceptedUserIds || []),
      ...(event.pendingUserIds || []),
    ]);

    const newInviteeIds = Array.from(candidateIds).filter(
      (id) => !existingIds.has(id),
    );

    if (newInviteeIds.length === 0) {
      return { success: true, count: 0, event };
    }

    const updatedEvent = await this.calendarEventModel.findByIdAndUpdate(
      eventId,
      {
        $addToSet: {
          pendingUserIds: { $each: newInviteeIds },
        },
        $pull: {
          declinedUserIds: { $in: newInviteeIds },
          notificationsEnabledUserIds: { $in: newInviteeIds },
        },
      },
      { new: true },
    );

    // Gửi notification lời mời
    const hostUser = await this.userModel
      .findOne({ supabaseId: userId })
      .select("displayName email avatarUrl")
      .exec();
    const hostDisplayName =
      hostUser?.displayName ||
      hostUser?.email?.split("@")[0] ||
      "Người tổ chức";

    this.eventEmitter.emit("notification.calendar_invite", {
      userIds: newInviteeIds,
      referenceId: event._id.toString(),
      metadata: {
        eventId: event._id.toString(),
        title: event.title,
        startDate: event.startDate.toISOString(),
        inviterName: hostDisplayName,
      },
    });

    // Đính kèm thông tin host để không làm mất hostDisplayName/hostEmail trong cache FE
    const eventHostUser =
      event.hostId === userId
        ? hostUser
        : await this.userModel
            .findOne({ supabaseId: event.hostId })
            .select("displayName email avatarUrl")
            .lean()
            .exec();
    const updatedEventWithHost = {
      ...updatedEvent.toObject(),
      _id: updatedEvent._id.toString(),
      hostEmail: eventHostUser?.email || "",
      hostDisplayName:
        eventHostUser?.displayName ||
        eventHostUser?.email?.split("@")[0] ||
        "Người tổ chức",
      hostAvatarUrl: eventHostUser?.avatarUrl || "",
    };

    // Chỉ gửi realtime cập nhật lịch cho host và những người đã chấp nhận
    // KHÔNG gửi calendar_event_updated cho newInviteeIds vì họ chưa đồng ý lời mời
    const targetUserIds = Array.from(
      new Set([
        event.hostId,
        ...(updatedEvent.acceptedUserIds || []),
      ]),
    ).filter(Boolean);

    this.appGateway.emitBatchToUsersAsync(targetUserIds, [
      {
        event: "calendar_event_updated",
        payload: {
          eventId,
          updateType: "all",
          event: updatedEventWithHost,
        },
      },
      {
        event: "rsvp_updated",
        payload: {
          eventId,
          userId,
          status: "PENDING",
        },
      },
    ]);

    return {
      success: true,
      count: newInviteeIds.length,
      event: updatedEvent,
    };
  }

  /**
   * Thành viên (không phải Host) hủy tham gia / rời khỏi lịch họp
   */
  async leaveEvent(userId: string, eventId: string) {
    const event = await this.calendarEventModel.findById(eventId);
    if (!event) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Host không thể tự rời khỏi lịch do mình tạo (Host cần xóa/hủy lịch)
    if (event.hostId === userId) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_FORBIDDEN);
    }

    const isValidObjectId = (id: string) => /^[0-9a-fA-F]{24}$/.test(id);
    const user = await this.userModel.findOne({
      $or: [
        { supabaseId: userId },
        ...(isValidObjectId(userId) ? [{ _id: userId }] : []),
      ],
    });

    const userIdsToRemove = new Set<string>([userId]);
    if (user) {
      if (user.supabaseId) userIdsToRemove.add(user.supabaseId);
      if (user._id) userIdsToRemove.add(user._id.toString());
    }

    const removeList = Array.from(userIdsToRemove);

    // Rút user ra khỏi tất cả các mảng: accepted, pending, declined
    // để làm sạch và cho phép host có thể mời lại sau này
    const updatedEvent = await this.calendarEventModel.findByIdAndUpdate(
      eventId,
      {
        $pull: {
          acceptedUserIds: { $in: removeList },
          pendingUserIds: { $in: removeList },
          declinedUserIds: { $in: removeList },
          notificationsEnabledUserIds: { $in: removeList },
        },
      },
      { new: true },
    );

    if (!updatedEvent) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Đồng bộ lại vector metadata khi thành viên rời lịch (tuần tự hóa theo eventId để tránh ghi đè ngược)
    this.scheduleAcceptedUsersVectorSync(eventId);

    // Phát event để xoá thông báo có referenceId là calendar event này
    this.eventEmitter.emit("notification.calendar_leave", {
      userId,
      userIds: removeList,
      eventId: event._id.toString(),
    });

    if (event.roomId) {
      this.appGateway.server
        .to(`room_${event.roomId}`)
        .emit("rsvp_updated", { eventId, userId, status: "DECLINED" });
    }

    const targetUserIds = Array.from(
      new Set([
        event.hostId,
        ...(updatedEvent.acceptedUserIds || []),
      ]),
    ).filter(Boolean);

    // Phát socket bất đồng bộ qua AppGateway cho host, các thành viên còn lại và các thiết bị khác của người rời đi
    this.appGateway.emitToUsersAsync(targetUserIds, "calendar_event_updated", {
      eventId,
      updateType: "all",
      event: updatedEvent,
    });
    this.appGateway.emitToUsersAsync(
      [...targetUserIds, userId],
      "rsvp_updated",
      { eventId, userId, status: "DECLINED" },
    );
    this.appGateway.emitToUsersAsync([userId], "calendar_event_deleted", {
      eventId,
      deleteType: "all",
    });

    return { success: true, message: "Left calendar event successfully" };
  }

  /**
   * Tính toán thời điểm diễn ra đầu tiên của sự kiện để gửi Scheduler
   */
  calculateFirstOccurrence(
    startDate: Date,
    isRecurring: boolean,
    recurrenceRule?: string,
    recurrenceExceptions: string[] = [],
  ): Date {
    const start = new Date(startDate);
    const now = new Date();

    if (!isRecurring || !recurrenceRule) {
      return start;
    }

    // Nếu thời gian bắt đầu vẫn còn ở tương lai, đó chính là lần chạy đầu tiên
    if (start.getTime() >= now.getTime()) {
      return start;
    }

    // Nếu startDate đã qua trong quá khứ, tìm lần tiếp theo kể từ bây giờ bằng RRULE
    try {
      const offsetMs = 7 * 60 * 60 * 1000; // GMT+07
      const localStart = new Date(start.getTime() + offsetMs);
      const localNow = new Date(now.getTime() + offsetMs);
      const rule = rrulestr(recurrenceRule, { dtstart: localStart });

      let nextLocal = rule.after(localNow, true); // bao gồm cả thời điểm hiện tại
      while (nextLocal) {
        const dateStr = nextLocal.toISOString().substring(0, 10);
        if (!recurrenceExceptions.includes(dateStr)) {
          return new Date(nextLocal.getTime() - offsetMs);
        }
        nextLocal = rule.after(nextLocal, false);
      }
    } catch (err) {
      this.logger.error("Lỗi khi tính toán first occurrence qua RRULE:", err);
    }

    return start;
  }

  /**
   * Xử lý task tới hạn được Scheduler Service đẩy về qua queue 'calendar'
   * - Gửi thông báo tới tất cả mọi người tham gia lịch
   * - Nếu là sự kiện lặp, tính toán thời điểm tiếp theo và gọi REST API sang Scheduler
   */
  async handleCalendarTaskFromQueue(data: {
    eventId: string;
    occurrenceDate?: string;
    title?: string;
    meetingCode?: string;
  }) {
    if (!data.eventId) return;

    const event = await this.calendarEventModel.findById(data.eventId).exec();
    if (!event) return;

    let isCanceled = false;
    if (data.occurrenceDate && event.recurrenceExceptions && event.recurrenceExceptions.length > 0) {
      // Cắt chuỗi ISO lấy định dạng YYYY-MM-DD
      const cleanDate = data.occurrenceDate.substring(0, 10);
      if (event.recurrenceExceptions.includes(cleanDate)) {
        isCanceled = true;
      }
    }

    if (!isCanceled) {
      // Chỉ gửi thông báo bắt đầu cho người tổ chức (host) và những người đã chấp nhận tham gia (accepted)
      const eligibleUserIds = new Set<string>(
        [event.hostId, ...(event.acceptedUserIds || [])].filter(Boolean),
      );

      // Lấy danh sách người dùng đã bật thông báo cho lịch này
      // Đối với sự kiện cũ chưa có trường này, mặc định gồm host + accepted
      const enabledList =
        event.notificationsEnabledUserIds ?? Array.from(eligibleUserIds);

      const targetUserIds = Array.from(new Set(enabledList)).filter(
        (uid) => uid && eligibleUserIds.has(uid),
      );

      if (targetUserIds.length > 0) {
        // Gửi thông báo CALENDAR_START tới các người dùng đã bật thông báo
        this.eventEmitter.emit("notification.calendar_start", {
          userIds: targetUserIds,
          referenceId: event._id.toString(),
          metadata: {
            eventId: event._id.toString(),
            title: event.title,
            meetingCode: event.meetingCode,
            startDate: event.startDate,
            roomId: event.roomId,
            channelId: event.channelId,
            roomType: event.roomType,
          },
        });
      }
    }

    // Nếu không phải sự kiện lặp hoặc không có luật RRULE, kết thúc
    if (!event.isRecurring || !event.recurrenceRule) return;

    // Tính toán thời điểm tiếp theo cho sự kiện lặp
    try {
      const offsetMs = 7 * 60 * 60 * 1000; // GMT+07
      const localStart = new Date(event.startDate.getTime() + offsetMs);
      const rule = rrulestr(event.recurrenceRule, { dtstart: localStart });

      const currentOccDate = data.occurrenceDate
        ? new Date(data.occurrenceDate)
        : new Date();
      const currentLocal = new Date(currentOccDate.getTime() + offsetMs);

      // Tìm thời điểm tiếp theo sau lần hiện tại
      let nextOccLocal = rule.after(currentLocal, false);
      let nextOccUtc: Date | null = null;

      while (nextOccLocal) {
        const nextUtc = new Date(nextOccLocal.getTime() - offsetMs);
        const dateStr = nextOccLocal.toISOString().substring(0, 10);

        // Bỏ qua nếu ngày này nằm trong danh sách ngoại lệ
        if (
          event.recurrenceExceptions &&
          event.recurrenceExceptions.includes(dateStr)
        ) {
          this.logger.log(
            `[Calendar Service] Ngày ngoại lệ ${dateStr} bị hủy, tìm ngày tiếp theo...`,
          );
          nextOccLocal = rule.after(nextOccLocal, false);
          continue;
        }

        // Kiểm tra nếu vượt quá ngày kết thúc chuỗi lặp
        if (
          event.recurrenceEndDate &&
          nextUtc.getTime() > event.recurrenceEndDate.getTime()
        ) {
          this.logger.log(
            `[Calendar Service] Lần chạy tiếp theo ${nextUtc.toISOString()} vượt quá recurrenceEndDate. Kết thúc chuỗi lặp.`,
          );
          nextOccUtc = null;
          break;
        }

        nextOccUtc = nextUtc;
        break;
      }

      if (nextOccUtc) {
        this.logger.log(
          `[Calendar Service] Tính được thời điểm kế tiếp cho sự kiện "${event.title}": ${nextOccUtc.toISOString()}. Đang gửi qua Scheduler Service...`,
        );

        const res = await this.schedulerClientService.scheduleJob({
          targetQueue: "calendar",
          triggerAt: nextOccUtc,
          payload: {
            eventId: event._id.toString(),
            occurrenceDate: nextOccUtc.toISOString(),
            title: event.title,
            meetingCode: event.meetingCode,
          },
        });

        if (res) {
          this.logger.log(
            `[Calendar Service] Đã lên lịch thành công lần kế tiếp (Job ID: ${res.jobId}, triggerAt: ${nextOccUtc.toISOString()})`,
          );
        }
      }
    } catch (err) {
      this.logger.error(
        `[Calendar Service] Lỗi khi tính toán thời điểm kế tiếp cho sự kiện ${event._id}:`,
        err,
      );
    }
  }

  /**
   * Đồng bộ metadata acceptedUserIds lên Pinecone theo cơ chế tuần tự hóa + gộp (coalescing) theo từng eventId.
   * Khi nhiều user cùng RSVP/rời lịch đồng thời, luôn đọc lại bản mới nhất từ MongoDB và đảm bảo
   * không bao giờ có request chậm hơn ghi đè ngược metadata cũ lên Pinecone.
   */
  private scheduleAcceptedUsersVectorSync(eventId: string): void {
    if (!eventId) return;
    this.pineconeSyncDirty.add(eventId);
    if (this.pineconeSyncInFlight.has(eventId)) {
      return;
    }

    this.pineconeSyncInFlight.add(eventId);
    void (async () => {
      try {
        while (this.pineconeSyncDirty.has(eventId)) {
          this.pineconeSyncDirty.delete(eventId);

          const latestEvent = await this.calendarEventModel
            .findById(eventId)
            .select("hostId acceptedUserIds")
            .lean()
            .exec();
          if (!latestEvent) {
            break;
          }

          await this.vectorDbService.updateAcceptedUsers(
            eventId,
            latestEvent.hostId,
            latestEvent.acceptedUserIds || [],
          );
        }
      } catch (err: any) {
        this.logger.warn(
          `Failed to sync accepted users vector for event ${eventId}: ${err?.message}`,
        );
      } finally {
        this.pineconeSyncInFlight.delete(eventId);
        if (this.pineconeSyncDirty.has(eventId)) {
          this.scheduleAcceptedUsersVectorSync(eventId);
        }
      }
    })();
  }

  /**
   * Bật hoặc tắt thông báo sự kiện cho một người dùng cụ thể (dùng toán tử nguyên tử tránh lost update)
   */
  async toggleNotification(
    userId: string,
    eventId: string,
    enabled?: boolean,
  ) {
    let targetEnabled: boolean;
    if (enabled !== undefined) {
      targetEnabled = Boolean(enabled);
    } else {
      const existing = await this.calendarEventModel
        .findById(eventId)
        .select("hostId acceptedUserIds notificationsEnabledUserIds")
        .lean()
        .exec();
      if (!existing) {
        throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
      }
      const currentList = existing.notificationsEnabledUserIds ?? [
        existing.hostId,
        ...(existing.acceptedUserIds || []),
      ];
      targetEnabled = !currentList.includes(userId);
    }

    // Dùng $addToSet / $pull nguyên tử thay vì event.save() để không ghi đè mất cập nhật của người dùng khác
    const updatedEvent = await this.calendarEventModel
      .findByIdAndUpdate(
        eventId,
        targetEnabled
          ? { $addToSet: { notificationsEnabledUserIds: userId } }
          : { $pull: { notificationsEnabledUserIds: userId } },
        { new: true },
      )
      .lean()
      .exec();

    if (!updatedEvent) {
      throw new AppException(ErrorCode.CALENDAR_EVENT_NOT_FOUND);
    }

    // Lấy thông tin host để trả về đầy đủ format cho FE
    const hostUser = await this.userModel
      .findOne({ supabaseId: updatedEvent.hostId })
      .select("email displayName avatarUrl")
      .lean()
      .exec();

    const eventWithHost = {
      ...updatedEvent,
      _id: updatedEvent._id.toString(),
      hostEmail: hostUser?.email || "",
      hostDisplayName:
        hostUser?.displayName || hostUser?.email?.split("@")[0] || "",
      hostAvatarUrl: hostUser?.avatarUrl || "",
    };

    // Bắn socket cập nhật cho user
    this.appGateway.server
      .to(`user_${userId}`)
      .emit("calendar_event_updated", {
        eventId: updatedEvent._id.toString(),
        updateType: "all",
        event: eventWithHost,
      });

    return {
      code: 200,
      success: true,
      notificationsEnabled: targetEnabled,
      event: eventWithHost,
    };
  }
}

