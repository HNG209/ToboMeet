// hooks/socket/useDirectChatSyncSocket.ts
import { useEffect, useRef } from "react";
import { useDispatch, useStore } from "react-redux";
import { usePathname } from "expo-router";
import { socket } from "../../lib/socket";
import { directChatApi } from "../../lib/redux/api/directChatApi";
import { usersApi } from "../../lib/redux/api/usersApi";
import { AppDispatch, RootState } from "../../lib/redux/store";
import {
  DirectConversationResponse,
  DirectMessageResponse,
  PinnedMessageDetail,
} from "../../types/chat";

interface ConversationUpdatedPayload {
  conversationId: string;
  previewText: string;
  isLastMessageDeleted?: boolean;
  lastMessageAt?: string;
  senderId?: string;
  message?: DirectMessageResponse;
}

interface ReadUpdatedPayload {
  conversationId: string;
  readerId: string;
}

interface ReactionUpdatedPayload {
  conversationId?: string;
  messageId: string;
  reactions: any[];
}

interface MessageDeletedPayload {
  conversationId: string;
  messageId: string;
  deletedAt?: string;
  wasPinned?: boolean;
  pinnedMessages?: PinnedMessageDetail[];
  isLastMessageDeleted?: boolean;
}

interface MessagePinnedPayload {
  conversationId: string;
  message: DirectMessageResponse;
  pinnedMessages: PinnedMessageDetail[];
}

interface MessageUnpinnedPayload {
  conversationId: string;
  messageId: string;
  pinnedMessages: PinnedMessageDetail[];
}

/**
 * Lắng nghe đồng bộ toàn cục (global socket qua `user_${userId}`) cho Direct Chat trên Mobile:
 * - Tạo cuộc trò chuyện mới (chat:conversation_created)
 * - Tin nhắn mới / cập nhật preview cuộc trò chuyện (chat:conversation_updated)
 * - Đánh dấu đã đọc (chat:read_updated)
 * - Thả cảm xúc (chat:reaction_updated)
 * - Thu hồi tin nhắn (chat:message_deleted)
 * - Ghim / Bỏ ghim tin nhắn (chat:message_pinned, chat:message_unpinned)
 * Hoạt động kể cả khi người dùng không mở đoạn chat đó; chỉ patch các cache đã từng fetch.
 */
