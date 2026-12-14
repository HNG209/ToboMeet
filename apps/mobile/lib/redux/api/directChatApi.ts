import { baseApi } from "./baseApi";
import {
  DirectConversationResponse,
  DirectMessageResponse,
  ChatMessagesPaginationResponse,
  PinnedMessageDetail,
  ChatMessageReactionUserDetail,
  SendMessagePayload,
  GetUploadUrlPayload,
  UploadUrlResponse,
} from "../../../types/chat";

export const directChatApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getConversations: builder.query<DirectConversationResponse[], void>({
      query: () => ({
        url: "/direct-chat/conversations",
        method: "GET",
      }),
      keepUnusedDataFor: Infinity,
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          data.forEach((conv) => {
            if (conv?.id) {
              dispatch(
                directChatApi.util.upsertQueryData(
                  "getConversationById",
                  conv.id,
                  conv,
                ),
              );
            }
          });
        } catch {}
      },
      providesTags: (result) =>
        result
          ? [
              ...result.map(({ id }) => ({
                type: "DirectConversation" as const,
                id,
              })),
              { type: "DirectConversation", id: "LIST" },
            ]
          : [{ type: "DirectConversation", id: "LIST" }],
    }),

    getConversationById: builder.query<DirectConversationResponse, string>({
      query: (id) => ({
        url: `/direct-chat/conversations/${id}`,
        method: "GET",
      }),
      keepUnusedDataFor: Infinity,
      providesTags: (_result, _error, id) => [
        { type: "DirectConversation", id },
      ],
    }),

    getMessages: builder.query<
      ChatMessagesPaginationResponse,
      { conversationId: string; before?: string; limit?: number }
    >({
      query: ({ conversationId, before, limit }) => ({
        url: `/direct-chat/conversations/${conversationId}/messages`,
        method: "GET",
        params: { before, limit },
      }),
      providesTags: (_result, _error, { conversationId }) => [
        { type: "DirectMessage", id: conversationId },
      ],
    }),

    createOrGetConversation: builder.mutation<
      DirectConversationResponse,
      { recipientId: string }
    >({
      query: (data) => ({
        url: "/direct-chat/conversations",
        method: "POST",
        data,
      }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data: conv } = await queryFulfilled;
          if (!conv?.id) return;
          dispatch(
            directChatApi.util.upsertQueryData(
              "getConversationById",
              conv.id,
              conv,
            ),
          );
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
        } catch {}
      },
    }),

    sendMessage: builder.mutation<DirectMessageResponse, SendMessagePayload>({
      query: ({ conversationId, ...data }) => ({
        url: `/direct-chat/conversations/${conversationId}/messages`,
        method: "POST",
        data,
      }),
      async onQueryStarted({ conversationId, content, attachments }, { dispatch, queryFulfilled }) {
        let preview = content || "";
        if (attachments && attachments.length > 0) {
          const firstAtt = attachments[0];
          if (firstAtt.fileType === "image") preview = content ? `📷 ${content}` : "📷 [Hình ảnh]";
          else if (firstAtt.fileType === "video") preview = content ? `🎥 ${content}` : "🎥 [Video]";
          else preview = content ? `📎 ${content}` : `📎 [Tệp: ${firstAtt.fileName}]`;
        }

        const now = new Date().toISOString();
        const patchList = dispatch(
          directChatApi.util.updateQueryData("getConversations", undefined, (draft) => {
            const index = draft.findIndex((c) => c.id === conversationId);
            if (index !== -1) {
              draft[index].lastMessagePreview = preview;
              draft[index].isLastMessageDeleted = false;
              draft[index].lastMessageAt = now;
              const [conv] = draft.splice(index, 1);
              draft.unshift(conv);
            }
          }),
        );
        const patchSingle = dispatch(
          directChatApi.util.updateQueryData("getConversationById", conversationId, (draft) => {
            if (draft) {
              draft.lastMessagePreview = preview;
              draft.isLastMessageDeleted = false;
              draft.lastMessageAt = now;
            }
          }),
        );
        try {
          const { data: savedMessage } = await queryFulfilled;
          dispatch(
            directChatApi.util.updateQueryData(
              "getMessages",
              { conversationId, limit: 30 },
              (draft) => {
                if (!draft?.messages) return;
                const savedId = savedMessage.id || (savedMessage as any)._id;
                const exists = draft.messages.some(
                  (m) =>
                    (m.id && m.id === savedId) ||
                    ((m as any)._id && (m as any)._id === savedId),
                );
                if (!exists) {
                  draft.messages.push(savedMessage);
                }
              },
            ),
          );
        } catch {
          patchList.undo();
          patchSingle.undo();
        }
      },
    }),

    markAsRead: builder.mutation<{ success: boolean }, string>({
      query: (conversationId) => ({
        url: `/direct-chat/conversations/${conversationId}/read`,
        method: "PUT",
      }),
      async onQueryStarted(conversationId, { dispatch, queryFulfilled }) {
        const patchList = dispatch(
          directChatApi.util.updateQueryData(
            "getConversations",
            undefined,
            (draft) => {
              const conv = draft.find((c) => c.id === conversationId);
              if (conv) conv.unreadCount = 0;
            },
          ),
        );
        const patchSingle = dispatch(
          directChatApi.util.updateQueryData(
            "getConversationById",
            conversationId,
            (draft) => {
              if (draft) draft.unreadCount = 0;
            },
          ),
        );
        try {
          await queryFulfilled;
        } catch {
          patchList.undo();
          patchSingle.undo();
        }
      },
    }),

    reactMessage: builder.mutation<
      { messageId: string; reactions: any[] },
      { messageId: string; emoji: string }
    >({
      query: ({ messageId, emoji }) => ({
        url: `/direct-chat/messages/${messageId}/react`,
        method: "POST",
        data: { emoji },
      }),
      invalidatesTags: (_result, _error, { messageId }) => [
        { type: "DirectMessage", id: `REACTIONS_${messageId}` },
      ],
    }),

    getMessageReactions: builder.query<
      ChatMessageReactionUserDetail[],
      string
    >({
      query: (messageId) => ({
        url: `/direct-chat/messages/${messageId}/reactions`,
        method: "GET",
      }),
      providesTags: (_result, _error, messageId) => [
        { type: "DirectMessage", id: `REACTIONS_${messageId}` },
      ],
    }),

    deleteMessage: builder.mutation<
      { messageId: string; deletedAt: string },
      string
    >({
      query: (messageId) => ({
        url: `/direct-chat/messages/${messageId}`,
        method: "DELETE",
      }),
    }),

    getChatUploadUrl: builder.mutation<UploadUrlResponse, GetUploadUrlPayload>({
      query: ({ conversationId, ...data }) => ({
        url: `/direct-chat/conversations/${conversationId}/upload`,
        method: "POST",
        data,
      }),
    }),

    getPinnedMessages: builder.query<PinnedMessageDetail[], string>({
      query: (conversationId) => ({
        url: `/direct-chat/conversations/${conversationId}/pinned-messages`,
        method: "GET",
      }),
      providesTags: (_result, _error, conversationId) => [
        { type: "DirectMessage", id: `PINS_${conversationId}` },
      ],
    }),

    pinMessage: builder.mutation<
      {
        success: boolean;
        message: DirectMessageResponse;
        pinnedMessages: PinnedMessageDetail[];
      },
      { messageId: string; conversationId: string }
    >({
      query: ({ messageId }) => ({
        url: `/direct-chat/messages/${messageId}/pin`,
        method: "POST",
      }),
      invalidatesTags: (_result, _error, { conversationId }) => [
        { type: "DirectMessage", id: `PINS_${conversationId}` },
      ],
    }),

    unpinMessage: builder.mutation<
      {
        success: boolean;
        messageId: string;
        pinnedMessages: PinnedMessageDetail[];
      },
      { messageId: string; conversationId: string }
    >({
      query: ({ messageId }) => ({
        url: `/direct-chat/messages/${messageId}/pin`,
        method: "DELETE",
      }),
      invalidatesTags: (_result, _error, { conversationId }) => [
        { type: "DirectMessage", id: `PINS_${conversationId}` },
      ],
    }),
  }),
  overrideExisting: true,
});

export const {
  useGetConversationsQuery,
  useGetConversationByIdQuery,
  useGetMessagesQuery,
  useLazyGetMessagesQuery,
  useCreateOrGetConversationMutation,
  useSendMessageMutation,
  useMarkAsReadMutation,
  useReactMessageMutation,
  useGetMessageReactionsQuery,
  useDeleteMessageMutation,
  useGetChatUploadUrlMutation,
  useGetPinnedMessagesQuery,
  useLazyGetPinnedMessagesQuery,
  usePinMessageMutation,
  useUnpinMessageMutation,
} = directChatApi;
