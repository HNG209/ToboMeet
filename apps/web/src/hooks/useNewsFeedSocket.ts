/**
 * @deprecated Đã được thay thế bởi `useNewsFeedSyncSocket` trong `GlobalSocketListeners.tsx`
 * để đồng bộ toàn cục qua `user_${userId}` (kể cả khi người dùng ở ngoài phòng) và không refetch API.
 */
export function useNewsFeedSocket(
  _roomId: string,
  _channelId: string,
  _currentUserId?: string,
) {}
