import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText, tool, isStepCount } from "ai";
import { z } from "zod";
import { CalendarService } from "../calendar/calendar.service";
import { ChatAgentDto } from "./dto/chat-agent.dto";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  CalendarEvent,
  CalendarEventDocument,
} from "../calendar/schemas/calendar-event.schema";
import { User, UserDocument } from "../users/schemas/user.schema";
import { Room, RoomDocument } from "../rooms/schemas/room.schema";
import { Meeting, MeetingDocument } from "../meetings/schemas/meeting.schema";
import {
  MeetingSession,
  MeetingSessionDocument,
} from "../meetings/schemas/meeting-session.schema";
import { VectorDbService } from "../vector-db/vector-db.service";

/**
 * Chuẩn hóa chuỗi thời gian về định dạng ISO 8601 hợp lệ.
 * Nếu không có múi giờ, tự động áp dụng múi giờ Việt Nam (+07:00).
 */
export function normalizeToIsoString(dateStr: string): string {
  if (!dateStr) return dateStr;
  let s = dateStr.trim();
  const hasTimezone = /([+-]\d{2}:?\d{2}|Z)$/i.test(s);
  if (!hasTimezone) {
    s = s.replace(" ", "T");
    if (!s.includes("T")) {
      s = `${s}T00:00:00`;
    }
    s = `${s}+07:00`;
  }
  const date = new Date(s);
  if (isNaN(date.getTime())) {
    throw new Error(`Định dạng ngày giờ không hợp lệ: "${dateStr}"`);
  }
  return date.toISOString();
}

/**
 * Format Date hoặc ISO string sang định dạng dễ đọc theo múi giờ Việt Nam (UTC+7)
 */
export function formatVnTime(dateInput: Date | string): string {
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return String(dateInput);
  return d.toLocaleString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour12: false,
  });
}

@Injectable()
export class AiAgentService {
  private readonly logger = new Logger(AiAgentService.name);
  private readonly googleModel: any;

