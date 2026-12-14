import { useCallback } from "react";
import { useDispatch, useStore } from "react-redux";
import { AppDispatch, RootState } from "../lib/redux/store";
import { roomsApi } from "../lib/redux/api/roomsApi";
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
   * Quy tắc: chỉ cập nhật khi ĐÃ CÓ CACHE, không tạo cache mới khi chưa fetch lần nào.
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

  const upsertChannelInRoomCache = useCallback(
    (roomId: string, channel: ChannelResponse) => {
      addChannelToRoomCache(roomId, channel);
    },
    [addChannelToRoomCache],
  );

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

  const updateMemberRoleInRoomCache = useCallback(
    (
      roomId: string,
      targetUserId: string,
      newRole: "owner" | "admin" | "member",
    ) => {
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

  const updateRoomDetailsCache = useCallback(
    (roomId: string, updateData: Partial<RoomResponse>) => {
      if (!roomId || !updateData) return;
      patchRoomCachesIfExists(roomId, (roomDraft) => {
        Object.assign(roomDraft, updateData);
      });
    },
    [patchRoomCachesIfExists],
  );

  const invalidateRoomListIfCached = useCallback(() => {
    if (hasMyRoomsCache()) {
      dispatch(roomsApi.util.invalidateTags(["Room"]));
    }
  }, [dispatch, hasMyRoomsCache]);

  const invalidateRoomIfCached = useCallback(
    (roomId: string) => {
      if (hasRoomByIdCache(roomId) || hasRoomMembersCache(roomId)) {
        dispatch(roomsApi.util.invalidateTags([{ type: "Room", id: roomId }]));
      }
    },
    [dispatch, hasRoomByIdCache, hasRoomMembersCache],
  );

  const invalidateRoomList = useCallback(() => {
    dispatch(roomsApi.util.invalidateTags(["Room"]));
  }, [dispatch]);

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
