import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectQueue } from "@nestjs/bullmq";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Queue } from "bullmq";
import * as nodemailer from "nodemailer";
import {
  LockHistoryMailMeta,
  MAIL_PENALTY_SENT_EVENT,
  MAIL_QUEUE,
  PenaltyEmailDetails,
  RoomDisbandedEmailParams,
  RoomReportResultEmailParams,
  SEND_MAIL_JOB,
  SendMailJobData,
} from "./mail.types";

@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: nodemailer.Transporter | null;
  private readonly smtpUser: string;
  private readonly defaultFrom: string;
  private readonly configured: boolean;

  constructor(
    private readonly configService: ConfigService,
    @InjectQueue(MAIL_QUEUE) private readonly mailQueue: Queue,
    private readonly eventEmitter: EventEmitter2,
  ) {
    const host = this.configService.get<string>("SMTP_HOST") || "";
    const port = parseInt(
      String(this.configService.get<string | number>("SMTP_PORT") || "587"),
      10,
    );
    const secureEnv = this.configService.get<string>("SMTP_SECURE");
    const secure =
      secureEnv !== undefined ? secureEnv === "true" : Number(port) === 465;
    const user = this.configService.get<string>("SMTP_USER") || "";
    const pass = this.configService.get<string>("SMTP_PASS") || "";

    this.smtpUser = user;
    this.defaultFrom =
      this.configService.get<string>("SMTP_FROM") ||
      (user
        ? `"ToboMeet Support" <${user}>`
        : '"ToboMeet Support" <noreply@tobomeet.com>');

    this.configured = Boolean(host && user && pass);

    if (this.configured) {
      this.transporter = nodemailer.createTransport({
        pool: true,
        maxConnections: 5,
        maxMessages: 100,
        host,
        port,
        secure,
        auth: { user, pass },
      });
      this.logger.log(
        `SMTP transporter initialized (host=${host}, port=${port}, secure=${secure})`,
      );
    } else {
      this.transporter = null;
      this.logger.warn(
        `SMTP chưa được cấu hình đầy đủ (host=${host || "missing"}, user=${user || "missing"}, pass=${pass ? "***" : "missing"}). Các email sẽ bị bỏ qua.`,
      );
    }
  }

  onModuleDestroy(): void {
    if (this.transporter) {
      this.transporter.close();
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  /**
   * Đẩy email vào BullMQ queue để xử lý bất đồng bộ (không chặn HTTP response).
   * - Tự động retry tối đa 3 lần với exponential backoff nếu SMTP lỗi tạm thời.
   * - Nếu Redis queue gặp sự cố khi enqueue, tự động fallback sang gửi trực tiếp bất đồng bộ (setImmediate).
   * @returns true nếu SMTP đã cấu hình và email đã được lên lịch gửi, false nếu thiếu cấu hình SMTP hoặc thiếu người nhận.
   */
  sendMailAsync(options: SendMailJobData): boolean {
    if (!options.to) {
      return false;
    }

    if (!this.configured) {
      this.logger.warn(
        `Bỏ qua gửi email "${options.subject}" đến ${options.to} vì thiếu cấu hình SMTP.`,
      );
      return false;
    }

    this.mailQueue
      .add(SEND_MAIL_JOB, options, {
        attempts: 3,
        backoff: { type: "exponential", delay: 3000 },
        removeOnComplete: 100,
        removeOnFail: 200,
      })
      .catch((queueErr) => {
        this.logger.warn(
          `Không thể đẩy email vào BullMQ (${queueErr?.message || queueErr}), chuyển sang gửi bất đồng bộ trực tiếp tới ${options.to}.`,
        );
        setImmediate(() => {
          this.sendMailNow(options)
            .then(() => {
              if (options.lockHistoryMeta) {
                this.eventEmitter.emit(
                  MAIL_PENALTY_SENT_EVENT,
                  options.lockHistoryMeta,
                );
              }
            })
            .catch((err) => {
              this.logger.error(
                `Fallback gửi email thất bại đến ${options.to}: ${err?.message || err}`,
              );
            });
        });
      });

    return true;
  }

  /**
   * Thực thi gửi email thực sự qua SMTP transporter dùng chung (được gọi bởi MailProcessor).
   */
  async sendMailNow(options: SendMailJobData): Promise<void> {
    if (!this.transporter || !this.configured) {
      throw new Error(
        "Cấu hình SMTP (SMTP_HOST, SMTP_USER, SMTP_PASS) bị thiếu trong file .env của server.",
      );
    }

    await this.transporter.sendMail({
      from: options.from || this.defaultFrom,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
    });

    this.logger.log(`Đã gửi email "${options.subject}" tới ${options.to}`);
  }

  // ==================== CÁC TEMPLATE EMAIL DÙNG CHUNG ====================

  sendLockEmailAsync(email: string): boolean {
    return this.sendMailAsync({
      to: email,
      subject: "Thông báo tài khoản bị khóa",
      text: `Chào bạn,

Tài khoản của bạn trên hệ thống ToboMeet đã bị khóa bởi Quản trị viên.
Bạn sẽ không thể đăng nhập vào hệ thống cho đến khi tài khoản được mở khóa.

Nếu bạn cần hỗ trợ hoặc cho rằng đây là một sự nhầm lẫn, vui lòng liên hệ với Quản trị viên của chúng tôi.

Trân trọng,
Đội ngũ hỗ trợ ToboMeet`,
    });
  }

  sendUnlockEmailAsync(email: string): boolean {
    return this.sendMailAsync({
      to: email,
      subject: "Thông báo tài khoản đã được mở khóa",
      text: `Chào bạn,

Tài khoản của bạn trên hệ thống ToboMeet đã được mở khóa bởi Quản trị viên.
Bạn có thể đăng nhập và sử dụng hệ thống bình thường kể từ bây giờ.

Nếu bạn vẫn gặp sự cố khi đăng nhập, vui lòng liên hệ với Quản trị viên của chúng tôi để được hỗ trợ.

Trân trọng,
Đội ngũ hỗ trợ ToboMeet`,
    });
  }

  sendResetPasswordEmailAsync(email: string, newPassword: string): boolean {
    return this.sendMailAsync({
      to: email,
      subject: "Mật khẩu tài khoản đã được đặt lại",
      text: `Xin chào,

Quản trị viên đã đặt lại mật khẩu cho tài khoản của bạn.

Mật khẩu mới:

${newPassword}

Bạn có thể sử dụng mật khẩu này để đăng nhập vào hệ thống.

Để đảm bảo an toàn, vui lòng đổi mật khẩu sau khi đăng nhập.

Trân trọng,
Đội ngũ hỗ trợ ToboMeet`,
    });
  }

  sendDeleteEmailAsync(email: string): boolean {
    return this.sendMailAsync({
      to: email,
      subject: "Thông báo tài khoản bị xóa vĩnh viễn",
      text: `Chào bạn,

Tài khoản của bạn trên hệ thống ToboMeet đã bị xóa vĩnh viễn bởi Quản trị viên.
Bạn sẽ không thể tiếp tục đăng nhập hoặc sử dụng hệ thống này nữa.

Trân trọng,
Đội ngũ hỗ trợ ToboMeet`,
    });
  }

  sendPenaltyEmailAsync(
    email: string,
    details: PenaltyEmailDetails,
    lockHistoryMeta?: LockHistoryMailMeta,
  ): boolean {
    const formatTime = (d?: Date | string) => {
      if (!d) {
        return "Tài khoản của bạn đã bị khóa cho đến khi quản trị viên mở khóa.";
      }
      const dateObj = typeof d === "string" ? new Date(d) : d;
      return dateObj.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    };

    const isWarning =
      details.actualDuration === "Cảnh báo" ||
      details.actualDuration === "warning";
    const subject = isWarning
      ? "Cảnh cáo vi phạm tài khoản ToboMeet"
      : "Thông báo tài khoản bị khóa";

    let text = `Chào bạn,\n\n`;
    if (isWarning) {
      text += `Tài khoản của bạn trên ToboMeet đã bị nhắc nhở/cảnh cáo vì hành vi vi phạm.\n\n`;
    } else {
      text += `Tài khoản của bạn trên ToboMeet đã bị khóa.\n\n`;
    }

    text += `Chi tiết xử lý vi phạm:\n`;
    text += `- Hành vi vi phạm: ${details.violationType}\n`;
    text += `- Lý do khóa: ${details.lockReason}\n`;
    text += `- Thời gian áp dụng: ${details.actualDuration}\n`;
    text += `- Thời điểm bắt đầu: ${formatTime(details.lockedAt)}\n`;

    if (!isWarning) {
      if (!details.lockedUntil) {
        text += `- Thời điểm kết thúc dự kiến: Tài khoản của bạn đã bị khóa cho đến khi quản trị viên mở khóa.\n\n`;
      } else {
        text += `- Thời điểm kết thúc dự kiến: ${formatTime(details.lockedUntil)}\n\n`;
      }
      text += `Bạn sẽ không thể đăng nhập hoặc thực hiện các cuộc họp trong thời gian bị khóa.\n`;
    } else {
      text += `\nLưu ý: Đây là cảnh cáo đầu tiên. Nếu bạn tiếp tục vi phạm hành vi này, tài khoản của bạn sẽ bị tạm khóa theo quy định.\n`;
    }

    text += `\nNếu bạn có thắc mắc hoặc cho rằng đây là một sự nhầm lẫn, vui lòng liên hệ với Quản trị viên để được hỗ trợ.\n\n`;
    text += `Trân trọng,\nĐội ngũ hỗ trợ ToboMeet`;

    return this.sendMailAsync({
      to: email,
      subject,
      text,
      lockHistoryMeta,
    });
  }

  sendRoomDisbandedEmailAsync(params: RoomDisbandedEmailParams): boolean {
    const { to, displayName, roomName, roomCode, reason } = params;
    const senderFrom = this.smtpUser
      ? `"ToboMeet System" <${this.smtpUser}>`
      : this.defaultFrom;

    return this.sendMailAsync({
      from: senderFrom,
      to,
      subject: `[ToboMeet] Thông báo giải tán phòng họp: ${roomName}`,
      text: `Xin chào ${displayName || "chủ phòng"},\n\nPhòng họp "${roomName}" (Mã phòng: ${roomCode}) của bạn đã bị Quản trị viên giải tán do vi phạm chính sách: ${reason}.\n\nMọi kết nối đến phòng đã bị ngắt. Vui lòng liên hệ hỗ trợ nếu cần thêm thông tin.\n\nTrân trọng,\nĐội ngũ ToboMeet.`,
      html: `<p>Xin chào <strong>${displayName || "chủ phòng"}</strong>,</p><p>Phòng họp <strong>"${roomName}"</strong> (Mã phòng: ${roomCode}) của bạn đã bị Quản trị viên giải tán do vi phạm chính sách: <strong>${reason}</strong>.</p><p>Mọi kết nối đến phòng đã bị ngắt. Vui lòng liên hệ bộ phận hỗ trợ nếu cần biết thêm thông tin chi tiết.</p><p>Trân trọng,<br>Đội ngũ ToboMeet.</p>`,
    });
  }

  sendRoomReportResultEmailsAsync(params: RoomReportResultEmailParams): void {
    const { reporter, owner, roomName, reason, status, note } = params;
    const isBlocked = status === "blocked";
    const isApproved = status === "approved";

    const subject = isBlocked
      ? `[ToboMeet Safety] Thông báo khóa phòng họp vi phạm: ${roomName}`
      : isApproved
        ? `[ToboMeet Safety] Báo cáo phòng họp "${roomName}" đã được phê duyệt`
        : `[ToboMeet Safety] Phản hồi về báo cáo phòng họp "${roomName}"`;

    const resultText = isBlocked
      ? "Đã xác minh vi phạm nghiêm trọng và khóa phòng họp"
      : isApproved
        ? "Báo cáo được phê duyệt (Đã ghi nhận & gửi nhắc nhở chủ phòng)"
        : "Báo cáo bị từ chối do chưa đủ cơ sở vi phạm";

    const safetyFrom = this.smtpUser
      ? `"ToboMeet Safety" <${this.smtpUser}>`
      : this.defaultFrom;

    if (reporter?.email) {
      this.sendMailAsync({
        from: safetyFrom,
        to: reporter.email,
        subject,
        html: `<p>Xin chào <strong>${reporter.displayName || "bạn"}</strong>,</p>
               <p>Báo cáo phòng họp <strong>"${roomName}"</strong> của bạn đã được quản trị viên xử lý.</p>
               <p><strong>Kết quả xử lý:</strong> ${resultText}</p>
               <p><strong>Ghi chú từ Admin:</strong> ${note || "Hệ thống đã ghi nhận phản hồi của bạn."}</p>
               <p>Cảm ơn sự đóng góp của bạn để giữ cộng đồng ToboMeet an toàn.</p>`,
      });
    }

    if (owner?.email) {
      const ownerContent = isBlocked
        ? `<p>Xin chào <strong>${owner.displayName || "Chủ phòng"}</strong>,</p>
           <p>Phòng họp <strong>"${roomName}"</strong> của bạn đã bị khóa vĩnh viễn do vi phạm chính sách cộng đồng (Lý do: ${reason}).</p>
           <p><strong>Nội dung xử lý từ Admin:</strong> ${note || "Phòng họp đã giải tán."}</p>`
        : isApproved
          ? `<p>Xin chào <strong>${owner.displayName || "Chủ phòng"}</strong>,</p>
             <p>Phòng họp <strong>"${roomName}"</strong> của bạn nhận được phản ánh vi phạm (${reason}). Ban quản trị yêu cầu bạn kiểm tra và quản lý phòng họp tuân thủ quy định.</p>
             <p><strong>Nhắc nhở từ Admin:</strong> ${note || "Vui lòng giữ trật tự và văn minh trong phòng họp."}</p>`
          : `<p>Xin chào <strong>${owner.displayName || "Chủ phòng"}</strong>,</p>
             <p>Phòng họp <strong>"${roomName}"</strong> của bạn đã được kiểm tra sau khi có báo cáo. Ban quản trị xác nhận phòng họp hiện tại tuân thủ quy định.</p>`;

      this.sendMailAsync({
        from: safetyFrom,
        to: owner.email,
        subject,
        html: ownerContent,
      });
    }
  }
}
