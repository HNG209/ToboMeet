// hooks/socket/useRoomUpdateListener.ts
import { useEffect, useRef } from "react";
import { Alert } from "react-native";
import { useRoomCacheManager } from "../useRoomCacheManager";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { socket } from "../../lib/socket";
import { toast } from "../../lib/toast";
import { useDispatch } from "react-redux";
import { AppDispatch } from "../../lib/redux/store";
import { channelFilesApi } from "../../lib/redux/api/channelFilesApi";
import { assignmentsApi } from "../../lib/redux/api/assignmentsApi";

interface UseRoomUpdateListenerOptions {
  onUserLeftChannel?: (channelId: string) => void;
  onChannelDeleted?: (channelId: string, channelName?: string, deletedBy?: string) => void;
}

export function useRoomUpdateListener(
  roomId: string,
  userId?: string,
  options?: UseRoomUpdateListenerOptions,
) {
  const router = useRouter();
  const { t } = useTranslation();

  const {
    removeMemberFromRoomCache,
    addMemberToRoomCache,
    updateRoomDetailsCache,
    invalidateRoomList,
    invalidateRoom,
  } = useRoomCacheManager();
  const dispatch = useDispatch<AppDispatch>();
  const onUserLeftChannelRef = useRef(options?.onUserLeftChannel);
  const onChannelDeletedRef = useRef(options?.onChannelDeleted);
  onUserLeftChannelRef.current = options?.onUserLeftChannel;
  onChannelDeletedRef.current = options?.onChannelDeleted;

  useEffect(() => {
    if (!roomId || !userId) return;

    // Đảm bảo kết nối socket
    if (!socket.connected) {
      socket.connect();
    }

    const joinRoomSocket = () => {
      socket.emit("join_room", roomId);
    };

    if (socket.connected) joinRoomSocket();
    socket.on("connect", joinRoomSocket);

    const handleUserRoomUiEffects = (data: {
      type: string;
      roomId: string;
      removedUserId?: string;
      roomName?: string;
      room?: { name: string };
      member?: { displayName?: string };
      newOwnerId?: string;
      previousOwnerId?: string;
      targetUserId?: string;
      userId?: string;
      channelId?: string;
      channelName?: string;
      deletedBy?: string;
    }) => {
      if (!data || !data.type || data.roomId !== roomId) return;

      switch (data.type) {
        case "channel_deleted":
          if (data.channelId && onChannelDeletedRef.current) {
            onChannelDeletedRef.current(
              data.channelId,
              data.channelName,
              data.deletedBy,
            );
          }
          break;

        case "member_removed":
          if (data.removedUserId === userId) {
            const title = t("common.notification", { defaultValue: "Thông báo" });
            const roomName = data.roomName || data.room?.name || "phòng họp";
            const message = t("room.you_were_removed", {
              roomName,
              defaultValue: `Bạn đã bị xóa khỏi ${roomName}.`,
            });
            Alert.alert(title, message);
            router.replace("/dashboard");
          }
          break;

        case "member_joined":
          if (data.member?.displayName) {
            toast.success(`${data.member.displayName} vừa tham gia phòng`);
          }
          break;

        case "ownership_transferred":
          if (data.newOwnerId === userId) {
            Alert.alert(
              t("common.notification", { defaultValue: "Thông báo" }),
              t("room.toast_transfer_new_owner", {
                role: "Leader",
                defaultValue: "🎉 Bạn đã trở thành Quản lý / Trưởng nhóm mới của phòng!",
              }),
            );
          } else if (data.previousOwnerId !== userId) {
            toast.info(
              t("room.toast_transfer_info", {
                defaultValue: "Quyền quản lý phòng vừa được chuyển giao.",
              }),
            );
          }
          break;

        case "channel_member_removed":
          if (data.targetUserId === userId) {
            toast.info(
              t("room.toast_remove_from_private_channel_warning", {
                defaultValue: "Bạn không còn quyền truy cập kênh riêng tư này.",
              }),
            );
          }
          break;

        case "channel_member_left":
          if (data.userId === userId) {
            if (onUserLeftChannelRef.current && data.channelId) {
              onUserLeftChannelRef.current(data.channelId);
            }
            toast.success("Bạn đã rời khỏi kênh thành công.");
          }
          break;

        default:
          break;
      }
    };

    const handleRoomUpdated = (data: {
      type: string;
      roomId: string;
      removedUserId?: string;
      roomName?: string;
      name?: string;
      room?: { name: string };
      leftUserId?: string;
      member?: { displayName: string };
      newOwnerId?: string;
      previousOwnerId?: string;
      targetUserId?: string;
      userId?: string;
      channelId?: string;
    }) => {
      if (!data || !data.type) return;

      switch (data.type) {
        case "room_renamed":
          if (data.name) {
            updateRoomDetailsCache(data.roomId, { name: data.name });
          }
          invalidateRoomList();
          break;

        case "channel_renamed":
          invalidateRoom(data.roomId);
          invalidateRoomList();
          break;


        case "member_removed":
          // Xóa thành viên khỏi danh sách hiển thị
          if (data.removedUserId) {
            removeMemberFromRoomCache(data.roomId, data.removedUserId);
          }
          if (data.removedUserId === userId) {
            const title = t("common.notification", { defaultValue: "Thông báo" });
            const roomName = data.roomName || data.room?.name || "phòng họp";
            const message = t("room.you_were_removed", {
              roomName,
              defaultValue: `Bạn đã bị xóa khỏi ${roomName}.`,
            });
            Alert.alert(title, message);
            router.replace("/dashboard");
          }
          break;

        case "member_left":
          // Cập nhật realtime khi có thành viên chủ động rời phòng
          if (data.leftUserId) {
            removeMemberFromRoomCache(data.roomId, data.leftUserId);
          }
          invalidateRoom(roomId);
          invalidateRoomList();
          break;

        case "member_joined":
          // Thêm người dùng mới vào cache để Sidebar hiển thị lập tức
          if (data.member) {
            addMemberToRoomCache(data.roomId, data.member);
            toast.success(`${data.member.displayName} vừa tham gia phòng`);
          }
          break;

        case "ownership_transferred":
          invalidateRoomList();
          invalidateRoom(roomId);
          if (data.newOwnerId === userId) {
            Alert.alert(
              t("common.notification", { defaultValue: "Thông báo" }),
              t("room.toast_transfer_new_owner", {
                role: "Leader",
                defaultValue: "🎉 Bạn đã trở thành Quản lý / Trưởng nhóm mới của phòng!",
              }),
            );
          } else if (data.previousOwnerId !== userId) {
            toast.info(
              t("room.toast_transfer_info", {
                defaultValue: "Quyền quản lý phòng vừa được chuyển giao.",
              }),
            );
          }
          break;

        case "member_role_updated":
          invalidateRoomList();
          invalidateRoom(roomId);
          break;

        case "channel_member_removed":
          invalidateRoomList();
          invalidateRoom(roomId);
          if (data.targetUserId === userId) {
            toast.info(
              t("room.toast_remove_from_private_channel_warning", {
                defaultValue: "Bạn không còn quyền truy cập kênh riêng tư này.",
              }),
            );
          }
          break;

        case "channel_member_left":
          invalidateRoomList();
          invalidateRoom(roomId);

          if (data.userId === userId) {
            if (options?.onUserLeftChannel && data.channelId) {
              options.onUserLeftChannel(data.channelId);
            }
            toast.success("Bạn đã rời khỏi kênh thành công.");
          }
          break;

        case "channel_file_uploaded":
        case "channel_file_renamed":
        case "channel_file_deleted":
        case "channel_file_pinned":
        case "channel_file_unpinned":
          if (data.channelId) {
            dispatch(
              channelFilesApi.util.invalidateTags([
                { type: "ChannelFile", id: data.channelId },
              ])
            );
          }
          break;

        default:
          console.warn("Chưa xử lý sự kiện room_updated type:", data.type);
          break;
      }
    };

    const handleSubmissionDeletedGlobal = (data: any) => {
      console.log("[MOBILE-GLOBAL] Received assignment_submission_deleted event:", data);
      const eventAssignId = String(data?.assignmentId || data?.submission?.assignmentId || "");
      if (eventAssignId) {
        dispatch(
          assignmentsApi.util.updateQueryData("getMySubmission", eventAssignId, (old: any) => {
            if (!old) return null;
            if (old.score !== undefined || old.feedback) {
              return {
                ...old,
                attachments: [],
                submittedAt: undefined,
                submissionStatus: "not_submitted",
              };
            }
            return null;
          })
        );
        dispatch(
          assignmentsApi.util.updateQueryData("getSubmissions", eventAssignId, (draft) => {
            if (Array.isArray(draft)) {
              return draft.filter(
                (s: any) => s._id !== data?.submissionId && s.studentId !== data?.studentId
              );
            }
            return draft;
          })
        );
      }
      dispatch(
        assignmentsApi.util.invalidateTags([
          { type: "Submissions", id: "LIST" },
          { type: "Assignments", id: "LIST" },
          ...(eventAssignId ? [{ type: "Submissions" as const, id: `MY_${eventAssignId}` }] : []),
          ...(eventAssignId ? [{ type: "Assignments" as const, id: eventAssignId }] : []),
        ])
      );
    };

    const handleAssignmentEventGlobal = (data: any) => {
      const eventAssignId = String(
        data?.assignmentId ||
        data?.submission?.assignmentId ||
        data?.assignment?._id ||
        data?._id ||
        ""
      );
      dispatch(
        assignmentsApi.util.invalidateTags([
          { type: "Submissions", id: "LIST" },
          { type: "Assignments", id: "LIST" },
          ...(eventAssignId ? [{ type: "Submissions" as const, id: `MY_${eventAssignId}` }] : []),
          ...(eventAssignId ? [{ type: "Assignments" as const, id: eventAssignId }] : []),
        ])
      );
    };

    socket.on("room_updated", handleRoomUpdated);
    socket.on("user_room_updated", handleUserRoomUiEffects);
    socket.on("assignment_submission_deleted", handleSubmissionDeletedGlobal);
    socket.on("assignment_created", handleAssignmentEventGlobal);
    socket.on("assignment_published", handleAssignmentEventGlobal);
    socket.on("assignment_updated", handleAssignmentEventGlobal);
    socket.on("assignment_deleted", handleAssignmentEventGlobal);
    socket.on("assignment_submitted", handleAssignmentEventGlobal);
    socket.on("assignment_graded", handleAssignmentEventGlobal);

    return () => {
      socket.emit("leave_room", roomId);
      socket.off("connect", joinRoomSocket);
      socket.off("room_updated", handleRoomUpdated);
      socket.off("user_room_updated", handleUserRoomUiEffects);
      socket.off("assignment_submission_deleted", handleSubmissionDeletedGlobal);
      socket.off("assignment_created", handleAssignmentEventGlobal);
      socket.off("assignment_published", handleAssignmentEventGlobal);
      socket.off("assignment_updated", handleAssignmentEventGlobal);
      socket.off("assignment_deleted", handleAssignmentEventGlobal);
      socket.off("assignment_submitted", handleAssignmentEventGlobal);
      socket.off("assignment_graded", handleAssignmentEventGlobal);
    };
  }, [
    roomId,
    userId,
    router,
    removeMemberFromRoomCache,
    addMemberToRoomCache,
  ]);
}
