// hooks/socket/useUserProfileSyncSocket.ts
"use client";

import { useEffect } from "react";
import { useDispatch, useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import { usersApi } from "@/lib/redux/api/usersApi";
import { roomsApi } from "@/lib/redux/api/roomsApi";
import { createClient } from "@/lib/supabase/client";
import { AppDispatch, RootState } from "@/lib/redux/store";

export interface UserProfileUpdatedPayload {
  userId: string;
  displayName?: string;
  avatarUrl?: string;
  hasPassword?: boolean;
}

/**
 * Lắng nghe đồng bộ toàn cục (qua `user_${userId}`) khi người dùng cập nhật
 * thông tin cá nhân (tên hiển thị, ảnh đại diện, hoặc thiết lập mật khẩu) từ một thiết bị khác:
 * - Vá trực tiếp cache `getMe` (chỉ khi đã fetch, không refetch).
 * - Vá trực tiếp thông tin thành viên của chính user trong cache `getMyRooms` & `getRoomById` (nếu đã fetch).
 * - Nếu có `hasPassword: true`, tự động refresh Supabase session và thông báo UI Profile cập nhật ngay.
 */
export function useUserProfileSyncSocket() {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();

  useEffect(() => {
    const handleProfileUpdated = (data: UserProfileUpdatedPayload) => {
      if (!data?.userId) return;

      const state = store.getState();

      // 1. Vá cache `getMe` nếu đã từng fetch
      const meEntry = usersApi.endpoints.getMe.select(undefined)(state);
      if (meEntry?.status === "fulfilled" && meEntry.data) {
        if (data.displayName !== undefined || data.avatarUrl !== undefined) {
          dispatch(
            usersApi.util.updateQueryData("getMe", undefined, (draft) => {
              if (data.displayName !== undefined) {
                draft.displayName = data.displayName;
              }
              if (data.avatarUrl !== undefined) {
                draft.avatarUrl = data.avatarUrl;
              }
            }),
          );
        }
      }

      // 2. Vá thông tin của chính user trong cache danh sách phòng & chi tiết phòng (nếu đã fetch)
      if (data.displayName !== undefined || data.avatarUrl !== undefined) {
        const patchMember = (member: any) => {
          if (member?.userId !== data.userId) return;
          if (data.displayName !== undefined) {
            member.displayName = data.displayName;
          }
          if (data.avatarUrl !== undefined) {
            member.avatarUrl = data.avatarUrl;
          }
        };

        const myRoomsEntry = roomsApi.endpoints.getMyRooms.select(undefined)(state);
        if (myRoomsEntry?.status === "fulfilled" && Array.isArray(myRoomsEntry.data)) {
          dispatch(
            roomsApi.util.updateQueryData("getMyRooms", undefined, (draft) => {
              draft.forEach((room: any) => {
                if (Array.isArray(room.members)) {
                  room.members.forEach(patchMember);
                }
              });
            }),
          );
        }

        const queries = (state as any).api?.queries || {};
        Object.values(queries).forEach((q: any) => {
          if (
            q?.endpointName === "getRoomById" &&
            q?.status === "fulfilled" &&
            q?.originalArgs
          ) {
            dispatch(
              roomsApi.util.updateQueryData("getRoomById", q.originalArgs, (draft: any) => {
                if (Array.isArray(draft?.members)) {
                  draft.members.forEach(patchMember);
                }
              }),
            );
          }
        });
      }

      // 3. Nếu thiết bị khác vừa thiết lập mật khẩu -> làm mới session & báo cho EditProfileModal cập nhật
      if (data.hasPassword === true) {
        try {
          const supabase = createClient();
          supabase.auth.refreshSession().catch(() => {});
        } catch {}
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("user_profile_password_linked", {
              detail: { userId: data.userId },
            }),
          );
        }
      }
    };

    socket.on("user_profile_updated", handleProfileUpdated);
    return () => {
      socket.off("user_profile_updated", handleProfileUpdated);
    };
  }, [socket, dispatch, store]);
}

