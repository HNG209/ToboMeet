// components/providers/GlobalSocketListeners.tsx
"use client";

import { useNotificationSocketEvents } from "../hooks/socket/useNotificationSocketEvents";
import { useForceLogoutSocket } from "../hooks/socket/useForceLogoutSocket";
import { useUserRoomSyncSocket } from "../hooks/socket/useUserRoomSyncSocket";
import { useCalendarSocketEvents } from "../hooks/socket/useCalendarSocketEvents";
import { useDirectChatSyncSocket } from "../hooks/socket/useDirectChatSyncSocket";
import { useNewsFeedSyncSocket } from "../hooks/socket/useNewsFeedSyncSocket";
import { useChannelFilesSyncSocket } from "../hooks/socket/useChannelFilesSyncSocket";
import { useAssignmentsSyncSocket } from "../hooks/socket/useAssignmentsSyncSocket";
import { useUserProfileSyncSocket } from "../hooks/socket/useUserProfileSyncSocket";

// Lắng nghe các sự kiện toàn cục (tất cả mọi trang)
export function GlobalSocketListeners() {
  // Đăng ký toàn bộ các module lắng nghe sự kiện tại đây
  useNotificationSocketEvents();
  useForceLogoutSocket(); // Xử lý khi bị đăng xuất từ thiết bị khác
  useUserRoomSyncSocket(); // Đồng bộ tạo / tham gia / rời / giải tán phòng giữa các thiết bị
  useCalendarSocketEvents(); // Đồng bộ toàn bộ thao tác lịch giữa các thiết bị (toàn cục)
  useDirectChatSyncSocket(); // Đồng bộ tạo cuộc trò chuyện / tin nhắn / đã đọc giữa các thiết bị
  useNewsFeedSyncSocket(); // Đồng bộ bài viết / bình luận / cảm xúc toàn cục (kể cả khi ngoài phòng)
  useChannelFilesSyncSocket(); // Đồng bộ tệp kênh (upload, đổi tên, xóa, ghim) toàn cục (kể cả khi ngoài phòng)
  useAssignmentsSyncSocket(); // Đồng bộ bài tập / bài nộp / chấm điểm / bình luận toàn cục (kể cả khi ngoài phòng)
  useUserProfileSyncSocket(); // Đồng bộ cập nhật tên hiển thị / avatar / mật khẩu giữa các thiết bị

  return null; // Component này không render UI
}
