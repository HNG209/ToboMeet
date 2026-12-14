// hooks/socket/useUserRoomSyncSocket.ts
"use client";

import { useEffect, useRef } from "react";
import { useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import { useRouter } from "@/i18n/navigation";
import {
  ChannelResponse,
  RoomMemberResponse,
  RoomResponse,
} from "@tobomeet/shared/types";
import { RootState } from "@/lib/redux/store";
import { usersApi } from "@/lib/redux/api/usersApi";
import { createClient } from "@/lib/supabase/client";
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
 * Lắng nghe đồng bộ toàn cục (global socket qua `user_${userId}`) các thao tác phòng & kênh:
 * - Tạo / Tham gia / Rời / Giải tán phòng
 * - Tạo / Xóa mềm / Đổi tên kênh
 * - Thêm / Xóa / Rời thành viên phòng hoặc kênh
 * - Đổi tên phòng / Chuyển quyền / Đổi vai trò
 * Hoạt động bất kể người dùng đang đứng ở trang nào (không cần join socket `room_${roomId}`).
 * Mọi thao tác cập nhật cache chỉ chạy khi cache tương ứng ĐÃ TỒN TẠI (đã fetch trước đó).
 */
export function useUserRoomSyncSocket() {
  const socket = useSocket();
  const router = useRouter();
  const store = useStore<RootState>();
  const currentUserIdRef = useRef<string | undefined>(undefined);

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
    // Lấy userId hiện tại từ Supabase session (làm fallback khi getMe chưa fetch)
    let cancelled = false;
    const supabase = createClient();
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (!cancelled && session?.user?.id) {
          currentUserIdRef.current = session.user.id;
        }
      })
      .catch(() => {});

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      currentUserIdRef.current = session?.user?.id;
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const getCurrentUserId = (): string | undefined => {
      const me = usersApi.endpoints.getMe.select(undefined)(store.getState())
        ?.data;
      return me?.supabaseId || currentUserIdRef.current;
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
    socket,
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

