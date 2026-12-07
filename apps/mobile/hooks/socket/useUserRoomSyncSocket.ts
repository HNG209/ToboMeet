// hooks/socket/useUserRoomSyncSocket.ts
import { useEffect, useRef } from "react";
import { useRouter, usePathname } from "expo-router";
import { RoomResponse } from "@tobomeet/shared/types";
import { socket } from "../../lib/socket";
import { useRoomCacheManager } from "../useRoomCacheManager";

interface UserRoomSyncedPayload {
  action: "created" | "joined";
  roomId: string;
  room: RoomResponse;
}

interface UserRoomRemovedPayload {
  roomId: string;
  reason: "left" | "disbanded";
  roomName?: string;
}

/**
 * Lắng nghe đồng bộ toàn cục (global socket) các thao tác phòng của chính người dùng
 * giữa các thiết bị trên Mobile: Tạo phòng, Tham gia phòng, Rời phòng, Giải tán phòng.
 * Hoạt động bất kể người dùng đang đứng ở màn hình nào.
 */
export function useUserRoomSyncSocket() {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const { addRoomToMyList, removeRoomFromMyList, invalidateRoom } =
    useRoomCacheManager();

  useEffect(() => {
    const handleUserRoomSynced = (data: UserRoomSyncedPayload) => {
      if (!data?.room?._id) return;
      addRoomToMyList(data.room);
    };

    const handleUserRoomRemoved = (data: UserRoomRemovedPayload) => {
      const roomId = data?.roomId;
      if (!roomId) return;

      // 1. Dọn cache phòng khỏi danh sách ngay lập tức
      removeRoomFromMyList(roomId);
      invalidateRoom(roomId);

      // 2. Nếu thiết bị này vẫn đang mở đúng phòng vừa rời / giải tán -> tự động thoát về Dashboard
      const currentPath = pathnameRef.current || "";
      if (currentPath.includes(`/room/${roomId}`)) {
        router.replace("/dashboard");
      }
    };

    socket.on("user_room_synced", handleUserRoomSynced);
    socket.on("user_room_removed", handleUserRoomRemoved);

    return () => {
      socket.off("user_room_synced", handleUserRoomSynced);
      socket.off("user_room_removed", handleUserRoomRemoved);
    };
  }, [router, addRoomToMyList, removeRoomFromMyList, invalidateRoom]);
}

