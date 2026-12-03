import { NotificationResponse, PageResponse } from "@tobomeet/shared/types";
import { baseApi } from "./baseApi";

export type GetNotificationsArgs = {
  cursor?: string;
  limit?: number;
  type?: string;
  isRead?: boolean | string;
};

export const notificationsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getNotifications: builder.query<
      PageResponse<NotificationResponse>,
      GetNotificationsArgs
    >({
      query: (args) => ({
        url: "/notifications",
        params: args,
      }),

      keepUnusedDataFor: Infinity,

      // Chỉ tạo khoá (Cache Key) dựa trên các trường lọc, bỏ qua cursor và limit
      serializeQueryArgs: ({ endpointName, queryArgs }) => {
        const typeKey = queryArgs.type || "all";
        const readKey =
          queryArgs.isRead !== undefined ? queryArgs.isRead : "all";

        // Ví dụ key sinh ra: "getNotifications-MEETING_INVITE-false"
        return `${endpointName}-${typeKey}-${readKey}`;
      },

      // Gộp (Merge) dữ liệu mới vào cache cũ và chống trùng lặp _id
      merge: (currentCache, newItems, { arg }) => {
        if (!arg.cursor) {
          // Nếu gọi lại không có cursor (ví dụ pull to refresh), ghi đè toàn bộ cache (vẫn dedupe để an toàn)
          const seen = new Set<string>();
          return {
            ...newItems,
            items: newItems.items.filter((item) => {
              if (!item._id || seen.has(item._id)) return false;
              seen.add(item._id);
              return true;
            }),
          };
        }

        // Nếu gọi các trang tiếp theo, chỉ thêm những item chưa tồn tại và cập nhật item trùng _id
        const indexById = new Map<string, number>();
        currentCache.items.forEach((item, idx) => {
          if (item._id) indexById.set(item._id, idx);
        });

        for (const item of newItems.items) {
          if (!item._id) continue;
          const existingIdx = indexById.get(item._id);
          if (existingIdx !== undefined) {
            currentCache.items[existingIdx] = item;
          } else {
            indexById.set(item._id, currentCache.items.length);
            currentCache.items.push(item);
          }
        }

        // Cập nhật lại các thông tin phân trang
        currentCache.nextCursor = newItems.nextCursor;
        currentCache.hasNext = newItems.hasNext;
        currentCache.limit = newItems.limit;
      },

      // Bắt buộc gọi lại API khi cursor hoặc bộ lọc thay đổi
      forceRefetch({ currentArg, previousArg }) {
        return (
          currentArg?.cursor !== previousArg?.cursor ||
          currentArg?.type !== previousArg?.type ||
          currentArg?.isRead !== previousArg?.isRead
        );
      },

      providesTags: ["Notification"],
    }),
  }),
  overrideExisting: true,
});

export const { useGetNotificationsQuery } = notificationsApi;
