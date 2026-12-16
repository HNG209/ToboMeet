import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Job } from "bullmq";
import { MailService } from "./mail.service";
import {
  MAIL_PENALTY_SENT_EVENT,
  MAIL_QUEUE,
  SEND_MAIL_JOB,
  SendMailJobData,
} from "./mail.types";

@Processor(MAIL_QUEUE, { concurrency: 5 })
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    super();
  }

  async process(job: Job<SendMailJobData>): Promise<void> {
    if (job.name !== SEND_MAIL_JOB) {
      this.logger.warn(`Unknown mail job name: ${job.name}`);
      return;
    }

    const data = job.data;
    try {
      await this.mailService.sendMailNow(data);

      // Báo ngược bất đồng bộ để cập nhật lockHistory.emailSent = true nếu là email phạt/gia hạn khóa
      if (data.lockHistoryMeta) {
        this.eventEmitter.emit(MAIL_PENALTY_SENT_EVENT, data.lockHistoryMeta);
      }
    } catch (error: any) {
      this.logger.error(
        `Gửi email "${data.subject}" tới ${data.to} thất bại (attempt ${job.attemptsMade + 1}/${job.opts.attempts ?? 1}): ${error?.message || error}`,
      );
      throw error;
    }
  }
}

