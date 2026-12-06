"use client";

import { useState, useEffect } from "react";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useGetSessionsQuery } from "@/lib/redux/api/usersApi";
import {
  X,
  Globe,
  Check,
  Monitor,
  Video,
  Radio,
  Sliders,
  Power,
  Loader2,
  RefreshCw,
  Download,
  Trash2,
  AlertTriangle,
  ArrowDownCircle,
} from "lucide-react";
import { toast } from "sonner";
import { DeviceSettings } from "./DeviceSettings";
import { RecordingSettings } from "./RecordingSettings";
import { PersonalMeetingSettings } from "./PersonalMeetingSettings";
import { useIsElectron } from "@/hooks/useIsElectron";
import { useDesktopUpdater } from "@/hooks/useDesktopUpdater";

interface SettingsDialogProps {
  onClose: () => void;
}

type Tab = "general" | "devices" | "recording" | "personal_meeting";

export default function SettingsDialog({ onClose }: SettingsDialogProps) {
  const t = useTranslations("settings");
  const currentLocale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<Tab>("general");
  const [selectedLocale, setSelectedLocale] = useState<"vi" | "en">(currentLocale as "vi" | "en");
  const [autoStart, setAutoStart] = useState<boolean>(false);
  const [initialAutoStart, setInitialAutoStart] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState(false);

  // Desktop app update & uninstall states
  const [appVersion, setAppVersion] = useState<string>("");
  const [isUpdateActionLoading, setIsUpdateActionLoading] = useState(false);
  const [showUninstallModal, setShowUninstallModal] = useState(false);
  const [clearDataOnUninstall, setClearDataOnUninstall] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [confirmForceUninstall, setConfirmForceUninstall] = useState(false);

  const isElectron = useIsElectron();
  const {
    hasUpdaterApi,
    state: updaterState,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  } = useDesktopUpdater();

  // Đọc trạng thái khởi động cùng Windows & thông tin app nếu đang ở desktop
  useEffect(() => {
    if (typeof window === "undefined") return;
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.getAutoStart) {
      electronAPI.getAutoStart().then((enabled: boolean) => {
        setAutoStart(!!enabled);
        setInitialAutoStart(!!enabled);
      });
    }
    if (electronAPI?.app?.getInfo) {
      electronAPI.app
        .getInfo()
        .then((info: { version?: string }) => {
          if (info?.version) setAppVersion(info.version);
        })
        .catch(() => {});
    }
  }, []);

  // Lấy dữ liệu sessions để hiển thị badge số lượng thiết bị ở Sidebar
  const { data: sessions } = useGetSessionsQuery();
  const otherSessionsCount = sessions?.otherDevices?.length ?? 0;
  const totalSessionsCount = sessions ? 1 + otherSessionsCount : 0;

  // Xử lý sự kiện nhấn phím ESC để đóng
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showUninstallModal) {
          if (!isUninstalling) {
            setShowUninstallModal(false);
            setConfirmForceUninstall(false);
          }
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose, showUninstallModal, isUninstalling]);

  const handleDesktopUpdateAction = async () => {
    setIsUpdateActionLoading(true);
    try {
      if (updaterState.status === "downloaded") {
        const res = await quitAndInstall();
        if (!res.ok && res.message) {
          toast.error(res.message);
        }
      } else if (updaterState.status === "available") {
        const res = await downloadUpdate();
        if (!res.ok && res.message) {
          toast.error(res.message);
        }
      } else {
        const res = await checkForUpdates();
        if (!res.ok && res.reason === "dev-mode") {
          toast.info(
            t("general.update_dev_notice", {
              defaultValue:
                "Tính năng cập nhật chỉ hoạt động trên bản cài đặt chính thức.",
            }),
          );
        } else if (!res.ok && res.message) {
          toast.error(res.message);
        } else if (res.state?.status === "not-available") {
          toast.success(
            t("general.update_up_to_date", {
              defaultValue: "Bạn đang sử dụng phiên bản mới nhất!",
            }),
          );
        }
      }
    } finally {
      setIsUpdateActionLoading(false);
    }
  };

  const handleConfirmUninstall = async (force = false) => {
    const uninstallFn =
      typeof window !== "undefined" ? (window as any).electronAPI?.app?.uninstall : null;
    if (!uninstallFn) {
      toast.error(
        t("general.uninstall_unsupported", {
          defaultValue: "Phiên bản ứng dụng hiện tại chưa hỗ trợ gỡ cài đặt trực tiếp.",
        }),
      );
      return;
    }

    setIsUninstalling(true);
    try {
      const res = await uninstallFn({
        clearData: clearDataOnUninstall,
        force,
      });

      if (!res?.ok) {
        if (res?.reason === "in-meeting") {
          setConfirmForceUninstall(true);
          return;
        }
        if (res?.reason === "dev-mode") {
          toast.info(
            res.message ||
              t("general.uninstall_dev_notice", {
                defaultValue: "Không thể gỡ cài đặt khi đang chạy ở chế độ phát triển.",
              }),
          );
        } else {
          toast.error(
            res?.message ||
              t("general.uninstall_failed", {
                defaultValue: "Không thể mở trình gỡ cài đặt.",
              }),
          );
        }
        return;
      }

      if (res.fallback === "windows-settings" && res.message) {
        toast.info(res.message);
      } else {
        toast.success(
          t("general.uninstall_launching", {
            defaultValue: "Đang mở trình gỡ cài đặt ToboMeet...",
          }),
        );
      }
      setShowUninstallModal(false);
      setConfirmForceUninstall(false);
    } catch (err: any) {
      toast.error(
        err?.message ||
          t("general.uninstall_failed", {
            defaultValue: "Không thể mở trình gỡ cài đặt.",
          }),
      );
    } finally {
      setIsUninstalling(false);
    }
  };

  const handleSaveGeneralSettings = async () => {
    setIsSaving(true);
    try {
      // 1. Lưu cấu hình Auto-start nếu ở Desktop
      if (isElectron && typeof window !== "undefined" && (window as any).electronAPI?.setAutoStart) {
        if (autoStart !== initialAutoStart) {
          await (window as any).electronAPI.setAutoStart(autoStart);
          setInitialAutoStart(autoStart);
        }
      }

      toast.success(t("saved_success", { defaultValue: "Đã lưu cài đặt thành công!" }));

      // 2. Chuyển đổi ngôn ngữ nếu có thay đổi
      if (selectedLocale !== currentLocale) {
        router.replace(pathname, { locale: selectedLocale });
      }

      onClose();
    } catch (err: any) {
      toast.error(
        err?.message ||
          t("save_error", { defaultValue: "Có lỗi xảy ra khi lưu cài đặt." }),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const [isPersonalMeetingHistory, setIsPersonalMeetingHistory] =
    useState(false);

  // Khi chuyển tab, reset trạng thái history
  useEffect(() => {
    if (activeTab !== "personal_meeting") {
      setIsPersonalMeetingHistory(false);
    }
  }, [activeTab]);

  const maxWidthClass =
    activeTab === "personal_meeting" && isPersonalMeetingHistory
      ? "max-w-5xl"
      : "max-w-3xl";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-md"
        onClick={onClose}
      />

      {/* Dialog */}
      <div
        className={`relative bg-white border border-slate-200/60 rounded-3xl shadow-[0_32px_64px_rgba(15,23,42,0.18)] w-full ${maxWidthClass} h-[85vh] max-h-[700px] overflow-hidden flex flex-col md:flex-row animate-scale-in transition-all duration-300`}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-20 w-8 h-8 rounded-full bg-slate-100/80 hover:bg-slate-200/80 border border-slate-200/30 flex items-center justify-center transition-all duration-200 hover:rotate-90 active:scale-90"
        >
          <X className="w-4 h-4 text-slate-600" />
        </button>

        {/* Left Sidebar */}
        <aside className="w-full md:w-56 bg-slate-50/70 border-b md:border-b-0 md:border-r border-slate-100 p-4 flex flex-col gap-6 flex-shrink-0 select-none">
          <div className="px-2 pt-2">
            <h2 className="text-xl font-black text-slate-800 tracking-tight">
              {t("title")}
            </h2>
          </div>

          <nav className="flex flex-row md:flex-col gap-1.5">
            <button
              onClick={() => setActiveTab("general")}
              className={`flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-250 w-full text-left cursor-pointer
                ${activeTab === "general" ? "bg-linear-to-r from-brand-500 to-indigo-600 text-white shadow-lg shadow-brand-500/25 scale-[1.02]" : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900"}`}
            >
              <Sliders className="w-4 h-4" />
              <span>{t("tabs.general", { defaultValue: "Cài đặt chung" })}</span>
            </button>

            <button
              onClick={() => setActiveTab("devices")}
              className={`flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-250 w-full text-left
                ${activeTab === "devices" ? "bg-linear-to-r from-brand-500 to-indigo-600 text-white shadow-lg shadow-brand-500/25 scale-[1.02]" : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900"}`}
            >
              <Monitor className="w-4 h-4" />
              <span>{t("tabs.devices")}</span>
              {totalSessionsCount > 0 && (
                <span
                  className={`ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded-full ${activeTab === "devices" ? "bg-white/20 text-white" : "bg-brand-100 text-brand-600"}`}
                >
                  {totalSessionsCount}
                </span>
              )}
            </button>

            {/* TAB GHI HINH CHI HIEN THI KHI O DESKTOP APP */}
            {isElectron && (
              <button
                onClick={() => setActiveTab("recording")}
                className={`flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-250 w-full text-left
                  ${activeTab === "recording" ? "bg-linear-to-r from-brand-500 to-indigo-600 text-white shadow-lg shadow-brand-500/25 scale-[1.02]" : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900"}`}
              >
                <Video className="w-4 h-4" />
                <span>{t("tabs.recording")}</span>
              </button>
            )}

            {/* TAB CUOC HOP CA NHAN */}
            <button
              onClick={() => setActiveTab("personal_meeting")}
              className={`flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-250 w-full text-left
                ${activeTab === "personal_meeting" ? "bg-linear-to-r from-brand-500 to-indigo-600 text-white shadow-lg shadow-brand-500/25 scale-[1.02]" : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900"}`}
            >
              <Video className="w-4 h-4" />
              <span>{t("tabs.personal_meeting", { defaultValue: "Cuộc họp cá nhân" })}</span>
            </button>
          </nav>
        </aside>

        {/* Right Content Area */}
        <main className="flex-1 overflow-hidden flex flex-col">
          {/* ── Tab Cài đặt chung (General Settings) ───────────────────────── */}
          {activeTab === "general" && (
            <div className="flex-1 p-8 overflow-y-auto flex flex-col gap-6 animate-fade-in">
              <div>
                <h3 className="text-lg font-bold text-slate-800 tracking-tight">
                  {t("tabs.general", { defaultValue: "Cài đặt chung" })}
                </h3>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  {t("general.desc", {
                    defaultValue:
                      "Quản lý tùy chọn ngôn ngữ hiển thị và chế độ khởi chạy ứng dụng.",
                  })}
                </p>
              </div>

              {/* Mục 1: Ngôn ngữ hiển thị */}
              <div className="flex flex-col gap-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-700">
                    {t("language.header", { defaultValue: "Ngôn ngữ hiển thị" })}
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {t("general.language_desc", {
                      defaultValue:
                        "Chọn ngôn ngữ bạn muốn sử dụng trên toàn bộ hệ thống.",
                    })}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
                  {/* Tiếng Việt */}
                  <button
                    type="button"
                    onClick={() => setSelectedLocale("vi")}
                    className={`group relative flex items-center justify-between px-4 py-3.5 rounded-2xl border text-sm font-semibold transition-all duration-200 text-left w-full cursor-pointer
                      ${
                        selectedLocale === "vi"
                          ? "border-brand-500 bg-brand-50/20 text-brand-600 shadow-sm"
                          : "border-slate-200 text-slate-700 bg-white hover:bg-slate-50 hover:border-slate-300"
                      }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-6 rounded-md overflow-hidden shadow-xs border border-slate-100 shrink-0">
                        <svg viewBox="0 0 30 20" className="w-full h-full object-cover">
                          <rect width="30" height="20" fill="#da251d" />
                          <polygon
                            points="15,4 16.17,7.62 20,7.62 16.9,9.88 18.08,13.5 15,11.25 11.92,13.5 13.1,9.88 10,7.62 13.83,7.62"
                            fill="#ffff00"
                          />
                        </svg>
                      </div>
                      <div className="flex flex-col">
                        <span className="font-bold text-slate-800">
                          {t("language.vietnamese", { defaultValue: "Tiếng Việt" })}
                        </span>
                        <span className="text-[11px] text-slate-400 font-normal">Vietnamese</span>
                      </div>
                    </div>
                    <div>
                      {selectedLocale === "vi" ? (
                        <div className="w-5 h-5 rounded-full bg-brand-500 flex items-center justify-center text-white shadow-xs">
                          <Check className="w-3 h-3 stroke-[3]" />
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded-full border border-slate-300" />
                      )}
                    </div>
                  </button>

                  {/* English */}
                  <button
                    type="button"
                    onClick={() => setSelectedLocale("en")}
                    className={`group relative flex items-center justify-between px-4 py-3.5 rounded-2xl border text-sm font-semibold transition-all duration-200 text-left w-full cursor-pointer
                      ${
                        selectedLocale === "en"
                          ? "border-brand-500 bg-brand-50/20 text-brand-600 shadow-sm"
                          : "border-slate-200 text-slate-700 bg-white hover:bg-slate-50 hover:border-slate-300"
                      }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-6 rounded-md overflow-hidden shadow-xs border border-slate-100 shrink-0">
                        <svg viewBox="0 0 52 39" className="w-full h-full object-cover">
                          <rect width="52" height="39" fill="#ffffff" />
                          <path
                            d="M0,1.5 h52 M0,7.5 h52 M0,13.5 h52 M0,19.5 h52 M0,25.5 h52 M0,31.5 h52 M0,37.5 h52"
                            stroke="#b22234"
                            strokeWidth="3"
                          />
                          <rect width="22" height="21" fill="#3c3b6e" />
                          <path
                            d="
                            M2.5,3 h0.1 M7,3 h0.1 M11.5,3 h0.1 M16,3 h0.1 M20.5,3 h0.1
                            M4.5,6.5 h0.1 M9,6.5 h0.1 M13.5,6.5 h0.1 M18,6.5 h0.1
                            M2.5,10 h0.1 M7,10 h0.1 M11.5,10 h0.1 M16,10 h0.1 M20.5,10 h0.1
                            M4.5,13.5 h0.1 M9,13.5 h0.1 M13.5,13.5 h0.1 M18,13.5 h0.1
                            M2.5,17 h0.1 M7,17 h0.1 M11.5,17 h0.1 M16,17 h0.1 M20.5,17 h0.1
                          "
                            stroke="#ffffff"
                            strokeWidth="2"
                            strokeLinecap="round"
                          />
                        </svg>
                      </div>
                      <div className="flex flex-col">
                        <span className="font-bold text-slate-800">
                          {t("language.english", { defaultValue: "English (US)" })}
                        </span>
                        <span className="text-[11px] text-slate-400 font-normal">English</span>
                      </div>
                    </div>
                    <div>
                      {selectedLocale === "en" ? (
                        <div className="w-5 h-5 rounded-full bg-brand-500 flex items-center justify-center text-white shadow-xs">
                          <Check className="w-3 h-3 stroke-[3]" />
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded-full border border-slate-300" />
                      )}
                    </div>
                  </button>
                </div>
              </div>

              {/* Mục 2: Khởi động cùng hệ thống (Desktop Only) */}
              {isElectron && (
                <div className="flex flex-col gap-3 pt-4 border-t border-slate-100">
                  <div>
                    <h4 className="text-sm font-bold text-slate-700">
                      {t("general.startup_header", {
                        defaultValue: "Khởi động cùng hệ thống",
                      })}
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {t("general.startup_desc", {
                        defaultValue:
                          "Tùy chọn mở và chạy ứng dụng khi khởi động máy tính.",
                      })}
                    </p>
                  </div>

                  <div className="flex items-center justify-between p-4 rounded-2xl border border-slate-200/80 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                    <div className="flex items-center gap-3.5 pr-4">
                      <div className="w-9 h-9 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">
                        <Power className="w-4.5 h-4.5" />
                      </div>
                      <span className="text-sm font-bold text-slate-800">
                        {t("general.auto_start_label", {
                          defaultValue: "Mở ứng dụng khi khởi động máy",
                        })}
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoStart}
                      onClick={() => setAutoStart(!autoStart)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        autoStart ? "bg-brand-600" : "bg-slate-300"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                          autoStart ? "translate-x-5" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}

              {/* Mục 3: Cập nhật ứng dụng (Desktop Only) */}
              {isElectron && hasUpdaterApi && (
                <div className="flex flex-col gap-3 pt-4 border-t border-slate-100">
                  <div>
                    <h4 className="text-sm font-bold text-slate-700">
                      {t("general.update_header", {
                        defaultValue: "Cập nhật ứng dụng",
                      })}
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {t("general.update_desc", {
                        defaultValue:
                          "Kiểm tra và cài đặt phiên bản mới nhất của ToboMeet Desktop.",
                      })}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border border-slate-200/80 bg-slate-50/50">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          updaterState.status === "available" ||
                          updaterState.status === "downloaded"
                            ? "bg-emerald-50 text-emerald-600"
                            : "bg-brand-50 text-brand-600"
                        }`}
                      >
                        <ArrowDownCircle className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-800">
                            ToboMeet Desktop v
                            {appVersion || updaterState.currentVersion || "0.1.0"}
                          </span>
                          {updaterState.availableVersion && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              v{updaterState.availableVersion}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {updaterState.status === "checking"
                            ? t("general.update_status_checking", {
                                defaultValue: "Đang kiểm tra bản cập nhật...",
                              })
                            : updaterState.status === "available"
                              ? t("general.update_status_available", {
                                  version: updaterState.availableVersion || "",
                                  defaultValue: `Đã có phiên bản mới v${updaterState.availableVersion || ""}`,
                                })
                              : updaterState.status === "downloading"
                                ? t("general.update_status_downloading", {
                                    progress: updaterState.progress,
                                    defaultValue: `Đang tải bản cập nhật (${updaterState.progress}%)...`,
                                  })
                                : updaterState.status === "downloaded"
                                  ? t("general.update_status_downloaded", {
                                      defaultValue:
                                        "Đã tải xong — sẵn sàng khởi động lại để cài đặt.",
                                    })
                                  : updaterState.status === "not-available"
                                    ? t("general.update_up_to_date", {
                                        defaultValue:
                                          "Bạn đang sử dụng phiên bản mới nhất.",
                                      })
                                    : updaterState.status === "error"
                                      ? updaterState.error ||
                                        t("general.update_status_error", {
                                          defaultValue:
                                            "Kiểm tra cập nhật thất bại.",
                                        })
                                      : t("general.update_status_idle", {
                                          defaultValue:
                                            "Tự động kiểm tra bản mới khi mở ứng dụng.",
                                        })}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={
                        isUpdateActionLoading ||
                        updaterState.status === "checking" ||
                        updaterState.status === "downloading"
                      }
                      onClick={handleDesktopUpdateAction}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 transition-all cursor-pointer disabled:opacity-50 ${
                        updaterState.status === "downloaded"
                          ? "bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs"
                          : updaterState.status === "available"
                            ? "bg-brand-600 hover:bg-brand-500 text-white shadow-xs"
                            : "bg-white hover:bg-slate-100 text-slate-700 border border-slate-200"
                      }`}
                    >
                      {isUpdateActionLoading ||
                      updaterState.status === "checking" ||
                      updaterState.status === "downloading" ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : updaterState.status === "available" ? (
                        <Download className="w-3.5 h-3.5" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {updaterState.status === "downloaded"
                          ? t("general.update_btn_install", {
                              defaultValue: "Khởi động lại & Cài đặt",
                            })
                          : updaterState.status === "available"
                            ? t("general.update_btn_download", {
                                defaultValue: "Tải bản cập nhật",
                              })
                            : updaterState.status === "downloading"
                              ? `${updaterState.progress}%`
                              : t("general.update_btn_check", {
                                  defaultValue: "Kiểm tra cập nhật",
                                })}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* Mục 4: Gỡ cài đặt ứng dụng (Desktop Only - Danger Zone) */}
              {isElectron && (
                <div className="flex flex-col gap-3 pt-4 border-t border-slate-100">
                  <div>
                    <h4 className="text-sm font-bold text-red-600">
                      {t("general.uninstall_header", {
                        defaultValue: "Gỡ cài đặt ứng dụng",
                      })}
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {t("general.uninstall_desc", {
                        defaultValue:
                          "Xóa hoàn toàn ứng dụng ToboMeet Desktop khỏi máy tính của bạn.",
                      })}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border border-red-200/70 bg-red-50/40">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-red-100/80 text-red-600 flex items-center justify-center shrink-0">
                        <Trash2 className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-800">
                          {t("general.uninstall_title", {
                            defaultValue: "Gỡ cài đặt ToboMeet Desktop",
                          })}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {t("general.uninstall_hint", {
                            defaultValue:
                              "Ứng dụng sẽ đóng lại và khởi chạy trình gỡ cài đặt của hệ thống.",
                          })}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setConfirmForceUninstall(false);
                        setShowUninstallModal(true);
                      }}
                      className="px-3.5 py-2 rounded-xl border border-red-300 bg-white hover:bg-red-600 hover:text-white hover:border-red-600 text-red-600 text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>
                        {t("general.uninstall_btn", {
                          defaultValue: "Xóa ứng dụng",
                        })}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* Nút Lưu bên dưới */}
              <div className="mt-auto pt-6 border-t border-slate-100 flex items-center justify-end gap-3 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {t("cancel", { defaultValue: "Hủy bỏ" })}
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleSaveGeneralSettings}
                  className="px-6 py-2.5 rounded-xl bg-linear-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white text-sm font-bold shadow-md shadow-brand-500/20 active:scale-[0.98] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSaving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4 stroke-[2.5]" />
                  )}
                  <span>{t("save", { defaultValue: "Lưu thay đổi" })}</span>
                </button>
              </div>
            </div>
          )}

          {/* ── Tab Devices ───────────────────────────────────────────────── */}
          {activeTab === "devices" && (
            <DeviceSettings t={t} currentLocale={currentLocale} />
          )}

          {/* Tab Ghi hinh */}
          {activeTab === "recording" && <RecordingSettings />}

          {/* Tab Cuộc họp cá nhân */}
          {activeTab === "personal_meeting" && (
            <PersonalMeetingSettings
              onClose={onClose}
              isViewingHistory={isPersonalMeetingHistory}
              onToggleHistory={setIsPersonalMeetingHistory}
            />
          )}
        </main>
      </div>

      {/* Modal xác nhận gỡ cài đặt ứng dụng Desktop */}
      {showUninstallModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => {
              if (!isUninstalling) {
                setShowUninstallModal(false);
                setConfirmForceUninstall(false);
              }
            }}
          />
          <div className="relative bg-white border border-slate-200 rounded-3xl shadow-2xl w-full max-w-md p-6 flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-800">
                  {t("general.uninstall_confirm_title", {
                    defaultValue: "Xác nhận gỡ cài đặt ToboMeet?",
                  })}
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  {t("general.uninstall_confirm_desc", {
                    defaultValue:
                      "Ứng dụng sẽ tự động tắt tính năng khởi động cùng Windows, đóng lại ngay lập tức và mở trình gỡ cài đặt của hệ thống.",
                  })}
                </p>
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={clearDataOnUninstall}
                onChange={(e) => setClearDataOnUninstall(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-red-600 focus:ring-red-500 cursor-pointer"
              />
              <span className="text-xs text-slate-600 leading-relaxed">
                {t("general.uninstall_clear_data", {
                  defaultValue:
                    "Xóa dữ liệu đăng nhập và bộ nhớ đệm cục bộ trước khi gỡ cài đặt",
                })}
              </span>
            </label>

            {confirmForceUninstall && (
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  {t("general.uninstall_in_meeting_warning", {
                    defaultValue:
                      "Bạn đang ở trong một cuộc họp. Nếu tiếp tục, cuộc họp sẽ bị ngắt kết nối ngay lập tức.",
                  })}
                </span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isUninstalling}
                onClick={() => {
                  setShowUninstallModal(false);
                  setConfirmForceUninstall(false);
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
              >
                {t("cancel", { defaultValue: "Hủy bỏ" })}
              </button>
              <button
                type="button"
                disabled={isUninstalling}
                onClick={() => handleConfirmUninstall(confirmForceUninstall)}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold flex items-center gap-2 shadow-sm shadow-red-600/20 transition-all cursor-pointer disabled:opacity-50"
              >
                {isUninstalling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {confirmForceUninstall
                    ? t("general.uninstall_force_confirm", {
                        defaultValue: "Rời họp & Gỡ ngay",
                      })
                    : t("general.uninstall_confirm_btn", {
                        defaultValue: "Xác nhận gỡ cài đặt",
                      })}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
