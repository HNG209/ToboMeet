// hooks/useMeetingSession.ts
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { MeetingPayload } from "../lib/meetingStore";
import { AudioSession } from "@livekit/react-native";
import { Room } from "livekit-client";
import { toast } from "../lib/toast";
import { useMeetingCacheManager } from "./useMeetingCacheManager";
import {
  useJoinBreakoutRoomMutation,
  useJoinMeetingMutation,
  useLazyGetMemberStatusQuery,
  useReturnToMainRoomMutation,
} from "../lib/redux/api/meetingsApi";
import { useDeviceId } from "./useDeviceId";
import { useGetMeQuery } from "../lib/redux/api/usersApi";

function createLiveKitRoomInstance(cameraFacing?: "front" | "back"): Room {
  return new Room({
    adaptiveStream: false,
    dynacast: true,
    publishDefaults: {
      dtx: false,
    },
    audioCaptureDefaults: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    videoCaptureDefaults: {
      facingMode: (cameraFacing === "back" ? "environment" : "user") as
        | "user"
        | "environment",
    },
  });
}

export function useMeetingSession() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const meetingCode = code as string;
  const router = useRouter();
  const deviceId = useDeviceId();
  const LIVEKIT_URL = process.env.EXPO_PUBLIC_LIVEKIT_URL;

  // Trạng thái thiết bị ở Sảnh chờ
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [cameraFacing, setCameraFacing] = useState<"front" | "back">("front");

  const [meetingData, setMeetingData] = useState<MeetingPayload | null>(null);
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [showChatModal, setShowChatModal] = useState(false);

  const [customRoom, setCustomRoom] = useState<Room | null>(null);
  const customRoomRef = useRef<Room | null>(null);
  const meetingDataRef = useRef<MeetingPayload | null>(null);
  // Cờ đánh dấu đang chuyển giữa phòng chính <-> phòng breakout để chặn onRoomDisconnected đá người dùng ra ngoài
  const isSwitchingRoomRef = useRef(false);

  const [status, setStatus] = useState<
    | "LOADING"
    | "IN_LOBBY"
    | "JOINED"
    | "SWITCHING_BREAKOUT"
    | "RETURNING_TO_MAIN"
  >("IN_LOBBY");
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  const { data: myProfile } = useGetMeQuery();
  const { clearMeetingDeviceStatus } = useMeetingCacheManager();
  const [getMemberStatus] = useLazyGetMemberStatusQuery();
  const [joinMeetingApi, { isLoading: isJoining }] = useJoinMeetingMutation();
  const [returnToMainRoomApi, { isLoading: isLeavingBreakout }] =
    useReturnToMainRoomMutation();
  const [joinBreakoutApi, { isLoading: isJoiningBreakout }] =
    useJoinBreakoutRoomMutation();

  useEffect(() => {
    meetingDataRef.current = meetingData;
  }, [meetingData]);

  useEffect(() => {
    if (!myProfile) return;
    if (!myProfile.displayName) return;
    setDisplayName(myProfile.displayName);
  }, [myProfile]);

  // Khởi tạo hệ thống âm thanh khi vào màn hình họp
  useEffect(() => {
    if (!meetingCode) return;

    const configureAudio = async () => {
      try {
        await AudioSession.startAudioSession();
      } catch (error) {
        console.error("Lỗi khi khởi động hệ thống âm thanh:", error);
      }
    };
    configureAudio();
  }, [meetingCode]);

  // Dọn dẹp Room duy nhất khi rời hoàn toàn khỏi màn hình cuộc họp
  useEffect(() => {
    return () => {
      const room = customRoomRef.current;
      customRoomRef.current = null;
      if (room) {
        room.disconnect(true).catch(() => {});
      }
    };
  }, []);

  // Tối ưu cấu hình kết nối để không bị lag
  const connectOptions = useMemo(() => {
    return {
      autoSubscribe: false,
    };
  }, []);

  // Xử lý khi có lỗi WebRTC (không tự ý gọi disconnect() khi đang chuyển phòng để tránh hủy ngang createOffer)
  const onRoomError = useCallback((error: unknown) => {
    console.error("Bắt được lỗi WebRTC:", error);
  }, []);

  const handleSmartRedirect = useCallback(async () => {
    try {
      const memberStatus = await getMemberStatus({ meetingCode }).unwrap();

      if (memberStatus.isMember && memberStatus.roomId) {
        router.replace(`/room/${memberStatus.roomId}`);
      } else {
        router.replace("/dashboard");
      }
    } catch (error) {
      console.log(error);
      router.replace("/dashboard");
    }
  }, [getMemberStatus, meetingCode, router]);

  // Hàm xử lý dọn dẹp và điều hướng khi ngắt kết nối thật sự (bỏ qua khi đang chuyển phòng breakout)
  const onRoomDisconnected = useCallback(() => {
    if (isSwitchingRoomRef.current) {
      return;
    }

    setIsDisconnecting(true); // Kích hoạt trạng thái loading ngắt kết nối

    // Tạo một khoảng trễ nhỏ để UI kịp render màn hình loading rời phòng
    setTimeout(() => {
      clearMeetingDeviceStatus(meetingCode);
      handleSmartRedirect();
    }, 600);
  }, [meetingCode, clearMeetingDeviceStatus, handleSmartRedirect]);

  const handleDisconnect = useCallback(() => {
    isSwitchingRoomRef.current = false;
    const room = customRoomRef.current;
    if (room) {
      room.disconnect(true);
    } else {
      onRoomDisconnected();
    }
  }, [onRoomDisconnected]);

  // Helper ngắt kết nối sạch phòng hiện tại và đợi native WebRTC/camera giải phóng trước khi vào phòng mới
  const teardownCurrentRoom = useCallback(async () => {
    const oldRoom = customRoomRef.current;
    const prevCam = oldRoom?.localParticipant?.isCameraEnabled;
    const prevMic = oldRoom?.localParticipant?.isMicrophoneEnabled;

    customRoomRef.current = null;
    setCustomRoom(null);

    if (oldRoom) {
      try {
        await oldRoom.disconnect(true);
      } catch (err) {
        console.warn("[MeetingSession] Lỗi khi ngắt kết nối phòng cũ:", err);
      }
    }

    // Chờ native rn-webrtc & camera giải phóng hẳn trước khi mở PeerConnection mới
    await new Promise((resolve) => setTimeout(resolve, 450));

    return { prevCam, prevMic };
  }, []);

  // Tham gia phòng breakout
  const handleSwitchToBreakout = useCallback(
    async (newRoomId: string) => {
      if (!deviceId || !meetingCode || isSwitchingRoomRef.current) return;

      isSwitchingRoomRef.current = true;
      try {
        const response = await joinBreakoutApi({
          code: meetingCode,
          breakoutRoomId: newRoomId,
          deviceId,
        }).unwrap();

        setStatus("SWITCHING_BREAKOUT");
        const { prevCam, prevMic } = await teardownCurrentRoom();

        const prevData = meetingDataRef.current;
        const nextMeetingData: MeetingPayload = {
          ...(prevData || {
            token: response.token,
            roomId: newRoomId,
            isCamOn: camOn,
            isMicOn: micOn,
            cameraFacing,
          }),
          token: response.token,
          roomId: newRoomId,
          isCamOn: typeof prevCam === "boolean" ? prevCam : prevData?.isCamOn ?? camOn,
          isMicOn: typeof prevMic === "boolean" ? prevMic : prevData?.isMicOn ?? micOn,
        };

        const nextRoom = createLiveKitRoomInstance(nextMeetingData.cameraFacing);
        customRoomRef.current = nextRoom;
        meetingDataRef.current = nextMeetingData;

        // Chỉ mở lại cờ sau khi phòng cũ đã disconnect hoàn toàn, trước khi mount phòng mới
        isSwitchingRoomRef.current = false;

        // Cập nhật đồng thời để <LiveKitRoom key={token}> mount 1 lần duy nhất với Room mới hoàn toàn
        setMeetingData(nextMeetingData);
        setCustomRoom(nextRoom);
        setStatus("JOINED");
      } catch (error: any) {
        isSwitchingRoomRef.current = false;
        const msg =
          error?.data?.message ||
          error?.message ||
          "Không thể tham gia nhóm thảo luận lúc này.";
        toast.error(msg);
        setStatus("JOINED");
      }
    },
    [
      meetingCode,
      deviceId,
      joinBreakoutApi,
      teardownCurrentRoom,
      camOn,
      micOn,
      cameraFacing,
    ],
  );

  // Quay về phòng chính
  const handleReturnToMain = useCallback(
    async (fullBreakoutRoomName: string) => {
      if (!deviceId || isSwitchingRoomRef.current) return;

      isSwitchingRoomRef.current = true;
      try {
        const response = await returnToMainRoomApi({
          fullBreakoutRoomName,
          deviceId,
        }).unwrap();

        setStatus("RETURNING_TO_MAIN");
        const { prevCam, prevMic } = await teardownCurrentRoom();

        const prevData = meetingDataRef.current;
        const nextMeetingData: MeetingPayload = {
          ...(prevData || {
            token: response.token,
            roomId: response.roomId,
            channelId: response.channelId,
            isCamOn: camOn,
            isMicOn: micOn,
            cameraFacing,
          }),
          token: response.token,
          roomId: response.roomId,
          channelId: response.channelId,
          isCamOn: typeof prevCam === "boolean" ? prevCam : prevData?.isCamOn ?? camOn,
          isMicOn: typeof prevMic === "boolean" ? prevMic : prevData?.isMicOn ?? micOn,
        };

        const nextRoom = createLiveKitRoomInstance(nextMeetingData.cameraFacing);
        customRoomRef.current = nextRoom;
        meetingDataRef.current = nextMeetingData;
        isSwitchingRoomRef.current = false;

        setMeetingData(nextMeetingData);
        setCustomRoom(nextRoom);
        setStatus("JOINED");
      } catch (error: any) {
        isSwitchingRoomRef.current = false;
        const msg =
          error?.data?.message ||
          error?.message ||
          "Không thể quay về phòng chính lúc này.";
        toast.error(msg);
        setStatus("JOINED");
      }
    },
    [
      deviceId,
      returnToMainRoomApi,
      teardownCurrentRoom,
      camOn,
      micOn,
      cameraFacing,
    ],
  );

  // Tham gia hoặc bắt đầu cuộc họp (đồng bộ theo cơ chế mới)
  const handleJoinByCode = useCallback(
    async (allowStart = false, forceSwitch = false) => {
      if (!meetingCode) return;
      if (!deviceId) {
        toast.error("Đang tải định danh thiết bị, vui lòng thử lại!");
        return;
      }

      try {
        const response = await joinMeetingApi({
          meetingCode,
          deviceId,
          displayName: displayName?.trim() || undefined,
          allowStart,
          forceSwitch,
        }).unwrap();

        const nextMeetingData: MeetingPayload = {
          token: response.token,
          roomId: response.roomId,
          channelId: response.channelId,
          isCamOn: camOn,
          isMicOn: micOn,
          cameraFacing,
        };

        // Đảm bảo dọn phòng cũ nếu có
        if (customRoomRef.current) {
          isSwitchingRoomRef.current = true;
          try {
            await customRoomRef.current.disconnect(true);
          } catch {}
          isSwitchingRoomRef.current = false;
        }

        const nextRoom = createLiveKitRoomInstance(cameraFacing);
        customRoomRef.current = nextRoom;
        meetingDataRef.current = nextMeetingData;

        setMeetingData(nextMeetingData);
        setCustomRoom(nextRoom);
        setStatus("JOINED");
      } catch (error: any) {
        const errorCode = error?.code || error?.data?.code;
        if (errorCode === 4013) {
          Alert.alert(
            "Đang trong cuộc họp",
            "Bạn đang ở trong phòng này trên một thiết bị khác. Bạn có muốn chuyển sang điện thoại này không?",
            [
              { text: "Hủy", style: "cancel" },
              {
                text: "Chuyển sang máy này",
                onPress: () => {
                  handleJoinByCode(allowStart, true);
                  toast.info("Đang chuyển thiết bị và vào phòng...");
                },
              },
            ],
          );
        } else if (errorCode === 40020) {
          toast.error(
            error?.data?.message ||
              error?.message ||
              "Cuộc họp đã đầy người tham gia (tối đa 100 người).",
          );
        } else if (errorCode === 4014) {
          toast.error("Cuộc họp chưa bắt đầu hoặc đã kết thúc");
          await handleSmartRedirect();
        } else {
          const msg =
            error?.data?.message ||
            error?.message ||
            "Không thể tham gia cuộc họp lúc này.";
          toast.error(msg);
        }
      }
    },
    [
      meetingCode,
      deviceId,
      displayName,
      camOn,
      micOn,
      cameraFacing,
      joinMeetingApi,
      handleSmartRedirect,
    ],
  );

  return {
    code: meetingCode,
    meetingCode,
    status,
    LIVEKIT_URL,
    meetingData,
    customRoom,
    handleJoinByCode,
    isJoining,
    isJoiningBreakout,
    isLeavingBreakout,
    camOn,
    setCamOn,
    micOn,
    setMicOn,
    cameraFacing,
    setCameraFacing,
    displayName,
    setDisplayName,
    connectOptions,
    isDisconnecting,
    showMembersModal,
    setShowMembersModal,
    showChatModal,
    setShowChatModal,
    onRoomError,
    onRoomDisconnected,
    handleDisconnect,
    handleSwitchToBreakout,
    handleReturnToMain,
    handleSmartRedirect,
  };
}
