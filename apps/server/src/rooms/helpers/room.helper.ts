import { ChannelResponse, RoomResponse } from "@tobomeet/shared/types";
import { RoomMember } from "../schemas/room-member.schema";
import { RoomDocument } from "../schemas/room.schema";
import { Channel } from "../schemas/channel.schema";
import { getDisplayRole } from "./room-role.helper";

export function isChannelActive(channel: any): boolean {
  return Boolean(channel) && channel.isDeleted !== true;
}

export function findActiveChannel<T extends { _id?: any; isDeleted?: boolean }>(
  room: { channels?: T[] } | null | undefined,
  channelId: string,
): T | undefined {
  if (!room?.channels || !channelId) return undefined;
  return room.channels.find(
    (c) => c._id?.toString() === channelId.toString() && c.isDeleted !== true,
  );
}

/**
 * Lấy danh sách tất cả userId đang active trong phòng (bao gồm owner)
 */
export function getActiveRoomMemberUserIds(
  room: { ownerId?: string; members?: RoomMember[] } | null | undefined,
): string[] {
  if (!room) return [];
  const ids = new Set<string>();
  if (room.ownerId) ids.add(room.ownerId);
  for (const m of room.members || []) {
    if (m.userId && m.status !== "removed" && m.status !== "left") {
      ids.add(m.userId);
    }
  }
  return Array.from(ids);
}

/**
 * Lấy danh sách userId có quyền thấy kênh (dùng để broadcast socket qua user_${userId}):
 * - Kênh công khai: toàn bộ thành viên active trong phòng (bao gồm owner)
 * - Kênh riêng tư: owner + các thành viên trong channel.members còn active trong phòng
 */
export function getChannelRecipientUserIds(
  room: { ownerId?: string; members?: RoomMember[] } | null | undefined,
  channel: Pick<Channel, "isPrivate" | "members"> | null | undefined,
): string[] {
  if (!room || !channel) return [];
  const activeRoomIds = new Set(getActiveRoomMemberUserIds(room));
  if (!channel.isPrivate) {
    return Array.from(activeRoomIds);
  }
  const ids = new Set<string>();
  if (room.ownerId) ids.add(room.ownerId);
  for (const cm of channel.members || []) {
    if (cm.userId && activeRoomIds.has(cm.userId)) {
      ids.add(cm.userId);
    }
  }
  return Array.from(ids);
}

/**
 * Map 1 channel subdocument sang ChannelResponse (giống format trong mapToRoomResponse)
 */
export function mapChannelToResponse(
  room: RoomDocument | any,
  channel: any,
): ChannelResponse {
  const plainRoom = room.toObject?.() ?? room;
  const plainChannel = channel.toObject?.() ?? channel;

  const safeCreatedAt = (() => {
    const val = plainChannel.createdAt;
    if (!val) return new Date().toISOString();
    const d = val instanceof Date ? val : new Date(val);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  })();

  if (plainChannel.isPrivate) {
    return {
      _id: plainChannel._id?.toString() ?? "",
      name: plainChannel.name ?? "",
      isPrivate: true,
      members: (plainChannel.members ?? []).map((m: any) => ({
        userId: m.userId,
        role: m.role ?? "member",
      })),
      createdAt: safeCreatedAt,
    };
  }

  const activeRoomMembers =
    plainRoom.members?.filter(
      (member: RoomMember) =>
        member.status !== "removed" && member.status !== "left",
    ) ?? [];

  const memberRoles = new Map(
    (plainChannel.members ?? []).map((member: any) => [
      member.userId,
      member.role,
    ]),
  );

  return {
    _id: plainChannel._id?.toString() ?? "",
    name: plainChannel.name ?? "",
    isPrivate: false,
    members: activeRoomMembers.map((member: RoomMember) => ({
      userId: member.userId,
      role: (memberRoles.get(member.userId) as "admin" | "member") ?? "member",
    })),
    createdAt: safeCreatedAt,
  };
}

/**
 * Map room document to RoomResponse.
 * @param room - The room document.
 * @param forUserId - Optional: filter channels visible to this user only.
 *                   Owner luôn thấy tất cả kênh (chưa bị xóa mềm).
 */
export function mapToRoomResponse(
  room: RoomDocument,
  forUserId?: string,
): RoomResponse {
  const plainRoom = room.toObject?.() ?? room;

  const safeToIsoString = (value: unknown): string => {
    if (!value) return new Date().toISOString();

    const date = value instanceof Date ? value : new Date(value as string);

    return isNaN(date.getTime())
      ? new Date().toISOString()
      : date.toISOString();
  };

  const activeRoomMembers =
    plainRoom.members
      ?.filter(
        (member: RoomMember) =>
          member.status !== "removed" && member.status !== "left",
      )
      .map((member: RoomMember) => {
        // Đảm bảo DUY NHẤT room.ownerId mang role 'owner'
        const isActualOwner = member.userId === plainRoom.ownerId;
        const effectiveRole = isActualOwner
          ? "owner"
          : member.role === "owner"
            ? "member"
            : (member.role ?? "member");

        return {
          userId: member.userId,
          role: effectiveRole,
          displayRole: getDisplayRole(effectiveRole),
          joinedAt: safeToIsoString(member.joinedAt),
          supabaseId: member.userId,
        };
      }) ?? [];

  const isOwner = forUserId && plainRoom.ownerId === forUserId;

  // Filter channels visible to the requesting user (luôn bỏ qua kênh đã xóa mềm)
  const filteredChannels =
    plainRoom.channels?.filter((channel: any) => {
      if (channel.isDeleted === true) return false;

      // Owner luôn thấy tất cả kênh đang hoạt động
      if (!forUserId || isOwner) return true;

      if (channel.isPrivate) {
        // Private: user phải có trong members[]
        return channel.members?.some((m: any) => m.userId === forUserId);
      } else {
        // Public: kênh công khai hiển thị cho mọi thành viên trong phòng
        return true;
      }
    }) ?? [];

  return {
    _id: plainRoom._id?.toString() ?? "",
    name: plainRoom.name ?? "",
    code: plainRoom.code ?? "",
    ownerId: plainRoom.ownerId ?? "",
    channels:
      filteredChannels.map((channel: any) => {
        if (channel.isPrivate) {
          return {
            ...channel,
            _id: channel._id?.toString() ?? "",
            members: channel.members ?? [],
          };
        }

        const memberRoles = new Map(
          (channel.members ?? []).map((member: any) => [
            member.userId,
            member.role,
          ]),
        );

        return {
          ...channel,
          _id: channel._id?.toString() ?? "",
          members: activeRoomMembers.map((member) => ({
            userId: member.userId,
            role: memberRoles.get(member.userId) ?? "member",
          })),
        };
      }) ?? [],
    members: activeRoomMembers,
    createdAt: safeToIsoString(plainRoom.createdAt),
    updatedAt: safeToIsoString(plainRoom.updatedAt),
  };
}
