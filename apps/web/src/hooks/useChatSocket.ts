import { useEffect, useRef, useState, useCallback } from "react";
import { useSocket } from "@/hooks/useSocket";
import { useDispatch } from "react-redux";
import { directChatApi } from "@/lib/redux/api/directChatApi";
import { DirectMessageResponse, PinnedMessageDetail } from "@/types/chat";
import { AppDispatch } from "@/lib/redux/store";

interface UseChatSocketProps {
  conversationId?: string | null;
  currentUserId?: string;
  onNewMessage?: (message: DirectMessageResponse) => void;
  onReactionUpdated?: (data: { messageId: string; reactions: any[] }) => void;
  onMessageDeleted?: (data: {
    messageId: string;
    conversationId: string;
    deletedAt?: string;
    wasPinned?: boolean;
    pinnedMessages?: PinnedMessageDetail[];
    isLastMessageDeleted?: boolean;
  }) => void;
  onMessagePinned?: (data: {
    conversationId: string;
    message: DirectMessageResponse;
    pinnedMessages: PinnedMessageDetail[];
  }) => void;
  onMessageUnpinned?: (data: {
    conversationId: string;
    messageId: string;
    pinnedMessages: PinnedMessageDetail[];
  }) => void;
}

export function useChatSocket({
  conversationId,
  currentUserId,
  onNewMessage,
  onReactionUpdated,
  onMessageDeleted,
  onMessagePinned,
  onMessageUnpinned,
}: UseChatSocketProps) {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const [isRecipientTyping, setIsRecipientTyping] = useState(false);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const debounceSendTypingRef = useRef<NodeJS.Timeout | null>(null);

  // ─── Stable Refs: tránh re-register listeners khi component re-render ───
  const conversationIdRef = useRef(conversationId);
  const currentUserIdRef = useRef(currentUserId);
  const onNewMessageRef = useRef(onNewMessage);
  const onReactionUpdatedRef = useRef(onReactionUpdated);
  const onMessageDeletedRef = useRef(onMessageDeleted);
  const onMessagePinnedRef = useRef(onMessagePinned);
  const onMessageUnpinnedRef = useRef(onMessageUnpinned);
  const dispatchRef = useRef(dispatch);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId, socket]);

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  useEffect(() => {
    onNewMessageRef.current = onNewMessage;
  }, [onNewMessage]);

  useEffect(() => {
    onReactionUpdatedRef.current = onReactionUpdated;
  }, [onReactionUpdated]);

  useEffect(() => {
    onMessageDeletedRef.current = onMessageDeleted;
  }, [onMessageDeleted]);

  useEffect(() => {
    onMessagePinnedRef.current = onMessagePinned;
  }, [onMessagePinned]);

  useEffect(() => {
    onMessageUnpinnedRef.current = onMessageUnpinned;
  }, [onMessageUnpinned]);

  useEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  // ─── Tham gia / rời khỏi phòng chat realtime khi conversationId thay đổi ───
  useEffect(() => {
    if (!conversationId) return;

    const joinChat = () => {
      console.log("[ChatSocket] Emitting chat:join for conversation:", conversationId);
      socket.emit("chat:join", { conversationId });
    };

    // Đăng ký connect handler để tự động join lại nếu socket reconnect
    socket.on("connect", joinChat);

    if (socket.connected) {
      joinChat();
    } else {
      socket.connect();
    }

    return () => {
      socket.off("connect", joinChat);
      console.log("[ChatSocket] Emitting chat:leave for conversation:", conversationId);
      socket.emit("chat:leave", { conversationId });
      setIsRecipientTyping(false);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    };
  }, [conversationId, socket]);

  // ─── Đăng ký các sự kiện socket (chỉ đăng ký 1 lần) ───
  useEffect(() => {
    const handleNewMessage = (msg: DirectMessageResponse) => {
      console.log("[ChatSocket] Received chat:new_message:", msg);
      if (msg.conversationId === conversationIdRef.current) {
        onNewMessageRef.current?.(msg);
      }
      // Đồng bộ tin nhắn mới vào RTK Query cache của getMessages (tránh mất tin khi chuyển trang quay lại)
      dispatchRef.current(
        directChatApi.util.updateQueryData(
          "getMessages",
          { conversationId: msg.conversationId, limit: 30 },
          (draft) => {
            if (!draft?.messages) return;
            const msgId = msg.id || (msg as any)._id;
            const exists = draft.messages.some(
              (m) =>
                (m.id && m.id === msgId) ||
                ((m as any)._id && (m as any)._id === msgId),
            );
            if (!exists) {
              draft.messages.push(msg);
            }
          },
        ),
      );
    };

    const handleTypingUpdate = (data: {
      conversationId: string;
      userId: string;
      isTyping: boolean;
    }) => {
      if (
        data.conversationId === conversationIdRef.current &&
        data.userId !== currentUserIdRef.current
      ) {
        setIsRecipientTyping(data.isTyping);

        if (typingTimeoutRef.current) {
          clearTimeout(typingTimeoutRef.current);
        }

        if (data.isTyping) {
          typingTimeoutRef.current = setTimeout(() => {
            setIsRecipientTyping(false);
          }, 3500);
        }
      }
    };

    // Cache RTK Query đã được đồng bộ toàn cục tại useDirectChatSyncSocket (kể cả khi không mở đoạn chat).
    // Hook này chỉ phản hồi UI local cho đúng cuộc trò chuyện đang mở.
    const handleReactionUpdated = (data: {
      conversationId?: string;
      messageId: string;
      reactions: any[];
    }) => {
      if (data.conversationId && data.conversationId !== conversationIdRef.current) {
        return;
      }
      onReactionUpdatedRef.current?.(data);
    };

    const handleMessageDeleted = (data: {
      messageId: string;
      conversationId: string;
      deletedAt?: string;
      wasPinned?: boolean;
      pinnedMessages?: PinnedMessageDetail[];
      isLastMessageDeleted?: boolean;
    }) => {
      if (data.conversationId === conversationIdRef.current) {
        onMessageDeletedRef.current?.(data);
      }
    };

    const handleMessagePinned = (data: {
      conversationId: string;
      message: DirectMessageResponse;
      pinnedMessages: PinnedMessageDetail[];
    }) => {
      if (data.conversationId === conversationIdRef.current) {
        onMessagePinnedRef.current?.(data);
      }
    };

    const handleMessageUnpinned = (data: {
      conversationId: string;
      messageId: string;
      pinnedMessages: PinnedMessageDetail[];
    }) => {
      if (data.conversationId === conversationIdRef.current) {
        onMessageUnpinnedRef.current?.(data);
      }
    };

    socket.on("chat:new_message", handleNewMessage);
    socket.on("chat:typing_update", handleTypingUpdate);
    socket.on("chat:reaction_updated", handleReactionUpdated);
    socket.on("chat:message_deleted", handleMessageDeleted);
    socket.on("chat:message_pinned", handleMessagePinned);
    socket.on("chat:message_unpinned", handleMessageUnpinned);

    return () => {
      socket.off("chat:new_message", handleNewMessage);
      socket.off("chat:typing_update", handleTypingUpdate);
      socket.off("chat:reaction_updated", handleReactionUpdated);
      socket.off("chat:message_deleted", handleMessageDeleted);
      socket.off("chat:message_pinned", handleMessagePinned);
      socket.off("chat:message_unpinned", handleMessageUnpinned);
    };
  }, [socket]);

  // ─── Hàm phát tín hiệu đang gõ ───
  const emitTyping = useCallback(
    (isTyping: boolean) => {
      const activeConvId = conversationIdRef.current;
      const currentUid = currentUserIdRef.current;
      if (!activeConvId || !currentUid) return;

      if (debounceSendTypingRef.current) {
        clearTimeout(debounceSendTypingRef.current);
      }

      debounceSendTypingRef.current = setTimeout(() => {
        socket.emit("chat:typing", {
          conversationId: activeConvId,
          userId: currentUid,
          isTyping,
        });
      }, 150);
    },
    [socket],
  );

  return {
    isRecipientTyping,
    emitTyping,
  };
}
