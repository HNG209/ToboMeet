// hooks/socket/useUserRoomSyncSocket.ts
"use client";

import { useEffect } from "react";
import { useSocket } from "@/hooks/useSocket";
import { useRouter } from "@/i18n/navigation";
import { RoomResponse } from "@tobomeet/shared/types";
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
 * giữa các thiết bị: Tạo phòng, Tham gia phòng, Rời phòng, Giải tán phòng.
 * Hoạt động bất kể người dùng đang đứng ở trang nào.
 */
export function useUserRoomSyncSocket() {
  const socket = useSocket();
  const router = useRouter();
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

      // 2. Dọn dẹp storage và đóng cửa sổ meeting (nếu có)
      if (typeof window !== "undefined") {
        localStorage.removeItem(`active_meeting_${roomId}`);
        window.dispatchEvent(
          new CustomEvent("FORCE_CLOSE_MEETING_WINDOW", {
            detail: roomId,
          }),
        );

        const livePath = window.location.pathname;
        const isCurrentlyInRoom = livePath.includes(`/room/${roomId}`);

        // 3. Nếu thiết bị này vẫn đang mở đúng phòng vừa rời / giải tán -> tự động thoát ra Dashboard
        if (isCurrentlyInRoom) {
          const inHomeShell =
            /^\/(vi|en)\/(dashboard|calendar|chat|room\/(?!join))/.test(
              livePath,
            );

          if (inHomeShell) {
            window.dispatchEvent(
              new CustomEvent("select-room", {
                detail: { roomId: null },
              }),
            );
          } else {
            router.replace("/dashboard");
          }
        }
      }
    };

    socket.on("user_room_synced", handleUserRoomSynced);
    socket.on("user_room_removed", handleUserRoomRemoved);

    return () => {
      socket.off("user_room_synced", handleUserRoomSynced);
      socket.off("user_room_removed", handleUserRoomRemoved);
    };
  }, [socket, router, addRoomToMyList, removeRoomFromMyList, invalidateRoom]);
}

