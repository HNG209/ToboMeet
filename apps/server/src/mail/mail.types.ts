export const MAIL_QUEUE = "mail";
export const SEND_MAIL_JOB = "send-mail";
export const MAIL_PENALTY_SENT_EVENT = "mail.penalty_sent";

export interface LockHistoryMailMeta {
  userId: string;
  lockedAtIso: string;
}

export interface SendMailJobData {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  from?: string;
  lockHistoryMeta?: LockHistoryMailMeta;
}

export interface PenaltyEmailDetails {
  violationType: string;
  lockReason: string;
  actualDuration: string;
  lockedAt: Date | string;
  lockedUntil?: Date | string;
}

export interface RoomDisbandedEmailParams {
  to: string;
  displayName?: string;
  roomName: string;
  roomCode: string;
  reason: string;
}

export interface RoomReportResultEmailParams {
  reporter?: {
    email?: string | null;
    displayName?: string | null;
  } | null;
  owner?: {
    email?: string | null;
    displayName?: string | null;
  } | null;
  roomName: string;
  reason: string;
  status: "approved" | "rejected" | "blocked";
  note?: string;
}