  constructor(
    private readonly configService: ConfigService,
    private readonly calendarService: CalendarService,
    private readonly vectorDbService: VectorDbService,
    @InjectModel(CalendarEvent.name)
    private readonly calendarEventModel: Model<CalendarEventDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Room.name)
    private readonly roomModel: Model<RoomDocument>,
    @InjectModel(Meeting.name)
    private readonly meetingModel: Model<MeetingDocument>,
    @InjectModel(MeetingSession.name)
    private readonly sessionModel: Model<MeetingSessionDocument>,
  ) {
    const apiKey =
      this.configService.get<string>("GOOGLE_GENERATIVE_AI_API_KEY") ||
      process.env.GOOGLE_GENERATIVE_AI_API_KEY;

    if (!apiKey) {
      this.logger.warn(
        "GOOGLE_GENERATIVE_AI_API_KEY is not configured! Tobo Agent will not function.",
      );
    }

    const google = createGoogleGenerativeAI({
      apiKey: apiKey || "",
    });
    this.googleModel = google("gemini-2.5-flash");
  }

  /**
   * Xác định danh sách meetingCode hợp lệ theo quyền của userId (tôn trọng private channel & thành viên active).
   * - Có scopeRoomId: chỉ giới hạn trong phòng đó.
   * - Không có scopeRoomId: lấy tất cả phòng user tham gia + phòng họp cá nhân.
   */
  private async resolveAllowedMeetings(
    userId: string,
    scopeRoomId?: string,
  ): Promise<{
    scope: "room" | "global";
    roomName?: string;
    meetingCodes: string[];
    metaByCode: Map<
      string,
      {
        type: "channel" | "personal";
        roomId?: string;
        roomName?: string;
        channelId?: string;
        channelName?: string;
      }
    >;
  }> {
    const metaByCode = new Map<
      string,
      {
        type: "channel" | "personal";
        roomId?: string;
        roomName?: string;
        channelId?: string;
        channelName?: string;
      }
    >();

    const isActiveMember = (room: any) =>
      room.ownerId === userId ||
      (room.members || []).some(
        (m: any) =>
          m.userId === userId && (!m.status || m.status === "active"),
      );

    const getAccessibleChannels = (room: any) => {
      const isOwner = room.ownerId === userId;
      return (room.channels || []).filter(
        (ch: any) =>
          ch.isDeleted !== true &&
          (!ch.isPrivate ||
            isOwner ||
            (ch.members || []).some((m: any) => m.userId === userId)),
      );
    };

    const cleanRoomId = scopeRoomId?.trim();

    if (cleanRoomId) {
      if (!Types.ObjectId.isValid(cleanRoomId)) {
        return { scope: "room", meetingCodes: [], metaByCode };
      }

      const room = await this.roomModel
        .findOne({ _id: new Types.ObjectId(cleanRoomId), isDeleted: { $ne: true } })
        .lean()
        .exec();

      if (!room || !isActiveMember(room)) {
        return { scope: "room", meetingCodes: [], metaByCode };
      }

      const allowedChannels = getAccessibleChannels(room);
      const channelNameMap = new Map<string, string>();
      for (const ch of allowedChannels) {
        if (ch._id) channelNameMap.set(ch._id.toString(), ch.name);
      }
      const allowedChannelIds = Array.from(channelNameMap.keys());
      if (allowedChannelIds.length === 0) {
        return { scope: "room", roomName: room.name, meetingCodes: [], metaByCode };
      }

      const meetings = await this.meetingModel
        .find({
          type: "channel",
          roomId: room._id.toString(),
          channelId: { $in: allowedChannelIds },
        })
        .select("meetingCode roomId channelId type")
        .lean()
        .exec();

      for (const m of meetings) {
        metaByCode.set(m.meetingCode, {
          type: "channel",
          roomId: m.roomId,
          roomName: room.name,
          channelId: m.channelId,
          channelName: m.channelId ? channelNameMap.get(m.channelId) : undefined,
        });
      }

      return {
        scope: "room",
        roomName: room.name,
        meetingCodes: Array.from(metaByCode.keys()),
        metaByCode,
      };
    }

    // Toàn cục: lấy tất cả phòng của user + personal meeting
    const rooms = await this.roomModel
      .find({
        isDeleted: { $ne: true },
        status: { $nin: ["disbanded", "blocked"] },
        $or: [
          { ownerId: userId },
          {
            members: {
              $elemMatch: {
                userId,
                $or: [{ status: "active" }, { status: { $exists: false } }],
              },
            },
          },
        ],
      })
      .select("_id name ownerId members channels")
      .lean()
      .exec();

    const allowedRoomChannelKeys = new Set<string>();
    const roomNameMap = new Map<string, string>();
    const channelNameMap = new Map<string, string>();
    const roomIds: string[] = [];

    for (const room of rooms) {
      const rId = room._id.toString();
      roomIds.push(rId);
      roomNameMap.set(rId, room.name);

      for (const ch of getAccessibleChannels(room)) {
        if (!ch._id) continue;
        const cId = ch._id.toString();
        allowedRoomChannelKeys.add(`${rId}:${cId}`);
        channelNameMap.set(`${rId}:${cId}`, ch.name);
      }
    }

    const meetingQueryOr: any[] = [{ type: "personal", ownerId: userId }];
    if (roomIds.length > 0) {
      meetingQueryOr.push({ type: "channel", roomId: { $in: roomIds } });
    }

    const meetings = await this.meetingModel
      .find({ $or: meetingQueryOr })
      .select("meetingCode type roomId channelId ownerId")
      .lean()
      .exec();

    for (const m of meetings) {
      if (m.type === "personal") {
        metaByCode.set(m.meetingCode, { type: "personal" });
      } else if (m.roomId && m.channelId) {
        const key = `${m.roomId}:${m.channelId}`;
        if (!allowedRoomChannelKeys.has(key)) continue;
        metaByCode.set(m.meetingCode, {
          type: "channel",
          roomId: m.roomId,
          roomName: roomNameMap.get(m.roomId),
          channelId: m.channelId,
          channelName: channelNameMap.get(key),
        });
      }
    }

    return {
      scope: "global",
      meetingCodes: Array.from(metaByCode.keys()),
      metaByCode,
    };
  }

  async chat(
    userId: string,
    dto: ChatAgentDto,
  ): Promise<{ reply: string; toolInvocations: any[]; error?: string }> {
    const now = new Date();
    const nowVnFormatted = formatVnTime(now);
    const dayOfWeek = now.toLocaleDateString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      weekday: "long",
    });

    const scopeNote = dto.context?.roomId
      ? `Người dùng đang ở trong 1 phòng cụ thể -> tool "searchMeetingSessions" sẽ tự động giới hạn trong phòng này.`
      : `Người dùng đang ở ngoài phòng -> tool "searchMeetingSessions" sẽ tìm trên tất cả các phòng người dùng có quyền truy cập.`;

    const systemInstruction = `
Bạn là Tobo Agent - Trợ lý AI thông minh hỗ trợ quản lý lịch họp và tra cứu nội dung các phiên họp trên ToboMeet.
Người dùng đang trò chuyện bằng tiếng Việt. Hãy giao tiếp tự nhiên, súc tích và chính xác.

THÔNG TIN NGỮ CẢNH:
- Mốc thời gian ISO: ${now.toISOString()}
- Giờ Việt Nam (GMT+7): ${nowVnFormatted} (${dayOfWeek})
- Phạm vi tìm phiên họp: ${scopeNote}

QUY TẮC VÀ NGUYÊN TẮC HOẠT ĐỘNG:

1. PHÂN TÍCH LỊCH SỬ TRÒ CHUYỆN (CHAT HISTORY):
   - Luôn đọc kỹ toàn bộ đoạn hội thoại trước đó do ứng dụng truyền xuống.
   - Nếu trong các tin nhắn trước bạn đã đưa ra danh sách các cuộc họp và người dùng phản hồi như: "chọn cái thứ 1", "cuộc họp về UI", "cái đó diễn ra lúc nào", "tham gia cuộc họp đó"... hãy đối chiếu ngay với thông tin đã trao đổi để biết chính xác người dùng đang nói về sự kiện nào.
   - Tuyệt đối không yêu cầu người dùng lặp lại thông tin họ đã cung cấp trong các lượt chat trước.

2. CƠ CHẾ HỎI LÀM RÕ KHI YÊU CẦU MƠ HỒ (CLARIFICATION):
   - Khi người dùng đưa ra câu hỏi hoặc yêu cầu quá mơ hồ, ngắn cụn hoặc thiếu thông tin cần thiết:
     * Ví dụ: "lịch của tôi", "tìm cuộc họp", "xem lại cuộc họp đó", "tôi có lịch gì không" (mà không có ngày giờ cụ thể hay chủ đề trong bối cảnh)...
     * Trước tiên hãy kiểm tra xem lịch sử trò chuyện có cung cấp manh mối nào không.
     * Nếu không có bất kỳ ngữ cảnh nào rõ ràng: KHÔNG ĐƯỢC đoán mò hoặc thực hiện hành động sai lệch. Hãy chủ động đặt câu hỏi làm rõ một cách lịch sự, thân thiện và đưa ra 2-3 gợi ý cụ thể để người dùng chọn (ví dụ: "Bạn muốn kiểm tra lịch rảnh/bận trong hôm nay, hay muốn tìm một cuộc họp theo chủ đề cụ thể?").

3. TÌM KIẾM THEO NGỮ NGHĨA (SEMANTIC SEARCH) VÀ HẬU KIỂM TRA BẰNG LLM:
   - Khi người dùng muốn tìm kiếm cuộc họp theo chủ đề, tiêu đề, hoặc nội dung mô tả (description), BẮT BUỘC gọi tool "semanticSearchCalendar".
   - BƯỚC HẬU KIỂM TRA BẰNG LLM (BẮT BUỘC):
     Sau khi tool "semanticSearchCalendar" trả về kết quả (bao gồm top 5 vector tương đồng và toàn bộ metadata chi tiết từ DB: tiêu đề, mô tả đầy đủ, thời gian, người tổ chức, trạng thái quá khứ/tương lai):
     a) ĐÁNH GIÁ SỰ PHÙ HỢP: Đọc kỹ phần description và title của từng sự kiện để phân tích xem có thực sự đáp ứng đúng nhu cầu của người dùng hay không. Đừng chỉ nhìn vào điểm số similarityScore, hãy dùng tư duy phân tích của bạn để loại bỏ những cuộc họp không liên quan đến ý định người dùng.
     b) ĐÁNH GIÁ THỜI GIAN: Phân biệt rõ sự kiện đã qua (isPast: true) hay sự kiện sắp tới. Nếu người dùng hỏi về cuộc họp sắp diễn ra, đừng trả lời về cuộc họp đã kết thúc mà không lưu ý cho người dùng.
     c) QUYẾT ĐỊNH BƯỚC TIẾP THEO:
        - Nếu có 1 sự kiện khớp chính xác: Trình bày thông tin rõ ràng (tiêu đề, thời gian bắt đầu - kết thúc theo giờ VN, mô tả, người tổ chức, mã phòng) và gợi ý các hành động tiếp theo.
        - Nếu có nhiều sự kiện tương đồng nhau: Liệt kê ngắn gọn các lựa chọn và hỏi làm rõ để người dùng xác nhận lựa chọn nào là đúng ý họ nhất.
        - Nếu tất cả sự kiện trả về đều không khớp với ý định: Lịch sự thông báo không tìm thấy cuộc họp phù hợp và gợi ý người dùng cung cấp thêm từ khóa hoặc khoảng thời gian.

4. KIỂM TRA LỊCH RẢNH / BẬN THEO THỜI GIAN:
   - Khi người dùng hỏi xem lịch có rảnh/bận không, hôm nay/ngày mai/tuần này có cuộc họp gì không theo khung thời gian, BẮT BUỘC gọi tool "checkCalendarAvailability".

5. TÌM KIẾM NỘI DUNG PHIÊN HỌP ĐÃ DIỄN RA (SEMANTIC SEARCH):
   - Khi người dùng hỏi về nội dung đã thảo luận, quyết định, phân công, hoặc tìm lại một phiên họp đã diễn ra theo chủ đề/lời thoại, BẮT BUỘC gọi tool "searchMeetingSessions" (không nhầm với "semanticSearchCalendar" vốn dùng để tìm lịch hẹn).
   - Khi trả lời, trích dẫn rõ phòng/kênh, thời gian phiên họp và mốc thời gian lời thoại liên quan. Nếu không khớp ý định, thông báo ngắn gọn.

6. TẠO LỊCH KHI ĐƯỢC YÊU CẦU:
   - Khi người dùng yêu cầu tạo lịch mới hoặc lên lịch họp, hãy chuyển đổi thời gian sang ISO 8601 múi giờ +07:00 và gọi tool "createCalendarEvent".
   - Mặc định thời lượng là 60 phút nếu không nêu rõ. Căn cứ vào thời gian hiện tại (${nowVnFormatted}) để tính các mốc tương đối như "sáng mai", "chiều nay", "thứ Hai tới".

6. XỬ LÝ LỖI KHÉO LÉO:
   - Khi tool trả về thông báo lỗi, hãy giải thích lịch sự, dễ hiểu cho người dùng và gợi ý cách khắc phục.

7. ĐỊNH DẠNG TRẢ LỜI:
   - Sử dụng Markdown rõ ràng, dễ nhìn, in đậm tiêu đề và mốc thời gian, dùng danh sách có gạch đầu dòng nếu có nhiều sự kiện.
`;

    // Chuẩn bị lịch sử tin nhắn
    const messages: Array<{
      role: "user" | "assistant";
      content: string;
    }> = [];

    if (dto.history && dto.history.length > 0) {
      for (const item of dto.history) {
        if (item.role === "user" || item.role === "assistant") {
          messages.push({
            role: item.role,
            content: item.content,
          });
        }
      }
    }

    messages.push({
      role: "user",
      content: dto.message,
    });

    const tools: Record<string, any> = {
      checkCalendarAvailability: (tool as any)({
        description:
          "Kiểm tra danh sách lịch họp hoặc xem lịch có đang bận/trống không trong một khoảng thời gian cụ thể (ví dụ hôm nay, ngày mai, một khung giờ cụ thể).",
        inputSchema: z.object({
          startDate: z
            .string()
            .describe(
              "Thời điểm bắt đầu (ISO 8601, ví dụ: 2026-10-14T08:00:00+07:00)",
            ),
          endDate: z
            .string()
            .describe(
              "Thời điểm kết thúc (ISO 8601, ví dụ: 2026-10-14T18:00:00+07:00)",
            ),
        }),
        execute: async (args: { startDate: string; endDate: string }) => {
          try {
            // Chuẩn hóa thời gian nếu thiếu múi giờ
            const startIso = normalizeToIsoString(args.startDate);
            const endIso = normalizeToIsoString(args.endDate);

            const events = await this.calendarService.getEvents(
              userId,
              startIso,
              endIso,
            );

            // CẮT GỌT BỚT KẾT QUẢ DƯ THỪA ĐỂ ĐỠ TỐN TOKEN VÀ AGENT DỄ ĐỌC
            const trimmedEvents = (events || []).map((e: any) => ({
              id: e._id?.toString() || e.id,
              title: e.title || "Cuộc họp không tên",
              startDate: formatVnTime(e.startDate),
              endDate: formatVnTime(e.endDate),
              roomType: e.roomType || "meeting",
              isRecurring: Boolean(e.isRecurring),
              isAllDay: Boolean(e.isAllDay),
              description: e.description ? e.description.slice(0, 100) : undefined,
              host: e.hostDisplayName || e.hostEmail || "Bạn",
            }));

            if (trimmedEvents.length === 0) {
              return {
                isFree: true,
                eventCount: 0,
                events: [],
                message: `Lịch hoàn toàn trống trong khoảng thời gian từ ${formatVnTime(
                  startIso,
                )} đến ${formatVnTime(endIso)}. Không có sự kiện nào.`,
              };
            }

            return {
              isFree: false,
              eventCount: trimmedEvents.length,
              events: trimmedEvents,
              message: `Tìm thấy ${trimmedEvents.length} sự kiện/lịch họp trong khoảng thời gian này.`,
            };
          } catch (error: any) {
            return {
              success: false,
              error:
                error?.message ||
                "Đã xảy ra lỗi khi kiểm tra lịch biểu. Vui lòng thử lại sau.",
            };
          }
        },
      }),

      createCalendarEvent: (tool as any)({
        description:
          "Tạo một lịch họp hoặc sự kiện mới cho người dùng. Bắt buộc có tiêu đề, thời gian bắt đầu và kết thúc.",
        inputSchema: z.object({
          title: z.string().describe("Tiêu đề cuộc họp"),
          startDate: z
            .string()
            .describe(
              "Thời điểm bắt đầu (ISO 8601, ví dụ: 2026-10-14T09:00:00+07:00)",
            ),
          endDate: z
            .string()
            .describe(
              "Thời điểm kết thúc (ISO 8601, ví dụ: 2026-10-14T10:00:00+07:00)",
            ),
          description: z
            .string()
            .optional()
            .describe("Mô tả chi tiết cuộc họp"),
          roomType: z
            .enum(["meeting", "classroom"])
            .optional()
            .describe("Loại cuộc họp (meeting hoặc classroom, mặc định là meeting)"),
          inviteeEmails: z
            .array(z.string())
            .optional()
            .describe("Danh sách địa chỉ email người tham gia nếu có"),
        }),
        execute: async (args: {
          title: string;
          startDate: string;
          endDate: string;
          description?: string;
          roomType?: "meeting" | "classroom";
          inviteeEmails?: string[];
        }) => {
          try {
            // Format lại thời gian nếu sai múi giờ
            const startIso = normalizeToIsoString(args.startDate);
            const endIso = normalizeToIsoString(args.endDate);

            const startDateObj = new Date(startIso);
            const endDateObj = new Date(endIso);

            if (endDateObj <= startDateObj) {
              return {
                success: false,
                error:
                  "Thời gian kết thúc phải sau thời gian bắt đầu cuộc họp.",
              };
            }

            if (startDateObj.getTime() < Date.now() - 60000) {
              return {
                success: false,
                error:
                  "Thời gian bắt đầu cuộc họp phải ở tương lai, không thể tạo lịch trong quá khứ.",
              };
            }

            const invitees =
              args.inviteeEmails && args.inviteeEmails.length > 0
                ? args.inviteeEmails.map((email) => ({ email: email.trim() }))
                : undefined;

            const created = await this.calendarService.createEvent(userId, {
              title: args.title.trim(),
              startDate: startIso,
              endDate: endIso,
              description: args.description?.trim(),
              roomType: args.roomType || "meeting",
              invitees,
            });

            const eventObj = (created as any)?.event || created;

            return {
              success: true,
              eventId: eventObj?._id?.toString(),
              title: eventObj?.title || args.title,
              startDate: formatVnTime(startIso),
              endDate: formatVnTime(endIso),
              meetingCode: eventObj?.meetingCode,
              roomType: eventObj?.roomType || "meeting",
              message: `Đã tạo thành công lịch họp "${args.title}" từ ${formatVnTime(
                startIso,
              )} đến ${formatVnTime(endIso)}.`,
            };
          } catch (error: any) {
            return {
              success: false,
              error:
                error?.message ||
                "Không thể tạo lịch họp do có lỗi xảy ra. Hãy kiểm tra lại thời gian hoặc quyền hạn.",
            };
          }
        },
      }),

      semanticSearchCalendar: (tool as any)({
        description:
          "Tìm kiếm các cuộc họp hoặc sự kiện theo ngữ nghĩa (semantic search) dựa trên Tiêu đề và Nội dung mô tả (Description) lịch họp. " +
          "Sử dụng công cụ này khi người dùng tìm kiếm cuộc họp theo chủ đề, từ khóa, nội dung thảo luận, hoặc khi người dùng hỏi về một cuộc họp cụ thể mà không xác định rõ ngày giờ.",
        inputSchema: z.object({
          query: z
            .string()
            .describe(
              "Nội dung cần tìm kiếm (chủ đề, tiêu đề, từ khóa ngữ nghĩa hoặc tóm tắt nội dung cuộc họp)",
            ),
        }),
        execute: async (args: { query: string }) => {
          try {
            // Tìm kiếm top 5 vector tương đồng qua VectorDbService (Pinecone)
            const matches = await this.vectorDbService.semanticSearch(
              userId,
              args.query,
              5,
            );

            if (!matches || matches.length === 0) {
              return {
                success: true,
                matchCount: 0,
                events: [],
                message: `Không tìm thấy cuộc họp nào phù hợp với yêu cầu "${args.query}" trong các lịch bạn đã tham gia hoặc tạo.`,
              };
            }

            const eventIds = matches.map((m) => m.eventId);

            // Query MongoDB để lấy toàn bộ metadata chi tiết đầy đủ của các lịch
            const dbEvents = await this.calendarEventModel
              .find({ _id: { $in: eventIds } })
              .exec();

            const eventMap = new Map<string, any>();
            for (const ev of dbEvents) {
              eventMap.set(ev._id.toString(), ev);
            }

            // Ghép metadata chi tiết và thông tin host/người tham gia
            const detailedEvents = await Promise.all(
              matches.map(async (match) => {
                const ev = eventMap.get(match.eventId);
                if (!ev) return null;

                const hostUser = await this.userModel
                  .findOne({ supabaseId: ev.hostId })
                  .select("displayName email avatarUrl")
                  .exec();

                const hostName =
                  hostUser?.displayName ||
                  hostUser?.email?.split("@")[0] ||
                  "Người tổ chức";

                const isPast = new Date(ev.endDate).getTime() < Date.now();

                const cleanDesc = (ev.description || "")
                  .replace(/<[^>]*>/g, "")
                  .replace(/&nbsp;/g, " ")
                  .trim();

                return {
                  eventId: ev._id.toString(),
                  title: ev.title,
                  description: cleanDesc || "(Không có mô tả)",
                  startDate: formatVnTime(ev.startDate),
                  endDate: formatVnTime(ev.endDate),
                  startDateIso: ev.startDate.toISOString(),
                  endDateIso: ev.endDate.toISOString(),
                  isPast,
                  roomType: ev.roomType || "meeting",
                  meetingCode: ev.meetingCode,
                  isHost: ev.hostId === userId,
                  hostName,
                  hostEmail: hostUser?.email || "",
                  acceptedUserCount: (ev.acceptedUserIds || []).length + 1,
                  similarityScore: Math.round(match.score * 100) / 100,
                };
              }),
            );

            const filteredEvents = detailedEvents.filter(Boolean);

            return {
              success: true,
              query: args.query,
              matchCount: filteredEvents.length,
              events: filteredEvents,
              instructionForLLM:
                "HẬU KIỂM TRA (POST-CHECK): Đọc kỹ mô tả (description), tiêu đề (title), thời gian và đối chiếu với lịch sử hội thoại của người dùng để quyết định sự kiện nào thực sự phù hợp. Hãy giải thích ngắn gọn lý do chọn hoặc hỏi làm rõ nếu có nhiều cuộc họp có khả năng trùng khớp.",
            };
          } catch (error: any) {
            return {
              success: false,
              error: error?.message || "Lỗi khi tìm kiếm lịch theo ngữ nghĩa.",
            };
          }
        },
      }),

      searchCalendar: (tool as any)({
        description:
          "Tìm kiếm lịch hẹn theo ngữ nghĩa dựa trên tiêu đề và mô tả.",
        inputSchema: z.object({
          keyword: z.string().describe("Từ khóa hoặc chủ đề lịch cần tìm"),
        }),
        execute: async (args: { keyword: string }) => {
          return tools.semanticSearchCalendar.execute({ query: args.keyword });
        },
      }),

      searchMeetingSessions: (tool as any)({
        description:
          "Tìm kiếm nội dung các phiên họp đã diễn ra (biên bản thoại & tóm tắt) theo ngữ nghĩa. Tự động giới hạn trong phòng hiện tại hoặc các phòng người dùng tham gia.",
        inputSchema: z.object({
          query: z
            .string()
            .describe("Chủ đề, câu hỏi hoặc nội dung cần tìm trong phiên họp"),
        }),
        execute: async (args: { query: string }) => {
          try {
            const cleanQuery = (args.query || "").trim();
            const resolved = await this.resolveAllowedMeetings(
              userId,
              dto.context?.roomId,
            );

            if (resolved.meetingCodes.length === 0) {
              return {
                success: true,
                scope: resolved.scope,
                roomName: resolved.roomName,
                matchCount: 0,
                sessions: [],
                message:
                  resolved.scope === "room"
                    ? "Không tìm thấy phiên họp nào trong phòng hiện tại mà bạn có quyền truy cập."
                    : "Bạn chưa có phiên họp nào có thể tra cứu.",
              };
            }

            const MIN_SCORE = 0.45;
            const grouped = new Map<
              string,
              {
                score: number;
                meetingCode: string;
                snippets: Array<{
                  startTime?: string;
                  endTime?: string;
                  speakers?: string[];
                  text: string;
                }>;
              }
            >();

            // 1. Semantic search trên Pinecone trong phạm vi allowed meetingCodes
            const queryVector =
              await this.vectorDbService.generateEmbedding(cleanQuery);
            const chunks =
              await this.vectorDbService.searchTranscriptDocumentsByFilter({
                meetingCodes: resolved.meetingCodes,
                queryVector,
                topK: 20,
              });

            for (const chunk of chunks) {
              if (!chunk.sessionId || chunk.score < MIN_SCORE) continue;
              const existing = grouped.get(chunk.sessionId);
              const snippet = {
                startTime: chunk.startTime,
                endTime: chunk.endTime,
                speakers: chunk.speakers,
                text: chunk.text.slice(0, 350),
              };
              if (!existing) {
                grouped.set(chunk.sessionId, {
                  score: chunk.score,
                  meetingCode: chunk.meetingCode,
                  snippets: [snippet],
                });
              } else {
                if (chunk.score > existing.score) existing.score = chunk.score;
                if (existing.snippets.length < 2) {
                  existing.snippets.push(snippet);
                }
              }
            }

            // 2. Fallback nhẹ theo tiêu đề/tóm tắt trong MongoDB (trong phạm vi allowed meetingCodes)
            const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const regex = new RegExp(escaped, "i");
            const summaryHits = await this.sessionModel
              .find({
                meetingCode: { $in: resolved.meetingCodes },
                $or: [
                  { "summary.title": regex },
                  { "summary.overview": regex },
                ],
              })
              .select("_id meetingCode summary")
              .limit(5)
              .lean()
              .exec();

            for (const hit of summaryHits) {
              const sid = hit._id.toString();
              if (!grouped.has(sid)) {
                grouped.set(sid, {
                  score: 0.6,
                  meetingCode: hit.meetingCode,
                  snippets: hit.summary?.overview
                    ? [{ text: hit.summary.overview.slice(0, 300) }]
                    : [],
                });
              }
            }

            if (grouped.size === 0) {
              return {
                success: true,
                scope: resolved.scope,
                roomName: resolved.roomName,
                matchCount: 0,
                sessions: [],
                message: `Không tìm thấy phiên họp nào liên quan đến "${cleanQuery}".`,
              };
            }

            const topEntries = Array.from(grouped.entries())
              .sort((a, b) => b[1].score - a[1].score)
              .slice(0, 5);

            const validIds = topEntries
              .map(([id]) => id)
              .filter((id) => Types.ObjectId.isValid(id))
              .map((id) => new Types.ObjectId(id));

            const dbSessions = await this.sessionModel
              .find({
                _id: { $in: validIds },
                meetingCode: { $in: resolved.meetingCodes },
              })
              .lean()
              .exec();

            const sessionMap = new Map<string, any>();
            for (const s of dbSessions) {
              sessionMap.set(s._id.toString(), s);
            }

            const results = topEntries
              .map(([sid, data]) => {
                const s = sessionMap.get(sid);
                if (!s) return null;
                const meta = resolved.metaByCode.get(s.meetingCode);
                return {
                  sessionId: sid,
                  meetingCode: s.meetingCode,
                  title: s.summary?.title || "Phiên họp",
                  overview: s.summary?.overview || "",
                  startedAt: formatVnTime(s.startedAt || s.createdAt),
                  scopeType: meta?.type || "channel",
                  roomId: meta?.roomId,
                  roomName: meta?.roomName,
                  channelId: meta?.channelId,
                  channelName: meta?.channelName,
                  similarityScore: Math.round(data.score * 100) / 100,
                  snippets: data.snippets,
                };
              })
              .filter(Boolean);

            return {
              success: true,
              scope: resolved.scope,
              roomName: resolved.roomName,
              query: cleanQuery,
              matchCount: results.length,
              sessions: results,
            };
          } catch (error: any) {
            return {
              success: false,
              error:
                error?.message || "Lỗi khi tìm kiếm nội dung các phiên họp.",
            };
          }
        },
      }),
    };

    try {
      const result: any = await (generateText as any)({
        model: this.googleModel,
        instructions: systemInstruction,
        messages,
        tools,
        stopWhen: isStepCount(5),
      });

      // Trích xuất các tool calls đã được thực thi để gửi kèm cho giao diện
      const toolInvocations: any[] = [];
      if (result.steps && result.steps.length > 0) {
        for (const step of result.steps) {
          if (step.toolCalls && step.toolCalls.length > 0) {
            for (let i = 0; i < step.toolCalls.length; i++) {
              const tc = step.toolCalls[i];
              const tr = step.toolResults ? step.toolResults[i] : null;
              toolInvocations.push({
                toolName: tc.toolName,
                args: tc.input,
                result: tr ? tr.output : null,
              });
            }
          }
        }
      }

      return {
        reply:
          result.text ||
          "Tôi đã hoàn tất yêu cầu của bạn nhưng không có phản hồi văn bản.",
        toolInvocations,
      };
    } catch (error: any) {
      this.logger.error(`[Agent] ${error?.message}`, error?.stack);
      return {
        reply:
          "Xin lỗi, hiện tại hệ thống AI đang gặp sự cố kết nối tới Google AI Studio. Vui lòng thử lại sau giây lát.",
        toolInvocations: [],
        error: error?.message,
      };
    }
  }
}
