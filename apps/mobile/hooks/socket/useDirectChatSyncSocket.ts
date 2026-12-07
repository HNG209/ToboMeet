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
} from "../../types/chat";

interface ConversationUpdatedPayload {
  conversationId: string;
  previewText: string;
  lastMessageAt?: string;
  senderId?: string;
  message?: DirectMessageResponse;
}

interface ReadUpdatedPayload {
  conversationId: string;
  readerId: string;
}

/**
 * Lắng nghe đồng bộ toàn cục (global socket) cho Direct Chat giữa các thiết bị trên Mobile:
 * - Tạo cuộc trò chuyện mới (chat:conversation_created)
 * - Tin nhắn mới / cập nhật preview cuộc trò chuyện (chat:conversation_updated)
 * - Đánh dấu đã đọc (chat:read_updated)
 * Hoạt động âm thầm (không hiện toast) bất kể người dùng đang đứng ở màn hình nào.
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
      if (data.message) {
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

    socket.on("chat:conversation_created", handleConversationCreated);
    socket.on("chat:conversation_updated", handleConversationUpdated);
    socket.on("chat:read_updated", handleReadUpdated);

    return () => {
      socket.off("chat:conversation_created", handleConversationCreated);
      socket.off("chat:conversation_updated", handleConversationUpdated);
      socket.off("chat:read_updated", handleReadUpdated);
    };
  }, [dispatch, store]);
}

