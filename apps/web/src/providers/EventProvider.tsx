// components/providers/EventProvider.tsx
"use client";

import { useEffect, createContext, useContext, useRef } from "react";
import { useSocket } from "@/hooks/useSocket";
import { createClient } from "@/lib/supabase/client";
import { useDispatch, useStore } from "react-redux";
import { toast } from "sonner";
import { roomsApi } from "@/lib/redux/api/roomsApi";
import { baseApi } from "@/lib/redux/api/baseApi";
import { AppDispatch, RootState } from "@/lib/redux/store";
import { useRouter } from "next/navigation";

const EventContext = createContext<any>(null);

export function EventProvider({
  userId: initialUserId,
  children,
}: {
  userId?: string;
  children: React.ReactNode;
}) {
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const router = useRouter();
  const socket = useSocket();
  const hasJoinedRef = useRef(false);

  // Lắng nghe lệnh điều hướng từ Electron Notification khi click
  useEffect(() => {
    if (typeof window !== "undefined" && (window as any).electronAPI?.onNavigate) {
      const cleanup = (window as any).electronAPI.onNavigate((targetUrl: string) => {
        if (targetUrl) {
          router.push(targetUrl);
          try {
            const urlObj = new URL(targetUrl, window.location.origin);
            const channel = urlObj.searchParams.get("channel");
            if (channel) {
              window.dispatchEvent(
                new CustomEvent("navigate-to-channel", {
                  detail: { channelId: channel },
                }),
              );
            }
          } catch {}
        }
      });
      return () => {
        if (typeof cleanup === "function") cleanup();
      };
    }
  }, [router]);

  useEffect(() => {
    let activeUserId = initialUserId;

    const joinUserRoom = (uid: string) => {
      socket.emit("join_user_room", uid);
      hasJoinedRef.current = true;
    };

    const setupSocket = async () => {
      if (!activeUserId) {
        try {
          const supabase = createClient();
          const {
            data: { session },
          } = await supabase.auth.getSession();
          activeUserId = session?.user?.id;
        } catch {}
      }

      if (!activeUserId) return;

      // Đăng ký handler TRƯỚC khi connect để tránh race condition
      const handleConnect = () => {
        if (activeUserId) {
          joinUserRoom(activeUserId);
        }
      };

      const handleDisconnect = () => {
        hasJoinedRef.current = false;
      };

      socket.on("connect", handleConnect);
      socket.on("disconnect", handleDisconnect);

      // Nếu socket đã connected → emit join ngay, không chờ event "connect"
      if (socket.connected) {
        if (!hasJoinedRef.current) {
          joinUserRoom(activeUserId);
        }
      } else {
        socket.connect();
      }

      // Lắng nghe sự kiện khi chính mình được thêm vào phòng mới
      const handleUserRoomAdded = (data: any) => {
        if (!data) return;
        const state = store.getState();
        const myRoomsEntry = roomsApi.endpoints.getMyRooms.select(undefined)(state);
        // Chỉ cập nhật cache khi đã từng fetch danh sách phòng (không tạo cache mới nếu chưa fetch lần nào)
        if (myRoomsEntry?.status === "fulfilled" && Array.isArray(myRoomsEntry.data)) {
          if (data.room?._id) {
            dispatch(
              roomsApi.util.updateQueryData("getMyRooms", undefined, (draft) => {
                const idx = draft.findIndex((r: any) => r._id === data.room._id);
                if (idx !== -1) {
                  draft[idx] = data.room;
                } else {
                  draft.unshift(data.room);
                }
              }),
            );
          } else {
            dispatch(roomsApi.util.invalidateTags(["Room"]));
          }
        }
        if (data.room?._id) {
          const roomEntry = roomsApi.endpoints.getRoomById.select(data.room._id)(state);
          if (roomEntry?.status === "fulfilled" && roomEntry.data) {
            dispatch(
              roomsApi.util.updateQueryData(
                "getRoomById",
                data.room._id,
                () => data.room,
              ),
            );
          }
        }
        toast.info(
          `Bạn vừa được thêm vào phòng "${data.room?.name || "mới"}"`,
        );
      };

      socket.on("user_room_added", handleUserRoomAdded);

      return () => {
        socket.off("connect", handleConnect);
        socket.off("disconnect", handleDisconnect);
        socket.off("user_room_added", handleUserRoomAdded);
      };
    };

    let cleanup: (() => void) | void;
    setupSocket().then((fn) => { cleanup = fn; });

    // Lắng nghe sự kiện Auth state change để tự động join room khi đăng nhập & dọn cache khi đổi tài khoản
    const supabase = createClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        activeUserId = undefined;
        hasJoinedRef.current = false;
        dispatch(baseApi.util.resetApiState());
        if (socket.connected) {
          socket.disconnect();
        }
        return;
      }

      if (session?.user?.id) {
        if (activeUserId && activeUserId !== session.user.id) {
          dispatch(baseApi.util.resetApiState());
          hasJoinedRef.current = false;
        }
        activeUserId = session.user.id;
        if (socket.connected) {
          joinUserRoom(activeUserId);
        } else {
          socket.connect();
        }
      }
    });

    return () => {
      if (cleanup) cleanup();
      subscription.unsubscribe();
    };
  }, [initialUserId, dispatch]);

  return <EventContext.Provider value={{}}>{children}</EventContext.Provider>;
}

export const useEventContext = () => useContext(EventContext);
