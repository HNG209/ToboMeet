// src/core/gateways/app.gateway.ts
import { InjectModel } from "@nestjs/mongoose";
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from "@nestjs/websockets";
import { Model } from "mongoose";
import { Server, Socket } from "socket.io";
import {
  Notification,
  NotificationDocument,
} from "../../notifications/schemas/notification.schema";

@WebSocketGateway({
  cors: {
    origin: process.env.CLIENT_URL
      ? process.env.CLIENT_URL.split(",").map((o) => o.trim())
      : true,
    credentials: true,
  },
})
export class AppGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;
  constructor(
    @InjectModel(Notification.name)
    private notificationModel: Model<NotificationDocument>,
  ) {}

  handleConnection(client: Socket) {
    console.log(`[Socket] Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    console.log(`[Socket] Client disconnected: ${client.id}`);
  }

  @SubscribeMessage("join_user_room")
  async handleJoinUserRoom(
    @MessageBody() userId: string,
    @ConnectedSocket() client: Socket,
  ) {
    client.join(`user_${userId}`);

    try {
      // Khi người dùng online lại, kiểm tra xem có thông báo popup nào chưa gửi không
      const unreadNotifs = await this.notificationModel
        .find({ userId: userId, isNotified: false, canPopup: true })
        .sort({ createdAt: -1 }) // Sắp xếp mới nhất lên đầu
        .limit(20); // Giới hạn 20 record

      if (unreadNotifs.length > 0) {
        client.emit("receive_notifications", unreadNotifs); // xả 20 thông báo popup
      }
    } catch (error) {
      console.error("[Socket] Lỗi khi đồng bộ thông báo lúc online:", error);
    }
  }

  /**
   * Đánh dấu thông báo đã được hiển thị Popup/Toast (Không còn bị spam lại)
   */
  @SubscribeMessage("mark_notifications_notified")
  async handleMarkNotificationsNotified(
    @MessageBody() notificationIds: string[],
    @ConnectedSocket() client: Socket,
  ) {
    try {
      if (!notificationIds || notificationIds.length === 0) return;

      await this.notificationModel.updateMany(
        { _id: { $in: notificationIds } },
        { $set: { isNotified: true } },
      );
    } catch (error) {
      console.error("[Socket] Lỗi khi đánh dấu notified:", error);
    }
  }

  /**
   * Đánh dấu các thông báo đã được Frontend hiển thị thành "đã đọc"
   */
  @SubscribeMessage("mark_notifications_read")
  async handleMarkNotificationsRead(
    @MessageBody() notificationIds: string[],
    @ConnectedSocket() client: Socket,
  ) {
    try {
      if (!notificationIds || notificationIds.length === 0) return;

      await this.notificationModel.updateMany(
        { _id: { $in: notificationIds } },
        { $set: { isRead: true } },
      );
    } catch (error) {
      console.error("[Socket] Lỗi khi đánh dấu thông báo đã đọc:", error);
    }
  }

  /**
   * Client tham gia phòng chat của một cuộc trò chuyện
   */
  @SubscribeMessage("chat:join")
  handleChatJoin(
    @MessageBody() data: { conversationId: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const conversationId = typeof data === "string" ? data : data?.conversationId;
    if (conversationId) {
      const room = `chat_${conversationId}`;
      client.join(room);
      console.log(`[Socket] Client ${client.id} joined chat room ${room}`);
    }
  }

  /**
   * Client rời khỏi phòng chat
   */
  @SubscribeMessage("chat:leave")
  handleChatLeave(
    @MessageBody() data: { conversationId: string } | string,
    @ConnectedSocket() client: Socket,
  ) {
    const conversationId = typeof data === "string" ? data : data?.conversationId;
    if (conversationId) {
      const room = `chat_${conversationId}`;
      client.leave(room);
      console.log(`[Socket] Client ${client.id} left chat room ${room}`);
    }
  }

  /**
   * Thông báo đang gõ phím trong cuộc trò chuyện
   */
  @SubscribeMessage("chat:typing")
  handleChatTyping(
    @MessageBody()
    data: { conversationId: string; userId: string; isTyping: boolean },
    @ConnectedSocket() client: Socket,
  ) {
    if (data?.conversationId) {
      client.to(`chat_${data.conversationId}`).emit("chat:typing_update", {
        conversationId: data.conversationId,
        userId: data.userId,
        isTyping: data.isTyping,
      });
    }
  }

  /**
   * Phát sự kiện bất đồng bộ qua room cá nhân `user_${userId}` cho danh sách người dùng.
   * - Chạy non-blocking qua setImmediate để không chặn HTTP response của service.
   * - Khi cùng một payload, dùng multi-room `server.to(rooms).emit(...)` để Socket.IO
   *   chỉ serialize 1 lần và tự chống gửi trùng socket.
   */
  emitToUsersAsync(
    userIds: string[],
    event: string,
    payloadOrFactory: any | ((userId: string) => any),
    extraRooms: string[] = [],
  ): void {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    const uniqueExtraRooms = Array.from(new Set(extraRooms.filter(Boolean)));
    if (uniqueUserIds.length === 0 && uniqueExtraRooms.length === 0) return;

    setImmediate(() => {
      try {
        if (!this.server) return;
        if (typeof payloadOrFactory === "function") {
          for (const uid of uniqueUserIds) {
            this.server.to(`user_${uid}`).emit(event, payloadOrFactory(uid));
          }
        } else {
          const targetRooms = [
            ...uniqueUserIds.map((uid) => `user_${uid}`),
            ...uniqueExtraRooms,
          ];
          this.server.to(targetRooms).emit(event, payloadOrFactory);
        }
      } catch (err) {
        console.error(
          `[AppGateway] Failed to emit async event "${event}":`,
          err,
        );
      }
    });
  }

  /**
   * Phát nhiều sự kiện bất đồng bộ tới cùng một tập người dùng qua `user_${userId}`
   * trong một lần lên lịch setImmediate duy nhất.
   */
  emitBatchToUsersAsync(
    userIds: string[],
    events: Array<{ event: string; payload: any }>,
  ): void {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueUserIds.length === 0 || !events || events.length === 0) return;

    setImmediate(() => {
      try {
        if (!this.server) return;
        const userRooms = uniqueUserIds.map((uid) => `user_${uid}`);
        for (const item of events) {
          this.server.to(userRooms).emit(item.event, item.payload);
        }
      } catch (err) {
        console.error(`[AppGateway] Failed to emit async batch events:`, err);
      }
    });
  }
}
