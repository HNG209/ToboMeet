import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type RoomActivityDocument = RoomActivity & Document;

export const ROOM_ACTIVITY_TYPES = [
  "CREATED",
  "RENAMED",
  "DISBANDED",
  "BLOCKED",
  "USER_JOINED",
  "USER_LEFT",
  "MEMBER_REMOVED",
  "ROLE_UPDATED",
  "OWNER_TRANSFERRED",
  "CHANNEL_CREATED",
  "CHANNEL_RENAMED",
  "CHANNEL_DELETED",
  "CHANNEL_MEMBER_ADDED",
  "CHANNEL_MEMBER_REMOVED",
  "CHANNEL_MEMBER_LEFT",
  "CHANNEL_ROLE_UPDATED",
  "MEETING_STARTED",
  "MEETING_ENDED",
  "SCREEN_SHARE",
  "POLL_CREATED",
  "WHITEBOARD_CREATED",
  "MESSAGE_SENT",
] as const;

export type RoomActivityType = (typeof ROOM_ACTIVITY_TYPES)[number];

@Schema({ timestamps: true })
export class RoomActivity {
  @Prop({ required: true, index: true })
  roomId: string;

  @Prop({
    required: true,
    enum: ROOM_ACTIVITY_TYPES,
  })
  type: RoomActivityType;

  @Prop({ type: Object })
  metadata?: {
    userId?: string;
    actorId?: string;
    actorName?: string;
    targetUserId?: string;
    targetUserName?: string;
    displayName?: string;
    email?: string;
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
    [key: string]: unknown;
  };
}

export const RoomActivitySchema = SchemaFactory.createForClass(RoomActivity);
RoomActivitySchema.index({ roomId: 1, createdAt: -1 });
