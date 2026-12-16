// hooks/socket/useChannelFilesSyncSocket.ts
"use client";

import { useEffect } from "react";
import { useDispatch, useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import { channelFilesApi } from "@/lib/redux/api/channelFilesApi";
import { ChannelFileResponse } from "@tobomeet/shared/types";
import { AppDispatch, RootState } from "@/lib/redux/store";

interface ChannelFileUploadedPayload {
  roomId: string;
  channelId: string;
  file: ChannelFileResponse;
}

interface ChannelFileRenamedPayload {
  roomId: string;
  channelId: string;
  fileId: string;
  newName: string;
  updatedAt?: string;
}

interface ChannelFileDeletedPayload {
  roomId: string;
  channelId: string;
  fileId: string;
  deletedFileIds?: string[];
}

interface ChannelFilePinPayload {
  roomId: string;
  channelId: string;
  fileId: string;
  userId?: string;
  isPinned: boolean;
  pinnedAt?: string;
}

/**
 * Lắng nghe đồng bộ toàn cục (qua `user_${userId}`) cho Channel Files trên Web:
 * - Upload / tạo thư mục, đổi tên, xóa (kể cả xóa đệ quy thư mục), ghim / bỏ ghim.
 * - Hoạt động kể cả khi người dùng ở ngoài phòng, ở kênh khác hoặc trên thiết bị khác.
 * - Chỉ vá (patch) trực tiếp vào RTK Query cache bằng dữ liệu delta khi cache ĐÃ TỒN TẠI (`status === "fulfilled"`), TUYỆT ĐỐI không refetch API.
 */
export function useChannelFilesSyncSocket() {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();

  useEffect(() => {
    const isChannelFilesCached = (
      roomId?: string,
      channelId?: string,
    ): boolean => {
      if (!roomId || !channelId) return false;
      const entry = channelFilesApi.endpoints.getChannelFiles.select({
        roomId,
        channelId,
      })(store.getState());
      return entry?.status === "fulfilled" && Array.isArray(entry.data);
    };

    const handleFileUploaded = (data: ChannelFileUploadedPayload) => {
      if (!data?.roomId || !data?.channelId || !data?.file?._id) return;
      if (!isChannelFilesCached(data.roomId, data.channelId)) return;

      dispatch(
        channelFilesApi.util.updateQueryData(
          "getChannelFiles",
          { roomId: data.roomId, channelId: data.channelId },
          (draft) => {
            const exists = draft.some((f) => f._id === data.file._id);
            if (!exists) {
              draft.unshift(data.file);
            }
          },
        ),
      );
    };

    const handleFileRenamed = (data: ChannelFileRenamedPayload) => {
      if (!data?.roomId || !data?.channelId || !data?.fileId || !data?.newName) {
        return;
      }
      if (!isChannelFilesCached(data.roomId, data.channelId)) return;

      dispatch(
        channelFilesApi.util.updateQueryData(
          "getChannelFiles",
          { roomId: data.roomId, channelId: data.channelId },
          (draft) => {
            const target = draft.find((f) => f._id === data.fileId);
            if (target) {
              target.fileName = data.newName;
              if (data.updatedAt) {
                target.updatedAt = data.updatedAt;
              }
            }
          },
        ),
      );
    };

    const handleFileDeleted = (data: ChannelFileDeletedPayload) => {
      if (!data?.roomId || !data?.channelId || !data?.fileId) return;
      if (!isChannelFilesCached(data.roomId, data.channelId)) return;

      const idsToRemove = new Set<string>(
        data.deletedFileIds && data.deletedFileIds.length > 0
          ? data.deletedFileIds
          : [data.fileId],
      );

      dispatch(
        channelFilesApi.util.updateQueryData(
          "getChannelFiles",
          { roomId: data.roomId, channelId: data.channelId },
          (draft) =>
            draft.filter(
              (f) =>
                !idsToRemove.has(f._id) &&
                (!f.parentFolderId || !idsToRemove.has(f.parentFolderId)),
            ),
        ),
      );
    };

    const handleFilePinned = (data: ChannelFilePinPayload) => {
      if (!data?.roomId || !data?.channelId || !data?.fileId) return;
      if (!isChannelFilesCached(data.roomId, data.channelId)) return;

      dispatch(
        channelFilesApi.util.updateQueryData(
          "getChannelFiles",
          { roomId: data.roomId, channelId: data.channelId },
          (draft) => {
            const target = draft.find((f) => f._id === data.fileId);
            if (target) {
              target.isPinned = true;
              target.pinnedAt = data.pinnedAt || new Date().toISOString();
            }
          },
        ),
      );
    };

    const handleFileUnpinned = (data: ChannelFilePinPayload) => {
      if (!data?.roomId || !data?.channelId || !data?.fileId) return;
      if (!isChannelFilesCached(data.roomId, data.channelId)) return;

      dispatch(
        channelFilesApi.util.updateQueryData(
          "getChannelFiles",
          { roomId: data.roomId, channelId: data.channelId },
          (draft) => {
            const target = draft.find((f) => f._id === data.fileId);
            if (target) {
              target.isPinned = false;
              delete target.pinnedAt;
            }
          },
        ),
      );
    };

    socket.on("channel_file_uploaded", handleFileUploaded);
    socket.on("channel_file_renamed", handleFileRenamed);
    socket.on("channel_file_deleted", handleFileDeleted);
    socket.on("channel_file_pinned", handleFilePinned);
    socket.on("channel_file_unpinned", handleFileUnpinned);

    return () => {
      socket.off("channel_file_uploaded", handleFileUploaded);
      socket.off("channel_file_renamed", handleFileRenamed);
      socket.off("channel_file_deleted", handleFileDeleted);
      socket.off("channel_file_pinned", handleFilePinned);
      socket.off("channel_file_unpinned", handleFileUnpinned);
    };
  }, [socket, dispatch, store]);
}

