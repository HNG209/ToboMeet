// apps/web/src/hooks/useLiveKitMLS.ts
import { useEffect, useRef, useMemo, useState } from "react";
import { ExternalE2EEKeyProvider, Room } from "livekit-client";
import { socket } from "@/lib/socket";
import {
  MeetingMlsClient,
  serializeMlsData,
} from "@/lib/mls/meetingMlsClient";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

function toArrayBuffer(uint8: Uint8Array): ArrayBuffer {
  return uint8.buffer.slice(
    uint8.byteOffset,
    uint8.byteOffset + uint8.byteLength,
  ) as ArrayBuffer;
}

interface UseLiveKitMLSProps {
  meetingCode: string;
  userId: string;
  isHost: boolean;
  enabled: boolean;
  room?: Room | null;
}

export function useLiveKitMLS({
  meetingCode,
  userId,
  isHost,
  enabled,
  room,
}: UseLiveKitMLSProps) {
  const t = useTranslations("meeting");
  const mlsClientRef = useRef<MeetingMlsClient>(new MeetingMlsClient());
  const taskQueueRef = useRef<Promise<void>>(Promise.resolve());
  const registeredSessionRef = useRef<{
    meetingCode: string;
    userId: string;
    socketId?: string;
  } | null>(null);
  const [isMlsReady, setIsMlsReady] = useState(false);

  // Tuần tự hóa mọi thao tác MLS trên client để tránh race-condition giữa Welcome/CreateGroup/Add/Remove/Commit
  const enqueueMlsTask = (task: () => Promise<void>) => {
    taskQueueRef.current = taskQueueRef.current
      .then(task)
      .catch((err) => {
        console.error("[MLS Queue] Lỗi không mong muốn trong hàng đợi MLS:", err);
      });
  };

  // Khởi tạo LiveKit Key Provider
  const keyProvider = useMemo(() => {
    if (!enabled || typeof window === "undefined") return null;
    return new ExternalE2EEKeyProvider({
      keySize: 128,
    });
  }, [enabled]);

  // Cấu hình E2EE Room Options kèm Worker
  const e2eeConfig = useMemo(() => {
    if (!enabled || !keyProvider || typeof window === "undefined") return undefined;
    try {
      const worker = new Worker("/livekit-client.e2ee.worker.js");

      // Bọc bộ lắng nghe onmessage để ngăn lỗi race-condition của LiveKit SDK:
      // "couldn't set encryption status, participant not found" khi remote participant vừa ngắt kết nối hoặc chưa đồng bộ xong map
      let internalOnMessage: ((ev: MessageEvent) => void) | null = null;
      Object.defineProperty(worker, "onmessage", {
        get() {
          return internalOnMessage;
        },
        set(fn) {
          internalOnMessage = (ev: MessageEvent) => {
            try {
              if (fn) fn.call(worker, ev);
            } catch (err: any) {
              if (
                err &&
                err.message &&
                (err.message.includes("couldn't set encryption status") ||
                  err.message.includes("participant not found"))
              ) {
                console.warn(
                  "[MLS-E2EE] Bỏ qua race-condition cập nhật encryption status cho participant:",
                  err.message,
                );
                return;
              }
              throw err;
            }
          };
        },
      });

      return {
        keyProvider,
        worker,
      };
    } catch (err) {
      console.error("[MLS] Lỗi khi tạo E2EE Worker:", err);
      return undefined;
    }
  }, [enabled, keyProvider]);

  // Hàm tiện ích nạp khóa vào keyProvider và kích hoạt E2EE trên room nếu cần
  const applyEpochKey = async (
    rawKey: Uint8Array,
    contextLabel: string,
    epoch?: number,
  ) => {
    if (!keyProvider) return;
    try {
      const hexKey = Array.from(rawKey)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const epochText =
        typeof epoch === "number" && epoch >= 0 ? `Epoch #${epoch}` : "Epoch ?";

      console.log(
        `%c[MLS ${epochText} Key] %c${hexKey} %c(${contextLabel})`,
        "color: #10b981; font-weight: bold; background: #064e3b; padding: 2px 6px; border-radius: 4px;",
        "color: #60a5fa; font-weight: bold; font-family: monospace; font-size: 13px;",
        "color: #a1a1aa; font-style: italic;",
      );
      console.log(
        `%c👉 Gõ copy(__MLS_CURRENT_EPOCH_KEY__) trong Console để copy khóa Hex (${hexKey.length / 2} bytes)!`,
        "color: #fbbf24; font-size: 11px;",
      );

      if (typeof window !== "undefined") {
        (window as any).__MLS_CURRENT_EPOCH_KEY__ = hexKey;
        (window as any).__MLS_CURRENT_EPOCH__ = epoch;
        (window as any).copyMlsKey = () => {
          if (navigator.clipboard) {
            navigator.clipboard.writeText(hexKey);
            console.log("Đã copy MLS Key:", hexKey);
          }
          return hexKey;
        };
        if (!(window as any).__MLS_EPOCH_KEYS_HISTORY__) {
          (window as any).__MLS_EPOCH_KEYS_HISTORY__ = [];
        }
        (window as any).__MLS_EPOCH_KEYS_HISTORY__.push({
          time: new Date().toLocaleTimeString(),
          epoch,
          label: contextLabel,
          key: hexKey,
        });
      }

      console.log(`[MLS] Đang nạp khóa giải mã (${epochText} - ${contextLabel})...`);
      await keyProvider.setKey(toArrayBuffer(rawKey));
      setIsMlsReady(true);

      if (room && !room.isE2EEEnabled) {
        console.log(
          `[MLS] Kích hoạt room.setE2EEEnabled(true) sau khi có khóa (${epochText} - ${contextLabel})...`,
        );
        await room.setE2EEEnabled(true);
      }
    } catch (err) {
      console.error(`[MLS] Lỗi nạp khóa (${contextLabel}):`, err);
    }
  };

  const didDisconnectRef = useRef(false);

  useEffect(() => {
    if (!enabled || !meetingCode || !userId || !keyProvider) return;

    let isMounted = true;

    const initAndRegister = () => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          let mlsClient = mlsClientRef.current;

          // Nếu socket vừa reconnect thật sự, tạo lại MeetingMlsClient mới để xin gia nhập lại nhóm sạch sẽ
          if (didDisconnectRef.current) {
            didDisconnectRef.current = false;
            mlsClient = new MeetingMlsClient();
            mlsClientRef.current = mlsClient;
            registeredSessionRef.current = null;
          }

          const prevSession = registeredSessionRef.current;
          const isSameSession =
            prevSession &&
            prevSession.meetingCode === meetingCode &&
            prevSession.userId === userId &&
            Boolean(mlsClient.getPublicPackage());

          let publicPkg = mlsClient.getPublicPackage();
          if (!isSameSession || !publicPkg) {
            console.log(`[MLS] Đang sinh KeyPackage cho user ${userId}...`);
            publicPkg = await mlsClient.init(userId);
            if (!isMounted) return;
            registeredSessionRef.current = {
              meetingCode,
              userId,
              socketId: socket.id,
            };
          } else {
            // Đã sinh KeyPackage rồi (VD: StrictMode remount hoặc isHost đổi): tái sử dụng KeyPackage cũ
            // để không làm hỏng privatePackage đang chờ Welcome từ Committer
            console.log(
              `[MLS] Tái sử dụng KeyPackage hiện có cho user ${userId} (isHost=${isHost})`,
            );
          }

          // Đăng ký tham gia nhóm MLS qua Socket BE (dùng serializeMlsData để tránh lỗi BigInt)
          socket.emit("mls:init_member", {
            meetingCode,
            userId,
            isHost,
            keyPackage: serializeMlsData(publicPkg),
          });
        } catch (error) {
          console.error("[MLS] Lỗi khởi tạo KeyPackage:", error);
        }
      });
    };

    const handleSocketConnect = () => {
      initAndRegister();
    };

    const handleSocketDisconnect = () => {
      didDisconnectRef.current = true;
      registeredSessionRef.current = null;
    };

    // 1. Được chỉ định làm Creator (người đầu tiên tạo phòng)
    const handleDesignatedAsCreator = () => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          const mlsClient = mlsClientRef.current;
          console.log("[MLS] Được chỉ định làm Creator, khởi tạo Group...");
          const initialKey = await mlsClient.createGroup(meetingCode);
          await applyEpochKey(
            initialKey,
            "Creator initial group",
            mlsClient.getEpoch(),
          );
          console.log(
            `[MLS] Khởi tạo phòng MLS thành công (Epoch #${mlsClient.getEpoch()})!`,
          );
        } catch (err) {
          console.error("[MLS] Lỗi tạo Group MLS:", err);
        }
      });
    };

    // 2. Committer nhận yêu cầu commit thêm thành viên mới
    const handleRequestAddMember = (data: {
      newMemberSocketId: string;
      userId: string;
      leafIndex: number;
      keyPackage: any;
    }) => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          const mlsClient = mlsClientRef.current;
          console.log(
            `[MLS Committer] Đang tạo Commit thêm thành viên ${data.userId}...`,
          );
          const { welcome, commit, newKey, assignedLeafIndex, epoch } =
            await mlsClient.addMember(data.keyPackage);
          await applyEpochKey(newKey, `Add member ${data.userId}`, epoch);

          // Gửi kết quả Commit & Welcome kèm leafIndex thực tế lên Backend Relay
          socket.emit("mls:submit_add_commit", {
            meetingCode,
            targetSocketId: data.newMemberSocketId,
            welcomeMessage: serializeMlsData(welcome),
            commitMessage: serializeMlsData(commit),
            assignedLeafIndex:
              typeof assignedLeafIndex === "number"
                ? assignedLeafIndex
                : undefined,
          });
        } catch (err: any) {
          console.error("[MLS Committer] Lỗi khi thêm thành viên:", err);
          socket.emit("mls:commit_failed", {
            meetingCode,
            reason: err?.message || "add_member_failed",
          });
        }
      });
    };

    // 3. Thành viên mới nhận tin nhắn Welcome để gia nhập phòng
    const handleWelcomeReceived = (data: { welcomeMessage: any }) => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          const mlsClient = mlsClientRef.current;
          console.log("[MLS Member] Nhận tin nhắn Welcome, đang nạp trạng thái...");
          const newKey = await mlsClient.joinFromWelcome(data.welcomeMessage);
          await applyEpochKey(
            newKey,
            "Join from Welcome",
            mlsClient.getEpoch(),
          );
          console.log(
            `[MLS Member] Tham gia nhóm thành công tại Epoch #${mlsClient.getEpoch()}, đã nạp khóa giải mã!`,
          );
          toast.success(
            t("e2ee_connected", {
              defaultValue: "Đã kết nối mã hóa đầu cuối an toàn",
            }),
          );
        } catch (err) {
          console.error("[MLS Member] Lỗi khi nhận Welcome:", err);
        }
      });
    };

    // 4. Các thành viên hiện tại nhận Commit để xoay Epoch
    const handleCommitReceived = (data: { commitMessage: any }) => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          const mlsClient = mlsClientRef.current;
          console.log("[MLS Member] Nhận Commit mới, đang cập nhật Epoch...");
          const newKey = await mlsClient.applyCommit(data.commitMessage);
          await applyEpochKey(
            newKey,
            "Commit received rotation",
            mlsClient.getEpoch(),
          );
          console.log(
            `[MLS Member] Xoay Epoch thành công lên Epoch #${mlsClient.getEpoch()}!`,
          );
        } catch (err) {
          console.error("[MLS Member] Lỗi khi áp dụng Commit:", err);
        }
      });
    };

    // 5. Committer nhận yêu cầu commit xóa thành viên vừa rời phòng
    const handleRequestRemoveMember = (data: {
      removedUserId: string;
      removedLeafIndex: number;
    }) => {
      enqueueMlsTask(async () => {
        if (!isMounted) return;
        try {
          const mlsClient = mlsClientRef.current;
          console.log(
            `[MLS Committer] Đang tạo Commit xóa thành viên ${data.removedUserId}...`,
          );
          const removeRes = await mlsClient.removeMember(
            data.removedLeafIndex,
            data.removedUserId,
          );
          if (!removeRes) {
            socket.emit("mls:commit_failed", {
              meetingCode,
              reason: "leaf_not_found_for_remove",
            });
            return;
          }

          await applyEpochKey(
            removeRes.newKey,
            `Remove member ${data.removedUserId}`,
            removeRes.epoch,
          );

          socket.emit("mls:submit_remove_commit", {
            meetingCode,
            commitMessage: serializeMlsData(removeRes.commit),
          });
        } catch (err: any) {
          console.error("[MLS Committer] Lỗi khi remove member:", err);
          socket.emit("mls:commit_failed", {
            meetingCode,
            reason: err?.message || "remove_member_failed",
          });
        }
      });
    };

    socket.on("connect", handleSocketConnect);
    socket.on("disconnect", handleSocketDisconnect);
    socket.on("mls:designated_as_creator", handleDesignatedAsCreator);
    socket.on("mls:request_add_member", handleRequestAddMember);
    socket.on("mls:welcome_received", handleWelcomeReceived);
    socket.on("mls:commit_received", handleCommitReceived);
    socket.on("mls:request_remove_member", handleRequestRemoveMember);

    if (socket.connected) {
      // Trên Web socket.on("connect") không tự chạy nếu đã connected; trên DesktopSocket có tự chạy nhưng initAndRegister đã chống trùng
      initAndRegister();
    } else {
      socket.connect();
    }

    return () => {
      isMounted = false;
      socket.off("connect", handleSocketConnect);
      socket.off("disconnect", handleSocketDisconnect);
      socket.off("mls:designated_as_creator", handleDesignatedAsCreator);
      socket.off("mls:request_add_member", handleRequestAddMember);
      socket.off("mls:welcome_received", handleWelcomeReceived);
      socket.off("mls:commit_received", handleCommitReceived);
      socket.off("mls:request_remove_member", handleRequestRemoveMember);
    };
  }, [enabled, meetingCode, userId, isHost, keyProvider, room]);

  return {
    keyProvider,
    e2eeConfig,
    isMlsReady,
  };
}
