import { useCallback } from "react";
import { useDispatch, useStore } from "react-redux";
import { roomsApi } from "@/lib/redux/api/roomsApi";
import { AppDispatch, RootState } from "@/lib/redux/store";
import {
  ChannelResponse,
  RoomMemberResponse,
  RoomResponse,
} from "@tobomeet/shared/types";

export function useRoomCacheManager() {
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();

  /**
   * Kiểm tra xem cache tương ứng đã từng được fetch thành công hay chưa.
   * Quy tắc bắt buộc: chỉ cập nhật khi ĐÃ CÓ CACHE, không tạo cache mới khi chưa fetch lần nào.
   */
  const hasMyRoomsCache = useCallback(() => {
    const entry = roomsApi.endpoints.getMyRooms.select(undefined)(
      store.getState(),
    );
    return entry?.status === "fulfilled" && Array.isArray(entry.data);
  }, [store]);

  const hasRoomByIdCache = useCallback(
    (roomId: string) => {
      if (!roomId) return false;
      const entry = roomsApi.endpoints.getRoomById.select(roomId)(
        store.getState(),
      );
      return entry?.status === "fulfilled" && Boolean(entry.data);
    },
    [store],
  );

  const hasRoomMembersCache = useCallback(
    (roomId: string) => {
      if (!roomId) return false;
      const entry = roomsApi.endpoints.getRoomMembers.select(roomId)(
        store.getState(),
      );
      return entry?.status === "fulfilled" && Array.isArray(entry.data);
    },
    [store],
  );

  /**
   * Helper nội bộ: áp dụng mutation lên 1 object Room (cả trong getMyRooms lẫn getRoomById nếu đã có cache)
   */
  const patchRoomCachesIfExists = useCallback(
    (roomId: string, updater: (roomDraft: RoomResponse) => void) => {
      if (!roomId) return;

      if (hasMyRoomsCache()) {
        dispatch(
          roomsApi.util.updateQueryData("getMyRooms", undefined, (draft) => {
            const target = draft.find((room) => room._id === roomId);
            if (target) {
              updater(target);
            }
          }),
        );
      }

      if (hasRoomByIdCache(roomId)) {
        dispatch(
          roomsApi.util.updateQueryData("getRoomById", roomId, (draft) => {
            updater(draft);
          }),
        );
      }
    },
    [dispatch, hasMyRoomsCache, hasRoomByIdCache],
  );

  /**
   * Thêm hoặc cập nhật một phòng trong danh sách phòng của tôi (getMyRooms)
   * Chỉ cập nhật khi cache tương ứng đã tồn tại.
   */
  const addRoomToMyList = useCallback(
    (newRoom: RoomResponse) => {
      if (!newRoom?._id) return;

      if (hasMyRoomsCache()) {
        dispatch(
          roomsApi.util.updateQueryData("getMyRooms", undefined, (draft) => {
            const existingIndex = draft.findIndex(
              (room: any) => room._id === newRoom._id,
            );
            if (existingIndex !== -1) {
              draft[existingIndex] = newRoom;
            } else {
              draft.unshift(newRoom);
            }
          }),
        );
      }

      if (hasRoomByIdCache(newRoom._id)) {
        dispatch(
          roomsApi.util.updateQueryData(
            "getRoomById",
            newRoom._id,
            () => newRoom,
          ),
        );
      }
    },
    [dispatch, hasMyRoomsCache, hasRoomByIdCache],
  );

  /**
   * Xóa một phòng khỏi danh sách phòng của tôi (getMyRooms) — chỉ khi đã có cache
   */
  const removeRoomFromMyList = useCallback(
    (roomId: string) => {
      if (!roomId || !hasMyRoomsCache()) return;
      dispatch(
        roomsApi.util.updateQueryData("getMyRooms", undefined, (draft) => {
          return draft.filter((room: any) => room._id !== roomId);
        }),
      );
    },
    [dispatch, hasMyRoomsCache],
  );

  /**
   * Thêm kênh mới vào cache phòng (getMyRooms & getRoomById) — chỉ khi đã có cache
   */
  const addChannelToRoomCache = useCallback(
    (roomId: string, newChannel: ChannelResponse) => {
      if (!roomId || !newChannel?._id) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        if (!Array.isArray(roomDraft.channels)) {
          roomDraft.channels = [];
        }
        const existingIdx = roomDraft.channels.findIndex(
          (c) => c._id === newChannel._id,
        );
        if (existingIdx !== -1) {
          roomDraft.channels[existingIdx] = newChannel;
        } else {
          roomDraft.channels.push(newChannel);
        }
      });
    },
    [patchRoomCachesIfExists],
  );

  /**
   * Cập nhật hoặc chèn (upsert) 1 kênh vào cache phòng (dùng khi thêm thành viên vào kênh riêng tư / đổi role kênh)
   */
  const upsertChannelInRoomCache = useCallback(
    (roomId: string, channel: ChannelResponse) => {
      addChannelToRoomCache(roomId, channel);
    },
    [addChannelToRoomCache],
  );

  /**
   * Xóa kênh khỏi cache phòng (khi chủ phòng xóa mềm kênh hoặc user bị xóa / rời kênh riêng tư)
   */
  const removeChannelFromRoomCache = useCallback(
    (roomId: string, channelId: string) => {
      if (!roomId || !channelId) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        if (!Array.isArray(roomDraft.channels)) return;
        roomDraft.channels = roomDraft.channels.filter(
          (c) => c._id !== channelId,
        );
      });
    },
    [patchRoomCachesIfExists],
  );

  /**
   * Đổi tên kênh trong cache phòng (chỉ khi đã có cache)
   */
  const renameChannelInRoomCache = useCallback(
    (roomId: string, channelId: string, newName: string) => {
      if (!roomId || !channelId || !newName) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        const ch = roomDraft.channels?.find((c) => c._id === channelId);
        if (ch) {
          ch.name = newName;
        }
      });
    },
    [patchRoomCachesIfExists],
  );

  /**
   * Xóa thành viên khỏi một kênh trong cache phòng (chỉ khi đã có cache)
   */
  const removeChannelMemberFromCache = useCallback(
    (
      roomId: string,
      channelId: string,
      targetUserId: string,
      isPrivate: boolean,
      currentUserId?: string,
    ) => {
      if (!roomId || !channelId || !targetUserId) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        if (!Array.isArray(roomDraft.channels)) return;
        // Nếu chính user hiện tại bị xóa khỏi kênh riêng tư -> ẩn kênh khỏi danh sách
        if (isPrivate && currentUserId && targetUserId === currentUserId) {
          roomDraft.channels = roomDraft.channels.filter(
            (c) => c._id !== channelId,
          );
          return;
        }
        const ch = roomDraft.channels.find((c) => c._id === channelId);
        if (ch && Array.isArray(ch.members)) {
          ch.members = ch.members.filter((m) => m.userId !== targetUserId);
        }
      });
    },
    [patchRoomCachesIfExists],
  );

  /**
   * Xóa một thành viên khỏi danh sách thành viên của phòng (getRoomMembers, getRoomById, getMyRooms)
   * Chỉ cập nhật từng cache nếu cache đó đã tồn tại.
   */
  const removeMemberFromRoomCache = useCallback(
    (roomId: string, userId: string) => {
      if (!roomId || !userId) return;

      if (hasRoomMembersCache(roomId)) {
        dispatch(
          roomsApi.util.updateQueryData("getRoomMembers", roomId, (draft) => {
            return draft.filter((member) => member.userId !== userId);
          }),
        );
      }

      patchRoomCachesIfExists(roomId, (roomDraft) => {
        if (Array.isArray(roomDraft.members)) {
          roomDraft.members = roomDraft.members.filter(
            (m) => m.userId !== userId,
          );
        }
        if (Array.isArray(roomDraft.channels)) {
          roomDraft.channels.forEach((ch) => {
            if (Array.isArray(ch.members)) {
              ch.members = ch.members.filter((cm) => cm.userId !== userId);
            }
          });
        }
      });
    },
    [dispatch, hasRoomMembersCache, patchRoomCachesIfExists],
  );

  /**
   * Thêm một thành viên mới vào cache phòng (getRoomMembers, getRoomById, getMyRooms)
   * Chỉ cập nhật từng cache nếu cache đó đã tồn tại (không tạo cache mới khi chưa fetch lần nào).
   */
  const addMemberToRoomCache = useCallback(
    (roomId: string, newMember: RoomMemberResponse | any) => {
      if (!roomId || !newMember?.userId) return;

      if (hasRoomMembersCache(roomId)) {
        dispatch(
          roomsApi.util.updateQueryData("getRoomMembers", roomId, (draft) => {
            const isExists = draft.some((m) => m.userId === newMember.userId);
            if (!isExists) {
              draft.push(newMember);
            }
          }),
        );
      }

      patchRoomCachesIfExists(roomId, (roomDraft) => {
        if (!Array.isArray(roomDraft.members)) {
          roomDraft.members = [];
        }
        const existsInRoom = roomDraft.members.some(
          (m) => m.userId === newMember.userId,
        );
        if (!existsInRoom) {
          roomDraft.members.push({
            userId: newMember.userId,
            role: newMember.role || "member",
            joinedAt: newMember.joinedAt || new Date().toISOString(),
            supabaseId: newMember.supabaseId || newMember.userId,
            displayName: newMember.displayName,
            avatarUrl: newMember.avatarUrl,
            email: newMember.email,
          });
        }

        // Kênh công khai kế thừa danh sách thành viên phòng
        if (Array.isArray(roomDraft.channels)) {
          roomDraft.channels.forEach((ch) => {
            if (!ch.isPrivate) {
              if (!Array.isArray(ch.members)) ch.members = [];
              if (!ch.members.some((cm) => cm.userId === newMember.userId)) {
                ch.members.push({
                  userId: newMember.userId,
                  role: "member",
                });
              }
            }
          });
        }
      });
    },
    [dispatch, hasRoomMembersCache, patchRoomCachesIfExists],
  );

  /**
   * Cập nhật vai trò thành viên trong cache phòng (chỉ khi đã có cache)
   */
  const updateMemberRoleInRoomCache = useCallback(
    (roomId: string, targetUserId: string, newRole: "owner" | "admin" | "member") => {
      if (!roomId || !targetUserId) return;

      if (hasRoomMembersCache(roomId)) {
        dispatch(
          roomsApi.util.updateQueryData("getRoomMembers", roomId, (draft) => {
            const target = draft.find((m) => m.userId === targetUserId);
            if (target) {
              target.role = newRole;
            }
          }),
        );
      }

      patchRoomCachesIfExists(roomId, (roomDraft) => {
        const target = roomDraft.members?.find(
          (m) => m.userId === targetUserId,
        );
        if (target) {
          target.role = newRole;
        }
      });
    },
    [dispatch, hasRoomMembersCache, patchRoomCachesIfExists],
  );

  /**
   * Cập nhật thông tin chi tiết của một phòng cụ thể (chỉ khi đã có cache)
   */
  const updateRoomDetailsCache = useCallback(
    (roomId: string, updateData: Partial<RoomResponse>) => {
      if (!roomId || !updateData) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        Object.assign(roomDraft, updateData);
      });
    },
    [patchRoomCachesIfExists],
  );

  /**
   * Chỉ invalidate danh sách phòng nếu đã có cache getMyRooms
   */
  const invalidateRoomListIfCached = useCallback(() => {
    if (hasMyRoomsCache()) {
      dispatch(roomsApi.util.invalidateTags(["Room"]));
    }
  }, [dispatch, hasMyRoomsCache]);

  /**
   * Chỉ invalidate chi tiết phòng nếu đã có cache getRoomById hoặc getRoomMembers
   */
  const invalidateRoomIfCached = useCallback(
    (roomId: string) => {
      if (hasRoomByIdCache(roomId) || hasRoomMembersCache(roomId)) {
        dispatch(roomsApi.util.invalidateTags([{ type: "Room", id: roomId }]));
      }
    },
    [dispatch, hasRoomByIdCache, hasRoomMembersCache],
  );

  /**
   * Ép RTK Query gọi lại API để làm mới toàn bộ danh sách phòng
   */
  const invalidateRoomList = useCallback(() => {
    dispatch(roomsApi.util.invalidateTags(["Room"]));
  }, [dispatch]);

  /**
   * Làm mới dữ liệu của một phòng cụ thể (kèm thành viên, kênh thuộc phòng đó)
   */
  const invalidateRoom = useCallback(
    (roomId: string) => {
      dispatch(roomsApi.util.invalidateTags([{ type: "Room", id: roomId }]));
    },
    [dispatch],
  );

  return {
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
    invalidateRoomListIfCached,
    invalidateRoomIfCached,
    invalidateRoomList,
    invalidateRoom,
  };
}