export function useDirectChatSyncSocket() {
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    const getCurrentUserId = () => {
      const state = store.getState();
      return usersApi.endpoints.getMe.select()(state)?.data?.supabaseId;
    };

    const hasMessagesCache = (conversationId: string) => {
      const entry = directChatApi.endpoints.getMessages.select({
        conversationId,
        limit: 30,
      })(store.getState());
      return entry?.status === "fulfilled" && Boolean(entry.data);
    };

    const hasPinnedMessagesCache = (conversationId: string) => {
      const entry = directChatApi.endpoints.getPinnedMessages.select(
        conversationId,
      )(store.getState());
      return entry?.status === "fulfilled" && Array.isArray(entry.data);
    };

    const hasMessageReactionsCache = (messageId: string) => {
      const entry = directChatApi.endpoints.getMessageReactions.select(
        messageId,
      )(store.getState());
      return entry?.status === "fulfilled";
    };

    const handleConversationCreated = (conv: DirectConversationResponse) => {
      if (!conv?.id) return;

      dispatch(
        directChatApi.util.updateQueryData(
          "getConversations",
          undefined,
          (draft) => {
            const idx = draft.findIndex((c) => c.id === conv.id);
            if (idx !== -1) {
              draft[idx] = { ...draft[idx], ...conv };
            } else {
              draft.unshift(conv);
            }
          },
        ),
      );
    };

    const handleConversationUpdated = (data: ConversationUpdatedPayload) => {
      if (!data?.conversationId) return;

      const currentUserId = getCurrentUserId();
      const isSelf = Boolean(currentUserId && data.senderId === currentUserId);
      const isViewingConversation = (pathnameRef.current || "").includes(
        `/chat/${data.conversationId}`,
      );

      // 1. Cập nhật tin nhắn mới vào cache getMessages (nếu đã từng fetch cuộc trò chuyện này)
      if (data.message && hasMessagesCache(data.conversationId)) {
        const incomingMsg = data.message;
        dispatch(
          directChatApi.util.updateQueryData(
            "getMessages",
            { conversationId: data.conversationId, limit: 30 },
            (draft) => {
              if (!draft?.messages) return;
              const msgId = incomingMsg.id || (incomingMsg as any)._id;
              const exists = draft.messages.some(
                (m) =>
                  (m.id && m.id === msgId) ||
                  ((m as any)._id && (m as any)._id === msgId),
              );
              if (!exists) {
                draft.messages.push(incomingMsg);
              }
            },
          ),
        );
      }

      // 2. Cập nhật danh sách cuộc trò chuyện trực tiếp trong cache
      let foundInCache = false;
      dispatch(
        directChatApi.util.updateQueryData(
          "getConversations",
          undefined,
          (draft) => {
            const index = draft.findIndex((c) => c.id === data.conversationId);
            if (index !== -1) {
              foundInCache = true;
              draft[index].lastMessagePreview = data.previewText;
              draft[index].isLastMessageDeleted = Boolean(data.isLastMessageDeleted);
              draft[index].lastMessageAt =
                data.lastMessageAt || new Date().toISOString();
              if (!isSelf && !isViewingConversation) {
                draft[index].unreadCount = (draft[index].unreadCount || 0) + 1;
              }
              const [conv] = draft.splice(index, 1);
              draft.unshift(conv);
            }
          },
        ),
      );

      dispatch(
        directChatApi.util.updateQueryData(
          "getConversationById",
          data.conversationId,
          (draft) => {
            if (draft) {
              draft.lastMessagePreview = data.previewText;
              draft.isLastMessageDeleted = Boolean(data.isLastMessageDeleted);
              draft.lastMessageAt =
                data.lastMessageAt || new Date().toISOString();
              if (!isSelf && !isViewingConversation) {
                draft.unreadCount = (draft.unreadCount || 0) + 1;
              }
            }
          },
        ),
      );

      // Nếu cuộc trò chuyện chưa có trong cache -> refetch list nếu đã từng fetch
      if (!foundInCache) {
        const cachedList = directChatApi.endpoints.getConversations.select()(
          store.getState(),
        );
        if (cachedList?.status === "fulfilled") {
          dispatch(
            directChatApi.util.invalidateTags([
              { type: "DirectConversation", id: "LIST" },
            ]),
          );
        }
      }
    };

    const handleReadUpdated = (data: ReadUpdatedPayload) => {
      if (!data?.conversationId) return;
      const currentUserId = getCurrentUserId();
      if (currentUserId && data.readerId === currentUserId) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getConversations",
            undefined,
            (draft) => {
              const target = draft.find((c) => c.id === data.conversationId);
              if (target) {
                target.unreadCount = 0;
              }
            },
          ),
        );
      }
    };

    const handleReactionUpdated = (data: ReactionUpdatedPayload) => {
      if (!data?.messageId || !data?.conversationId) return;

      if (hasMessagesCache(data.conversationId)) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getMessages",
            { conversationId: data.conversationId, limit: 30 },
            (draft) => {
              const target = draft?.messages?.find(
                (m) =>
                  m.id === data.messageId ||
                  (m as any)._id === data.messageId,
              );
              if (target) {
                target.reactions = data.reactions;
              }
            },
          ),
        );
      }

      if (hasMessageReactionsCache(data.messageId)) {
        dispatch(
          directChatApi.util.invalidateTags([
            { type: "DirectMessage", id: `REACTIONS_${data.messageId}` },
          ]),
        );
      }
    };

    const handleMessageDeleted = (data: MessageDeletedPayload) => {
      if (!data?.conversationId || !data?.messageId) return;

      if (hasMessagesCache(data.conversationId)) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getMessages",
            { conversationId: data.conversationId, limit: 30 },
            (draft) => {
              const target = draft?.messages?.find(
                (m) =>
                  m.id === data.messageId ||
                  (m as any)._id === data.messageId,
              );
              if (target) {
                target.deletedAt = data.deletedAt || new Date().toISOString();
                target.content = "";
                target.attachments = [];
                target.isPinned = false;
              }
            },
          ),
        );
      }

      if (
        data.wasPinned &&
        Array.isArray(data.pinnedMessages) &&
        hasPinnedMessagesCache(data.conversationId)
      ) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getPinnedMessages",
            data.conversationId,
            () => data.pinnedMessages!,
          ),
        );
      }

      if (data.isLastMessageDeleted) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getConversations",
            undefined,
            (draft) => {
              const conv = draft.find((c) => c.id === data.conversationId);
              if (conv) {
                conv.lastMessagePreview = "";
                conv.isLastMessageDeleted = true;
              }
            },
          ),
        );
        dispatch(
          directChatApi.util.updateQueryData(
            "getConversationById",
            data.conversationId,
            (draft) => {
              if (draft) {
                draft.lastMessagePreview = "";
                draft.isLastMessageDeleted = true;
              }
            },
          ),
        );
      }
    };

    const handleMessagePinned = (data: MessagePinnedPayload) => {
      if (!data?.conversationId || !data?.message) return;

      if (hasMessagesCache(data.conversationId)) {
        const pinnedId = data.message.id || (data.message as any)._id;
        dispatch(
          directChatApi.util.updateQueryData(
            "getMessages",
            { conversationId: data.conversationId, limit: 30 },
            (draft) => {
              const target = draft?.messages?.find(
                (m) => m.id === pinnedId || (m as any)._id === pinnedId,
              );
              if (target) {
                target.isPinned = true;
                target.pinnedBy = data.message.pinnedBy;
                target.pinnedAt = data.message.pinnedAt;
              }
            },
          ),
        );
      }

      if (
        Array.isArray(data.pinnedMessages) &&
        hasPinnedMessagesCache(data.conversationId)
      ) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getPinnedMessages",
            data.conversationId,
            () => data.pinnedMessages,
          ),
        );
      }
    };

    const handleMessageUnpinned = (data: MessageUnpinnedPayload) => {
      if (!data?.conversationId || !data?.messageId) return;

      if (hasMessagesCache(data.conversationId)) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getMessages",
            { conversationId: data.conversationId, limit: 30 },
            (draft) => {
              const target = draft?.messages?.find(
                (m) =>
                  m.id === data.messageId ||
                  (m as any)._id === data.messageId,
              );
              if (target) {
                target.isPinned = false;
                target.pinnedBy = undefined;
                target.pinnedAt = undefined;
              }
            },
          ),
        );
      }

      if (
        Array.isArray(data.pinnedMessages) &&
        hasPinnedMessagesCache(data.conversationId)
      ) {
        dispatch(
          directChatApi.util.updateQueryData(
            "getPinnedMessages",
            data.conversationId,
            () => data.pinnedMessages,
          ),
        );
      }
    };

    socket.on("chat:conversation_created", handleConversationCreated);
    socket.on("chat:conversation_updated", handleConversationUpdated);
    socket.on("chat:read_updated", handleReadUpdated);
    socket.on("chat:reaction_updated", handleReactionUpdated);
    socket.on("chat:message_deleted", handleMessageDeleted);
    socket.on("chat:message_pinned", handleMessagePinned);
    socket.on("chat:message_unpinned", handleMessageUnpinned);

    return () => {
      socket.off("chat:conversation_created", handleConversationCreated);
      socket.off("chat:conversation_updated", handleConversationUpdated);
      socket.off("chat:read_updated", handleReadUpdated);
      socket.off("chat:reaction_updated", handleReactionUpdated);
      socket.off("chat:message_deleted", handleMessageDeleted);
      socket.off("chat:message_pinned", handleMessagePinned);
      socket.off("chat:message_unpinned", handleMessageUnpinned);
    };
  }, [dispatch, store]);
}

