// src/components/meeting/MeetingLobby.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Loader2,
  ChevronDown,
  ShieldCheck,
  AlertCircle,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useMeetingSessionContext } from "./contexts/MeetingSessionContext";
import { useCanStartMeetingQuery } from "@/lib/redux/api/meetingsApi";
import DesktopWindowControls from "@/components/common/DesktopWindowControls";
import { useIsElectron } from "@/hooks/useIsElectron";
import { useSocket } from "@/hooks/useSocket";

interface DeviceSelectOption {
  value: string;
  label: string;
}

function LobbyDeviceSelect({
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  options: DeviceSelectOption[];
  placeholder: string;
  onChange: (val: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedOption = options.find((opt) => opt.value === value);
  const displayLabel = selectedOption?.label || placeholder;

  return (
    <div className={`relative ${open ? "z-40" : "z-10"}`}>
      <label className="block text-[13px] font-medium text-slate-400 mb-1.5">
        {label}
      </label>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`w-full flex items-center justify-between gap-2 text-sm text-white bg-white/5 hover:bg-white/[0.08] border rounded-xl px-3.5 py-2.5 focus:outline-none transition-all cursor-pointer active:scale-[0.99] ${
          open
            ? "border-brand-500/60 ring-1 ring-brand-500/30"
            : "border-white/10 hover:border-white/20"
        }`}
      >
        <span className="truncate text-left">{displayLabel}</span>
        <ChevronDown
          size={15}
          className={`shrink-0 transition-transform duration-200 ${
            open ? "rotate-180 text-brand-400" : "text-slate-400"
          }`}
        />
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-[60]"
            onClick={() => setOpen(false)}
          />
          <div className="absolute inset-x-0 top-full mt-2 bg-[#18181c] rounded-2xl shadow-[0_12px_36px_rgba(0,0,0,0.55)] border border-white/10 p-1.5 z-[70] max-h-56 overflow-y-auto custom-scrollbar animate-in fade-in zoom-in-95 duration-150">
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value || opt.label}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold rounded-xl transition-all text-left cursor-pointer ${
                    isSelected
                      ? "bg-brand-500/15 text-brand-400 font-bold"
                      : "text-slate-300 hover:bg-white/5 hover:text-white"
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && (
                    <Check size={14} className="shrink-0 text-brand-400" />
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

interface MeetingLobbyProps {
  meetingCode: string;
  displayName: string;
  setDisplayName: (name: string) => void;
  camOn: boolean;
  setCamOn: (val: boolean) => void;
  micOn: boolean;
  setMicOn: (val: boolean) => void;
  isJoining: boolean;
}

async function detectBestResolution(deviceId: string) {
  const resolutions = [
    { width: 1920, height: 1080 },
    { width: 1280, height: 720 },
    { width: 1024, height: 768 },
    { width: 800, height: 600 },
    { width: 640, height: 480 },
    { width: 320, height: 240 },
  ];

  for (const resolution of resolutions) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          deviceId: { exact: deviceId },
          width: resolution.width,
          height: resolution.height,
        },
      });
      stream.getTracks().forEach((t) => t.stop());
      return resolution;
    } catch { }
  }
  return { width: 640, height: 480 };
}

