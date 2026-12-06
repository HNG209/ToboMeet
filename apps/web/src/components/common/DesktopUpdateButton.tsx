"use client";

import React, { useState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  ArrowDownCircle,
  Download,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useDesktopUpdater } from "@/hooks/useDesktopUpdater";

const PROMPTED_VERSION_KEY = "tobomeet_update_prompted_version";
const DOWNLOADED_PROMPTED_KEY = "tobomeet_update_downloaded_version";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${kb.toFixed(0)} KB`;
}

export default function DesktopUpdateButton() {
  const t = useTranslations("desktop_update");
  const {
    isElectron,
    hasUpdaterApi,
    state,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  } = useDesktopUpdater();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmForceMeeting, setConfirmForceMeeting] = useState(false);
  const prevStatusRef = useRef(state.status);

  // Tự động mở hộp thoại xác nhận khi phát hiện bản cập nhật mới (1 lần / phiên / version)
  useEffect(() => {
    if (!isElectron || !hasUpdaterApi) return;

    if (state.status === "available" && state.availableVersion) {
      const prompted =
        typeof window !== "undefined"
          ? sessionStorage.getItem(PROMPTED_VERSION_KEY)
          : null;
      if (prompted !== state.availableVersion) {
        if (typeof window !== "undefined") {
          sessionStorage.setItem(PROMPTED_VERSION_KEY, state.availableVersion);
        }
        setConfirmForceMeeting(false);
        setIsModalOpen(true);
      }
    }

    // Tự động mở lại hộp thoại xác nhận cài đặt khi vừa tải xong
    if (
      state.status === "downloaded" &&
      state.availableVersion &&
      prevStatusRef.current === "downloading"
    ) {
      const promptedDownloaded =
        typeof window !== "undefined"
          ? sessionStorage.getItem(DOWNLOADED_PROMPTED_KEY)
          : null;
      if (promptedDownloaded !== state.availableVersion) {
        if (typeof window !== "undefined") {
          sessionStorage.setItem(DOWNLOADED_PROMPTED_KEY, state.availableVersion);
        }
        setConfirmForceMeeting(false);
        setIsModalOpen(true);
      }
    }

    prevStatusRef.current = state.status;
  }, [isElectron, hasUpdaterApi, state.status, state.availableVersion]);

  // Nhấn ESC để đóng modal
  useEffect(() => {
    if (!isModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsModalOpen(false);
        setConfirmForceMeeting(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen]);

  if (!isElectron || !hasUpdaterApi) {
    return null;
  }

  const handleHeaderButtonClick = async () => {
    setConfirmForceMeeting(false);
    setIsModalOpen(true);

    // Nếu đang ở trạng thái idle, tự động dò bản mới luôn khi người dùng bấm nút trên header
    if (state.status === "idle") {
      await handleCheckForUpdates();
    }
  };

  const handleCheckForUpdates = async () => {
    setIsSubmitting(true);
    try {
      const res = await checkForUpdates();
      if (!res.ok && res.reason === "dev-mode") {
        toast.info(
          t("dev_mode_notice", {
            defaultValue:
              "Tính năng cập nhật chỉ hoạt động trên bản cài đặt chính thức (packaged build).",
          }),
        );
      } else if (!res.ok && res.message) {
        toast.error(res.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDownload = async () => {
    setIsSubmitting(true);
    try {
      const res = await downloadUpdate();
      if (!res.ok && res.message) {
        toast.error(res.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmInstall = async (force = false) => {
    setIsSubmitting(true);
    try {
      const res = await quitAndInstall({ force });
      if (!res.ok) {
        if (res.reason === "in-meeting") {
          setConfirmForceMeeting(true);
          return;
        }
        toast.error(
          res.message ||
            t("install_failed", {
              defaultValue: "Không thể khởi động lại để cài đặt bản cập nhật.",
            }),
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderHeaderButton = () => {
    if (state.status === "downloaded") {
      return (
        <button
          type="button"
          onClick={handleHeaderButtonClick}
          className="relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm shadow-emerald-600/25 transition-all active:scale-95 cursor-pointer"
          title={t("tooltip_ready", {
            version: state.availableVersion || "",
            defaultValue: `Đã tải xong v${state.availableVersion || ""} — Bấm để cài đặt`,
          })}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">
            {t("btn_install_short", { defaultValue: "Cài đặt" })}
          </span>
          <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-300 rounded-full animate-ping" />
          <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-400 rounded-full border-2 border-white" />
        </button>
      );
    }

    if (state.status === "downloading") {
      return (
        <button
          type="button"
          onClick={handleHeaderButtonClick}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-brand-50 hover:bg-brand-100 text-brand-700 border border-brand-200/80 text-xs font-bold transition-colors cursor-pointer"
          title={t("tooltip_downloading", {
            progress: state.progress,
            defaultValue: `Đang tải bản cập nhật (${state.progress}%)`,
          })}
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" />
          <span>{state.progress}%</span>
        </button>
      );
    }

    if (state.status === "available") {
      return (
        <button
          type="button"
          onClick={handleHeaderButtonClick}
          className="relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold transition-all active:scale-95 cursor-pointer"
          title={t("tooltip_available", {
            version: state.availableVersion || "",
            defaultValue: `Có bản cập nhật mới v${state.availableVersion || ""}`,
          })}
        >
          <ArrowDownCircle className="w-4 h-4 text-emerald-600" />
          <span className="hidden sm:inline">
            {t("btn_update_short", { defaultValue: "Cập nhật" })}
          </span>
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-emerald-500 rounded-full border border-white ring-2 ring-emerald-500/25" />
        </button>
      );
    }

    if (state.status === "checking") {
      return (
        <button
          type="button"
          onClick={handleHeaderButtonClick}
          className="relative p-2 rounded-full bg-slate-100 text-brand-600 transition-colors focus:outline-none cursor-pointer"
          title={t("tooltip_checking", {
            defaultValue: "Đang kiểm tra cập nhật...",
          })}
        >
          <RefreshCw className="w-4.5 h-4.5 animate-spin" />
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={handleHeaderButtonClick}
        className="relative p-2 rounded-full hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition-colors focus:outline-none cursor-pointer"
        title={t("tooltip_default", {
          version: state.currentVersion || "",
          defaultValue: `Cập nhật ứng dụng${state.currentVersion ? ` (v${state.currentVersion})` : ""}`,
        })}
      >
        <ArrowDownCircle className="w-5 h-5" />
        {state.status === "error" && (
          <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-amber-500 rounded-full border border-white" />
        )}
      </button>
    );
  };

  return (
    <>
      {renderHeaderButton()}

      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-slate-950/40 backdrop-blur-xs"
            onClick={() => {
              setIsModalOpen(false);
              setConfirmForceMeeting(false);
            }}
          />

          {/* Modal Card */}
          <div className="relative bg-white border border-slate-200/70 rounded-3xl shadow-[0_24px_60px_rgba(15,23,42,0.22)] w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150 select-text">
            {/* Close Button */}
            <button
              type="button"
              onClick={() => {
                setIsModalOpen(false);
                setConfirmForceMeeting(false);
              }}
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="p-6 flex flex-col gap-5">
              {/* Header */}
              <div className="flex items-start gap-3.5 pr-8">
                <div
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                    state.status === "downloaded"
                      ? "bg-emerald-50 text-emerald-600"
                      : state.status === "error"
                        ? "bg-amber-50 text-amber-600"
                        : "bg-brand-50 text-brand-600"
                  }`}
                >
                  {state.status === "available" ? (
                    <Sparkles className="w-5 h-5" />
                  ) : state.status === "downloading" ? (
                    <Download className="w-5 h-5 animate-bounce" />
                  ) : state.status === "downloaded" ? (
                    <CheckCircle2 className="w-5 h-5" />
                  ) : state.status === "error" ? (
                    <AlertTriangle className="w-5 h-5" />
                  ) : state.status === "checking" ? (
                    <RefreshCw className="w-5 h-5 animate-spin" />
                  ) : (
                    <ArrowDownCircle className="w-5 h-5" />
                  )}
                </div>

                <div className="min-w-0">
                  <h3 className="text-base font-extrabold text-slate-800 tracking-tight">
                    {state.status === "available"
                      ? t("modal_available_title", {
                          defaultValue: "Có bản cập nhật mới!",
                        })
                      : state.status === "downloading"
                        ? t("modal_downloading_title", {
                            defaultValue: "Đang tải bản cập nhật...",
                          })
                        : state.status === "downloaded"
                          ? t("modal_downloaded_title", {
                              defaultValue: "Sẵn sàng cài đặt bản mới",
                            })
                          : t("modal_default_title", {
                              defaultValue: "Cập nhật ToboMeet Desktop",
                            })}
                  </h3>

                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <span className="text-xs font-semibold text-slate-500">
                      v{state.currentVersion || "0.1.0"}
                    </span>
                    {state.availableVersion && (
                      <>
                        <span className="text-xs text-slate-300">→</span>
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                          v{state.availableVersion}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Body by Status */}
              {state.status === "checking" && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center gap-3 text-sm text-slate-600">
                  <Loader2 className="w-4 h-4 animate-spin text-brand-600 shrink-0" />
                  <span>
                    {t("checking_desc", {
                      defaultValue: "Đang kiểm tra phiên bản mới nhất...",
                    })}
                  </span>
                </div>
              )}

              {state.status === "available" && (
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {t("available_confirm_desc", {
                      version: state.availableVersion || "",
                      defaultValue: `Phiên bản ToboMeet v${state.availableVersion || ""} đã sẵn sàng. Bạn có muốn tải xuống bản cập nhật này ngay bây giờ không?`,
                    })}
                  </p>
                  {state.releaseNotes && (
                    <div className="max-h-36 overflow-y-auto p-3.5 rounded-2xl bg-slate-50 border border-slate-200/70 text-xs text-slate-600 whitespace-pre-line leading-relaxed">
                      <p className="font-bold text-slate-700 mb-1">
                        {t("release_notes", { defaultValue: "Nội dung cập nhật:" })}
                      </p>
                      {state.releaseNotes}
                    </div>
                  )}
                </div>
              )}

              {state.status === "downloading" && (
                <div className="flex flex-col gap-2.5 p-4 rounded-2xl bg-slate-50 border border-slate-100">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>
                      {t("downloading_progress", {
                        defaultValue: "Tiến trình tải xuống",
                      })}
                    </span>
                    <span className="text-brand-600">{state.progress}%</span>
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-linear-to-r from-brand-500 to-indigo-600 transition-all duration-300"
                      style={{ width: `${state.progress}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      {formatBytes(state.transferred)} / {formatBytes(state.total)}
                    </span>
                    {state.bytesPerSecond > 0 && (
                      <span>{formatBytes(state.bytesPerSecond)}/s</span>
                    )}
                  </div>
                </div>
              )}

              {state.status === "downloaded" && (
                <div className="flex flex-col gap-3">
                  <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200/70 text-sm text-emerald-900 leading-relaxed">
                    {t("downloaded_desc", {
                      version: state.availableVersion || "",
                      defaultValue: `Bản cập nhật v${state.availableVersion || ""} đã tải xuống hoàn tất. Ứng dụng sẽ khởi động lại để cài đặt phiên bản mới.`,
                    })}
                  </div>

                  {confirmForceMeeting && (
                    <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        {t("in_meeting_warning", {
                          defaultValue:
                            "Bạn đang ở trong một cuộc họp. Nếu cài đặt ngay bây giờ, cuộc họp sẽ bị ngắt kết nối.",
                        })}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {(state.status === "idle" || state.status === "not-available") && (
                <div className="flex flex-col gap-2.5">
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    <div className="text-sm text-slate-700 font-medium">
                      {t("up_to_date", {
                        defaultValue: "Bạn đang sử dụng phiên bản mới nhất.",
                      })}
                    </div>
                  </div>
                  {state.isDev && (
                    <p className="text-xs text-slate-400 px-1">
                      {t("dev_mode_hint", {
                        defaultValue:
                          "Đang chạy ở chế độ phát triển (dev mode). Tự động cập nhật sẽ hoạt động trên bản cài đặt chính thức.",
                      })}
                    </p>
                  )}
                </div>
              )}

              {state.status === "error" && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200/80 text-xs text-amber-900 leading-relaxed">
                  <p className="font-bold mb-1">
                    {t("error_title", { defaultValue: "Không thể hoàn tất cập nhật" })}
                  </p>
                  <p className="break-words">{state.error}</p>
                </div>
              )}

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                {state.status === "available" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      {t("btn_later", { defaultValue: "Để sau" })}
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={handleConfirmDownload}
                      className="px-4 py-2 rounded-xl bg-linear-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white text-xs font-bold shadow-sm shadow-brand-500/20 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {t("btn_confirm_download", {
                          defaultValue: "Tải xuống bản cập nhật",
                        })}
                      </span>
                    </button>
                  </>
                )}

                {state.status === "downloading" && (
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    {t("btn_minimize_download", {
                      defaultValue: "Thu gọn (tải ngầm)",
                    })}
                  </button>
                )}

                {state.status === "downloaded" && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setIsModalOpen(false);
                        setConfirmForceMeeting(false);
                      }}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      {t("btn_later", { defaultValue: "Để sau" })}
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => handleConfirmInstall(confirmForceMeeting)}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm shadow-emerald-600/20 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {confirmForceMeeting
                          ? t("btn_force_install", {
                              defaultValue: "Rời họp & Cài đặt ngay",
                            })
                          : t("btn_restart_install", {
                              defaultValue: "Khởi động lại & Cài đặt",
                            })}
                      </span>
                    </button>
                  </>
                )}

                {(state.status === "idle" ||
                  state.status === "not-available" ||
                  state.status === "checking") && (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      {t("btn_close", { defaultValue: "Đóng" })}
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || state.status === "checking"}
                      onClick={handleCheckForUpdates}
                      className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {state.status === "checking" ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {t("btn_check_now", { defaultValue: "Kiểm tra cập nhật" })}
                      </span>
                    </button>
                  </>
                )}

                {state.status === "error" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      {t("btn_close", { defaultValue: "Đóng" })}
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={
                        state.availableVersion
                          ? handleConfirmDownload
                          : handleCheckForUpdates
                      }
                      className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{t("btn_retry", { defaultValue: "Thử lại" })}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

