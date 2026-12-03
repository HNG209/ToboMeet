import { useState, useEffect, useCallback, useRef } from "react";
import { useDispatch } from "react-redux";
import { useNotificationCacheManager } from "./useNotificationCacheManager";
import {
  notificationsApi,
  useGetNotificationsQuery,
} from "../lib/redux/api/notificationsApi";
import { AppDispatch } from "../lib/redux/store";
import { socket } from "../lib/socket";

interface UseNotificationsOptions {
  limit?: number;
  type?: string;
  isRead?: boolean | string;
  skip?: boolean;
}

// Hook nhận thông báo và xử lý phân trang
export function useNotifications({
  limit = 20,
  type,
  isRead,
  skip,
}: UseNotificationsOptions = {}) {
  const dispatch = useDispatch<AppDispatch>();
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const { markNotificationsAsReadInCache } = useNotificationCacheManager();

  // ID thông báo chưa đọc
  const unreadIdsRef = useRef<Set<string>>(new Set());

  // Tự động reset cursor mỗi khi các tham số lọc thay đổi
  useEffect(() => {
    setCursor(undefined);
  }, [type, isRead]);

  // Gọi RTK Query với cursor hiện tại và các tham số lọc
  const queryResult = useGetNotificationsQuery(
    {
      cursor,
      limit,
      type,
      isRead,
    },
    { skip: skip },
  );

  const { data, isFetching } = queryResult;
  const notifications = data?.items || [];

  // Gom Id thông báo chưa đọc
  useEffect(() => {
    if (!skip && notifications.length > 0) {
      notifications.forEach((notif) => {
        if (!notif.isRead) {
          unreadIdsRef.current.add(notif._id);
        }
      });
    }
  }, [skip, notifications]);

  // Xả sự kiện và cập nhật cache khi đóng drawer
  useEffect(() => {
    // Nếu skip == true (drawer bị đóng) và có ID trong túi
    if (skip && unreadIdsRef.current.size > 0) {
      const idsToMark = Array.from(unreadIdsRef.current);

      socket.emit("mark_notifications_read", idsToMark);
      markNotificationsAsReadInCache(idsToMark, type, isRead);

      unreadIdsRef.current.clear();
    }
  }, [skip, markNotificationsAsReadInCache, type, isRead]);

  // Hàm gọi trang tiếp theo (Load More)
  const loadMore = useCallback(() => {
    if (data?.hasNext && data?.nextCursor && !isFetching) {
      setCursor(data.nextCursor);
    }
  }, [data?.hasNext, data?.nextCursor, isFetching]);

  // Hàm làm mới danh sách (Pull to refresh) — luôn fetch từ trang đầu (cursor: undefined)
  const refresh = useCallback(async () => {
    setCursor(undefined);
    try {
      await dispatch(
        notificationsApi.endpoints.getNotifications.initiate(
          { cursor: undefined, limit, type, isRead },
          { forceRefetch: true },
        ),
      ).unwrap();
    } catch {
      // ignore refresh error
    }
  }, [dispatch, limit, type, isRead]);

  return {
    ...queryResult, // Trả về tất cả các cờ như isLoading, isFetching, isError,...
    notifications,
    hasNext: data?.hasNext || false,
    nextCursor: data?.nextCursor || null,
    loadMore,
    refresh,
  };
}