export default function MeetingLobby({
  meetingCode,
  displayName,
  setDisplayName,
  camOn,
  setCamOn,
  micOn,
  setMicOn,
  isJoining,
}: MeetingLobbyProps) {
  const t = useTranslations("meeting.lobby");
  const isElectron = useIsElectron();
  const socket = useSocket();
  const { handleJoinByCode } = useMeetingSessionContext();

  const {
    data: canStartData,
    isLoading: isCheckingCanStart,
    refetch: refetchCanStart,
  } = useCanStartMeetingQuery(
    { meetingCode },
    { skip: !meetingCode, refetchOnMountOrArgChange: true },
  );

  // Đồng bộ trạng thái phòng realtime tại màn hình Lobby (khi người khác bấm "Bắt đầu" trước)
  const [liveLobbyStatus, setLiveLobbyStatus] = useState<{
    isOngoing: boolean;
    isE2EE: boolean;
  } | null>(null);

  useEffect(() => {
    setLiveLobbyStatus(null);
  }, [meetingCode]);

  useEffect(() => {
    if (!meetingCode || !socket) return;

    const joinLobbyRoom = () => {
      socket.emit("join_meeting_lobby", { meetingCode });
    };

    const handleLobbyStatusChanged = (data: {
      meetingCode?: string;
      isOngoing: boolean;
      isE2EE?: boolean;
    }) => {
      if (data?.meetingCode && data.meetingCode !== meetingCode) return;
      setLiveLobbyStatus({
        isOngoing: Boolean(data.isOngoing),
        isE2EE: Boolean(data.isE2EE),
      });
      if (!data.isOngoing) {
        refetchCanStart();
      }
    };

    socket.on("connect", joinLobbyRoom);
    socket.on("meeting_lobby_status_changed", handleLobbyStatusChanged);

    if (socket.connected) {
      joinLobbyRoom();
    } else {
      socket.connect();
    }

    return () => {
      socket.off("connect", joinLobbyRoom);
      socket.off("meeting_lobby_status_changed", handleLobbyStatusChanged);
      socket.emit("leave_meeting_lobby", { meetingCode });
    };
  }, [meetingCode, socket, refetchCanStart]);

  const isRoomOngoing =
    liveLobbyStatus !== null
      ? liveLobbyStatus.isOngoing
      : Boolean(
          canStartData?.isOngoing ||
            canStartData?.reason === "ALREADY_ONGOING",
        );

  const canStart = isRoomOngoing ? false : (canStartData?.canStart ?? false);
  const ongoingRoomIsE2EE =
    liveLobbyStatus !== null
      ? liveLobbyStatus.isE2EE
      : Boolean(canStartData?.isE2EE);

  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<
    MediaDeviceInfo[]
  >([]);

  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedSpeakerId, setSelectedSpeakerId] = useState("");

  const [cameraResolution, setCameraResolution] = useState({
    width: 640,
    height: 480,
  });

  const [isE2EE, setIsE2EE] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPermissionChecked, setIsPermissionChecked] = useState(false);

  useEffect(() => {
    const requestInitialPermissions = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: true,
        });
        stream.getTracks().forEach((track) => track.stop());
      } catch (error) {
        console.warn("Người dùng từ chối quyền hoặc lỗi thiết bị:", error);
        toast.error(t("permission_error"));
      } finally {
        setIsPermissionChecked(true);
      }
    };

    requestInitialPermissions();
  }, []);

  useEffect(() => {
    if (!isPermissionChecked) return;

    let currentStream: MediaStream | null = null;

    const startMedia = async () => {
      try {
        if (!camOn && !micOn) {
          if (videoRef.current) videoRef.current.srcObject = null;
          await enumerateDevices();
          return;
        }

        const constraints: MediaStreamConstraints = {
          video: camOn
            ? selectedCameraId
              ? { deviceId: { exact: selectedCameraId } }
              : true
            : false,
          audio: micOn
            ? selectedMicId
              ? { deviceId: { exact: selectedMicId } }
              : true
            : false,
        };

        currentStream = await navigator.mediaDevices.getUserMedia(constraints);
        await enumerateDevices();

        if (videoRef.current && camOn) {
          videoRef.current.srcObject = currentStream;
        } else if (videoRef.current) {
          videoRef.current.srcObject = null;
        }
      } catch (err) {
        toast.error(t("media_access_error"));
        console.error("Lỗi media preview:", err);
      }
    };

    const enumerateDevices = async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter((d) => d.kind === "videoinput");
      const mics = devices.filter((d) => d.kind === "audioinput");
      const speakers = devices.filter((d) => d.kind === "audiooutput");

      setVideoDevices(cameras);
      setAudioDevices(mics);
      setAudioOutputDevices(speakers);

      if (!selectedCameraId && cameras.length > 0)
        setSelectedCameraId(cameras[0].deviceId);
      if (!selectedMicId && mics.length > 0) setSelectedMicId(mics[0].deviceId);
      if (!selectedSpeakerId && speakers.length > 0)
        setSelectedSpeakerId(speakers[0].deviceId);
    };

    startMedia();

    return () => {
      if (currentStream) {
        currentStream.getTracks().forEach((track) => track.stop());
      }
    };
  }, [
    camOn,
    micOn,
    selectedCameraId,
    selectedMicId,
    selectedSpeakerId,
    isPermissionChecked,
  ]);

  const handleCameraChange = async (deviceId: string) => {
    setSelectedCameraId(deviceId);
    const resolution = await detectBestResolution(deviceId);
    setCameraResolution(resolution);
  };

  const handleJoin = () => {
    sessionStorage.setItem(
      `device_config_${meetingCode}`,
      JSON.stringify({
        camOn,
        micOn,
        micId: selectedMicId,
        speakerId: selectedSpeakerId,
        cameraConfig: cameraResolution,
      }),
    );
    handleJoinByCode(canStart, false, canStart ? isE2EE : ongoingRoomIsE2EE);
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#0a0a0a] flex items-center justify-center p-4 lg:p-8 font-sans">
      {/* Floating Desktop Window Controls (nền trong suốt ở góc phải trên cùng khi đang ở Lobby) */}
      {isElectron && (
        <div
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
          className="fixed top-0 inset-x-0 h-10 z-50 flex items-center justify-end px-2 bg-transparent select-none"
        >
          <DesktopWindowControls variant="dark" />
        </div>
      )}
      <style>{`
        @keyframes smoothFadeIn {
          0% { opacity: 0; }
          100% { opacity: 1; }
        }
        @keyframes slideUpStagger {
          0% { opacity: 0; transform: translateY(30px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        .animate-fade-in {
          animation: smoothFadeIn 0.8s ease-out forwards;
        }
        .animate-slide-up-1 {
          opacity: 0;
          animation: slideUpStagger 0.7s cubic-bezier(0.16, 1, 0.3, 1) 0.1s forwards;
        }
        .animate-slide-up-2 {
          opacity: 0;
          animation: slideUpStagger 0.7s cubic-bezier(0.16, 1, 0.3, 1) 0.2s forwards;
        }
        .animate-slide-up-3 {
          opacity: 0;
          animation: slideUpStagger 0.7s cubic-bezier(0.16, 1, 0.3, 1) 0.3s forwards;
        }
      `}</style>

      {/* Nền trang trí */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-blue-950/30 via-[#0a0a0a] to-[#0a0a0a]" />
        <div className="absolute -top-32 -left-32 w-[420px] h-[420px] rounded-full bg-brand-500/10 blur-3xl" />
        <div className="absolute top-1/3 -right-24 w-[380px] h-[380px] rounded-full bg-indigo-500/10 blur-3xl" />
        <div className="absolute -bottom-40 left-1/3 w-[460px] h-[460px] rounded-full bg-blue-500/8 blur-3xl" />
        <div
          className="absolute inset-0 opacity-[0.035]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 1px 1px, white 1px, transparent 0)",
            backgroundSize: "28px 28px",
          }}
        />
      </div>

      {/* Card chính */}
      <div className="relative z-10 w-full max-w-5xl animate-fade-in">
        <div className="rounded-3xl border border-white/10 bg-[#121214]/90 backdrop-blur-xl shadow-2xl shadow-black/40 overflow-visible">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 lg:px-8 py-5 border-b border-white/5 animate-slide-up-1">
            <div>
              <h1 className="text-xl lg:text-2xl font-semibold text-white tracking-tight">
                {t("title")}
              </h1>
              <p className="text-sm text-slate-400 mt-0.5">{t("subtitle")}</p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-auto px-3.5 py-1.5 rounded-full bg-white/5 border border-white/10">
              <span className="text-[11px] text-slate-400">
                {t("meeting_code")}
              </span>
              <span className="text-sm font-semibold font-mono text-white tracking-wide">
                {meetingCode}
              </span>
            </div>
          </div>

          {/* Body */}
          <div className="p-6 lg:p-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Preview */}
              <div className="lg:col-span-7 flex flex-col items-center animate-slide-up-2">
                <div className="w-full aspect-video rounded-2xl overflow-hidden relative bg-[#0a0a0a] border border-white/10 shadow-inner flex items-center justify-center">
                  {camOn ? (
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover transform -scale-x-100 transition-opacity duration-700 opacity-100"
                    />
                  ) : (
                    <div className="flex flex-col items-center text-slate-500 animate-fade-in">
                      <div className="w-16 h-16 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mb-3">
                        <VideoOff size={28} className="opacity-70" />
                      </div>
                      <span className="text-sm font-medium">
                        {t("camera_off")}
                      </span>
                    </div>
                  )}

                  {!micOn && (
                    <div className="absolute top-3 right-3 bg-rose-500/90 text-white p-2 rounded-xl shadow-lg border border-rose-400/30 animate-fade-in">
                      <MicOff size={15} />
                    </div>
                  )}

                  <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent pointer-events-none" />
                </div>

                <div className="flex gap-3 justify-center mt-5">
                  <button
                    type="button"
                    onClick={() => setMicOn(!micOn)}
                    className={`p-3.5 rounded-full transition-all duration-200 shadow-lg hover:scale-105 active:scale-95 border ${micOn
                      ? "bg-white/10 hover:bg-white/15 text-white border-white/10"
                      : "bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 border-rose-500/30"
                      }`}
                    title={micOn ? t("turn_off_mic") : t("turn_on_mic")}
                  >
                    {micOn ? <Mic size={20} /> : <MicOff size={20} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCamOn(!camOn)}
                    className={`p-3.5 rounded-full transition-all duration-200 shadow-lg hover:scale-105 active:scale-95 border ${camOn
                      ? "bg-white/10 hover:bg-white/15 text-white border-white/10"
                      : "bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 border-rose-500/30"
                      }`}
                    title={camOn ? t("turn_off_cam") : t("turn_on_cam")}
                  >
                    {camOn ? <Video size={20} /> : <VideoOff size={20} />}
                  </button>
                </div>
              </div>

              {/* Form */}
              <div className="lg:col-span-5 space-y-4 animate-slide-up-3">
                <div>
                  <label className="block text-[13px] font-medium text-slate-400 mb-1.5">
                    {t("display_name_label")}
                  </label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t("display_name_placeholder")}
                    className="w-full px-3.5 py-2.5 rounded-xl text-sm text-white bg-white/5 border border-white/10 placeholder:text-slate-600 focus:outline-none focus:border-brand-500/60 focus:ring-1 focus:ring-brand-500/30 transition-all"
                  />
                </div>

                <LobbyDeviceSelect
                  label={t("mic_label")}
                  value={selectedMicId}
                  placeholder={t("default_mic")}
                  options={
                    audioDevices.length > 0
                      ? audioDevices.map((d) => ({
                          value: d.deviceId,
                          label: d.label || t("default_mic"),
                        }))
                      : [{ value: "", label: t("default_mic") }]
                  }
                  onChange={(val) => setSelectedMicId(val)}
                />

                <LobbyDeviceSelect
                  label={t("speaker_label")}
                  value={selectedSpeakerId}
                  placeholder={t("default_speaker")}
                  options={
                    audioOutputDevices.length > 0
                      ? audioOutputDevices.map((d) => ({
                          value: d.deviceId,
                          label: d.label || t("default_speaker"),
                        }))
                      : [{ value: "", label: t("default_speaker") }]
                  }
                  onChange={(val) => setSelectedSpeakerId(val)}
                />

                <LobbyDeviceSelect
                  label={t("camera_label")}
                  value={selectedCameraId}
                  placeholder={t("default_camera")}
                  options={
                    videoDevices.length > 0
                      ? videoDevices.map((d) => ({
                          value: d.deviceId,
                          label: d.label || t("default_camera"),
                        }))
                      : [{ value: "", label: t("default_camera") }]
                  }
                  onChange={(val) => handleCameraChange(val)}
                />

                {/* TÙY CHỌN MÃ HÓA ĐẦU CUỐI (CHỈ HIỂN THỊ KHI BẮT ĐẦU CUỘC HỌP) */}
                {canStart && (
                  <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 flex flex-col gap-2.5 transition-all">
                    <label className="flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isE2EE}
                        onChange={(e) => setIsE2EE(e.target.checked)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden="true"
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 4,
                          borderWidth: 1.5,
                          borderStyle: "solid",
                          borderColor: isE2EE ? "#10b981" : "#3f3f4a",
                          backgroundColor: isE2EE ? "#10b981" : "#1f1f26",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          transition: "all 0.15s ease",
                        }}
                      >
                        {isE2EE && <Check size={11} strokeWidth={3} color="#ffffff" />}
                      </span>
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                        <ShieldCheck size={15} className="text-emerald-400" />
                        <span>
                          {t("e2ee_label", {
                            defaultValue: "Mã hoá đầu cuối an toàn",
                          })}
                        </span>
                      </div>
                    </label>

                    {isE2EE && (
                      <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-300 text-[11px] leading-tight animate-fade-in">
                        <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-400" />
                        <span>
                          <strong>
                            {t("e2ee_warning_prefix", { defaultValue: "Lưu ý:" })}
                          </strong>{" "}
                          {t("e2ee_warning", {
                            defaultValue:
                              "Ghi hình đám mây (Cloud Recording) và phụ đề trực tiếp sẽ không khả dụng khi bật tính năng này.",
                          })}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {!canStart && isRoomOngoing && ongoingRoomIsE2EE && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2 text-emerald-300 text-xs font-medium animate-fade-in">
                    <ShieldCheck size={15} className="shrink-0 text-emerald-400" />
                    <span>
                      {t("e2ee_active_notice", {
                        defaultValue:
                          "Cuộc họp đang diễn ra với mã hoá đầu cuối an toàn",
                      })}
                    </span>
                  </div>
                )}

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleJoin}
                    disabled={isJoining || isCheckingCanStart || !isPermissionChecked}
                    className="w-full py-3 rounded-xl font-semibold text-sm text-white bg-brand-600 hover:bg-brand-500 disabled:opacity-50 disabled:hover:bg-brand-600 shadow-lg shadow-brand-600/25 transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 flex justify-center items-center gap-2"
                  >
                    {isJoining || isCheckingCanStart ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : canStart ? (
                      t("start_button", { defaultValue: "Bắt đầu cuộc họp" })
                    ) : (
                      t("join_button")
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <p className="mt-4 text-center text-[11px] text-slate-500">
          {t("privacy_notice")}
        </p>
      </div>
    </div>
  );
}
