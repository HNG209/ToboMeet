// hooks/socket/useUserRoomSyncSocket.ts
import { useEffect, useRef } from "react";
import { useStore } from "react-redux";
import { useRouter, usePathname } from "expo-router";
import {
  ChannelResponse,
  RoomMemberResponse,
  RoomResponse,
} from "@tobomeet/shared/types";
import { RootState } from "../../lib/redux/store";
import { usersApi } from "../../lib/redux/api/usersApi";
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

interface UserRoomUpdatedPayload {
  type: string;
  roomId: string;
  channelId?: string;
  channelName?: string;
  name?: string;
  channel?: ChannelResponse;
  member?: RoomMemberResponse;
  addedUserId?: string;
  removedUserId?: string;
  leftUserId?: string;
  targetUserId?: string;
  userId?: string;
  newOwnerId?: string | null;
  previousOwnerId?: string;
  newRole?: "owner" | "admin" | "member";
  isPrivate?: boolean;
  addedToRoom?: boolean;
  deletedBy?: string;
  room?: RoomResponse;
}

/**
 * Lắng nghe đồng bộ toàn cục (global socket qua `user_${userId}`) trên Mobile:
 * - Tạo / Tham gia / Rời / Giải tán phòng
 * - Tạo / Xóa mềm / Đổi tên kênh
 * - Thêm / Xóa / Rời thành viên phòng hoặc kênh
 * Chỉ cập nhật cache khi cache tương ứng ĐÃ TỒN TẠI (không tạo cache mới khi chưa fetch lần nào).
 */
export function useUserRoomSyncSocket() {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const store = useStore<RootState>();

  const {
    addRoomToMyList,
    removeRoomFromMyList,
    addChannelToRoomCache,
    upsertChannelInRoomCache,
    removeChannelFromRoomCache,
    renameChannelInRoomCache,
    removeChannelMemberFromCache,
    removeMemberFromRoomCache,
    addMemberToRoomCache,
    updateMemberRoleInRoomCache,
    updateRoomDetailsCache,
    invalidateRoomIfCached,
  } = useRoomCacheManager();

  useEffect(() => {
    const getCurrentUserId = (): string | undefined => {
      return usersApi.endpoints.getMe.select(undefined)(store.getState())?.data
        ?.supabaseId;
    };

    const handleUserRoomSynced = (data: UserRoomSyncedPayload) => {
      if (!data?.room?._id) return;
      addRoomToMyList(data.room);
    };

    const handleUserRoomRemoved = (data: UserRoomRemovedPayload) => {
      const roomId = data?.roomId;
      if (!roomId) return;

      // 1. Dọn cache phòng khỏi danh sách ngay lập tức (chỉ khi đã có cache)
      removeRoomFromMyList(roomId);
      invalidateRoomIfCached(roomId);

      // 2. Nếu thiết bị này vẫn đang mở đúng phòng vừa rời / giải tán -> tự động thoát về Dashboard
      const currentPath = pathnameRef.current || "";
      if (currentPath.includes(`/room/${roomId}`)) {
        router.replace("/dashboard");
      }
    };

    const handleUserRoomUpdated = (data: UserRoomUpdatedPayload) => {
      if (!data?.type || !data?.roomId) return;
      const { roomId } = data;
      const currentUserId = getCurrentUserId();

      switch (data.type) {
        case "channel_created":
          if (data.channel) {
            addChannelToRoomCache(roomId, data.channel);
          }
          break;

        case "channel_deleted":
          if (data.channelId) {
            removeChannelFromRoomCache(roomId, data.channelId);
          }
          break;

        case "channel_renamed":
          if (data.channelId && data.name) {
            renameChannelInRoomCache(roomId, data.channelId, data.name);
          }
          break;

        case "channel_member_added":
          if (data.channel) {
            upsertChannelInRoomCache(roomId, data.channel);
          }
          if (data.addedToRoom && data.member) {
            addMemberToRoomCache(roomId, data.member);
          }
          break;

        case "channel_member_removed":
          if (data.channelId && data.targetUserId) {
            if (data.isPrivate && data.targetUserId === currentUserId) {
              removeChannelFromRoomCache(roomId, data.channelId);
            } else if (data.channel) {
              upsertChannelInRoomCache(roomId, data.channel);
            } else {
              removeChannelMemberFromCache(
                roomId,
                data.channelId,
                data.targetUserId,
                !!data.isPrivate,
                currentUserId,
              );
            }
          }
          break;

        case "channel_member_left":
          if (data.channelId && data.userId) {
            if (data.userId === currentUserId) {
              removeChannelFromRoomCache(roomId, data.channelId);
            } else if (data.channel) {
              upsertChannelInRoomCache(roomId, data.channel);
            } else {
              removeChannelMemberFromCache(
                roomId,
                data.channelId,
                data.userId,
                true,
                currentUserId,
              );
            }
          }
          break;

        case "member_added":
        case "member_joined":
          if (data.member) {
            addMemberToRoomCache(roomId, data.member);
          }
          break;

        case "member_removed":
          if (data.removedUserId) {
            if (data.removedUserId === currentUserId) {
              removeRoomFromMyList(roomId);
            } else {
              removeMemberFromRoomCache(roomId, data.removedUserId);
            }
          }
          break;

        case "member_left":
          if (data.leftUserId) {
            removeMemberFromRoomCache(roomId, data.leftUserId);
          }
          if (data.newOwnerId) {
            updateRoomDetailsCache(roomId, { ownerId: data.newOwnerId });
            updateMemberRoleInRoomCache(roomId, data.newOwnerId, "owner");
          }
          break;

        case "member_role_updated":
          if (data.channelId && data.channel) {
            upsertChannelInRoomCache(roomId, data.channel);
          } else if (data.targetUserId && data.newRole) {
            updateMemberRoleInRoomCache(roomId, data.targetUserId, data.newRole);
          } else {
            invalidateRoomIfCached(roomId);
          }
          break;

        case "room_renamed":
          if (data.name) {
            updateRoomDetailsCache(roomId, { name: data.name });
          }
          break;

        case "ownership_transferred":
          if (data.room) {
            updateRoomDetailsCache(roomId, data.room);
          } else if (data.newOwnerId) {
            updateRoomDetailsCache(roomId, { ownerId: data.newOwnerId });
          }
          if (data.previousOwnerId) {
            updateMemberRoleInRoomCache(roomId, data.previousOwnerId, "member");
          }
          if (data.newOwnerId) {
            updateMemberRoleInRoomCache(roomId, data.newOwnerId, "owner");
          }
          break;

        default:
          break;
      }
    };

    socket.on("user_room_synced", handleUserRoomSynced);
    socket.on("user_room_removed", handleUserRoomRemoved);
    socket.on("user_room_updated", handleUserRoomUpdated);

    return () => {
      socket.off("user_room_synced", handleUserRoomSynced);
      socket.off("user_room_removed", handleUserRoomRemoved);
      socket.off("user_room_updated", handleUserRoomUpdated);
    };
  }, [
    router,
    store,
    addRoomToMyList,
    removeRoomFromMyList,
    addChannelToRoomCache,
    upsertChannelInRoomCache,
    removeChannelFromRoomCache,
    renameChannelInRoomCache,
    removeChannelMemberFromCache,
    removeMemberFromRoomCache,
    addMemberToRoomCache,
    updateMemberRoleInRoomCache,
    updateRoomDetailsCache,
    invalidateRoomIfCached,
  ]);
}

