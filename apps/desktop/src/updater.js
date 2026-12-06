const fs = require("fs");
const path = require("path");
const { app, ipcMain } = require("electron");
const { autoUpdater } = require("electron-updater");
const { isDev } = require("./constants");
const { getMainWindow, getMeetingWindow } = require("./windowManager");
const { hasPendingRecordingExports } = require("./recording");

const INITIAL_CHECK_DELAY_MS = 8 * 1000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

let initialCheckTimer = null;
let periodicCheckTimer = null;
let isInitialized = false;
let isManualCheck = false;
let onPrepareQuitCallback = null;

let updateState = {
  status: "idle", // "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error"
  currentVersion: app.getVersion(),
  availableVersion: null,
  releaseNotes: null,
  releaseDate: null,
  progress: 0,
  bytesPerSecond: 0,
  transferred: 0,
  total: 0,
  error: null,
  checkedAt: null,
  isDev,
};

function normalizeReleaseNotes(releaseNotes) {
  if (!releaseNotes) return null;

  let raw = "";
  if (typeof releaseNotes === "string") {
    raw = releaseNotes;
  } else if (Array.isArray(releaseNotes)) {
    raw = releaseNotes
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const header = item.version ? `v${item.version}\n` : "";
          return `${header}${item.note || ""}`;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
  }

  if (!raw) return null;

  // Strip basic HTML tags returned by GitHub Releases API while keeping line breaks
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function broadcastUpdateState() {
  const payload = { ...updateState, currentVersion: app.getVersion(), isDev };
  const windows = [getMainWindow(), getMeetingWindow()];
  for (const win of windows) {
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send("updater:status", payload);
    }
  }
}

function setUpdateState(partial) {
  updateState = {
    ...updateState,
    ...partial,
    currentVersion: app.getVersion(),
    isDev,
  };
  broadcastUpdateState();
}

function isUserInMeeting() {
  const meetingWin = getMeetingWindow();
  if (meetingWin && !meetingWin.isDestroyed()) {
    return true;
  }
  const mainWin = getMainWindow();
  if (mainWin && !mainWin.isDestroyed() && mainWin.webContents) {
    const currentUrl = mainWin.webContents.getURL() || "";
    if (currentUrl.includes("/meeting")) {
      return true;
    }
  }
  return false;
}

function hasDevUpdateConfig() {
  return fs.existsSync(path.join(app.getAppPath(), "dev-app-update.yml"));
}

async function checkForUpdates({ manual = false } = {}) {
  if (isDev && !hasDevUpdateConfig()) {
    if (manual) {
      setUpdateState({
        status: "not-available",
        error: null,
        checkedAt: Date.now(),
      });
    }
    return {
      ok: false,
      reason: "dev-mode",
      message: "Auto-update chỉ hoạt động trên bản cài đặt chính thức (packaged build).",
      state: { ...updateState },
    };
  }

  if (
    updateState.status === "checking" ||
    updateState.status === "downloading" ||
    updateState.status === "downloaded"
  ) {
    return { ok: true, state: { ...updateState } };
  }

  isManualCheck = manual;

  try {
    await autoUpdater.checkForUpdates();
    return { ok: true, state: { ...updateState } };
  } catch (err) {
    const message = err?.message || "Không thể kiểm tra bản cập nhật.";
    console.warn("[Updater] checkForUpdates failed:", message);
    if (manual) {
      setUpdateState({
        status: "error",
        error: message,
        checkedAt: Date.now(),
      });
    } else if (updateState.status === "checking") {
      setUpdateState({
        status: "idle",
        error: null,
      });
    }
    return { ok: false, reason: "check-failed", message, state: { ...updateState } };
  }
}

async function downloadUpdate() {
  if (isDev && !hasDevUpdateConfig()) {
    return {
      ok: false,
      reason: "dev-mode",
      message: "Auto-update chỉ hoạt động trên bản cài đặt chính thức.",
    };
  }

  if (updateState.status === "downloading") {
    return { ok: true, state: { ...updateState } };
  }

  if (updateState.status === "downloaded") {
    return { ok: true, state: { ...updateState } };
  }

  if (updateState.status !== "available" && updateState.status !== "error") {
    return {
      ok: false,
      reason: "no-update-available",
      message: "Hiện không có bản cập nhật nào để tải xuống.",
    };
  }

  try {
    setUpdateState({
      status: "downloading",
      progress: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
      error: null,
    });
    await autoUpdater.downloadUpdate();
    return { ok: true, state: { ...updateState } };
  } catch (err) {
    const message = err?.message || "Không thể tải xuống bản cập nhật.";
    console.error("[Updater] downloadUpdate failed:", message);
    setUpdateState({
      status: "error",
      error: message,
    });
    return { ok: false, reason: "download-failed", message, state: { ...updateState } };
  }
}

function quitAndInstall({ force = false } = {}) {
  if (updateState.status !== "downloaded") {
    return {
      ok: false,
      reason: "not-downloaded",
      message: "Bản cập nhật chưa được tải xong.",
    };
  }

  if (hasPendingRecordingExports()) {
    return {
      ok: false,
      reason: "recording-export-pending",
      message: "Đang xuất video ghi hình, vui lòng đợi hoàn tất trước khi cập nhật.",
    };
  }

  if (!force && isUserInMeeting()) {
    return {
      ok: false,
      reason: "in-meeting",
      message: "Bạn đang ở trong cuộc họp. Vui lòng rời phòng họp hoặc xác nhận thoát để cập nhật.",
    };
  }

  console.log("[Updater] Preparing to quit and install update...");
  stopAutoUpdateSchedule();

  if (typeof onPrepareQuitCallback === "function") {
    try {
      onPrepareQuitCallback();
    } catch (err) {
      console.warn("[Updater] Error in prepareQuit callback:", err);
    }
  }

  setImmediate(() => {
    autoUpdater.quitAndInstall(false, true);
  });

  return { ok: true };
}

function setupUpdaterIpc({ onPrepareQuit } = {}) {
  onPrepareQuitCallback = onPrepareQuit || null;

  if (!isInitialized) {
    isInitialized = true;

    // Require user confirmation before downloading and before restarting to install
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;

    if (isDev && hasDevUpdateConfig()) {
      autoUpdater.forceDevUpdateConfig = true;
    }

    autoUpdater.on("checking-for-update", () => {
      console.log("[Updater] Checking for updates...");
      setUpdateState({
        status: "checking",
        error: null,
      });
    });

    autoUpdater.on("update-available", (info) => {
      console.log("[Updater] Update available:", info?.version);
      isManualCheck = false;
      setUpdateState({
        status: "available",
        availableVersion: info?.version || null,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
        releaseDate: info?.releaseDate || null,
        progress: 0,
        error: null,
        checkedAt: Date.now(),
      });
    });

    autoUpdater.on("update-not-available", (info) => {
      console.log("[Updater] Up to date:", info?.version || app.getVersion());
      isManualCheck = false;
      setUpdateState({
        status: "not-available",
        availableVersion: null,
        releaseNotes: null,
        releaseDate: null,
        progress: 0,
        error: null,
        checkedAt: Date.now(),
      });
    });

    autoUpdater.on("download-progress", (progressObj) => {
      setUpdateState({
        status: "downloading",
        progress: Math.min(100, Math.max(0, Math.round(progressObj?.percent || 0))),
        bytesPerSecond: progressObj?.bytesPerSecond || 0,
        transferred: progressObj?.transferred || 0,
        total: progressObj?.total || 0,
        error: null,
      });
    });

    autoUpdater.on("update-downloaded", (info) => {
      console.log("[Updater] Update downloaded:", info?.version);
      setUpdateState({
        status: "downloaded",
        availableVersion: info?.version || updateState.availableVersion,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes) || updateState.releaseNotes,
        releaseDate: info?.releaseDate || updateState.releaseDate,
        progress: 100,
        error: null,
      });
    });

    autoUpdater.on("error", (err) => {
      const message = err?.message || "Đã xảy ra lỗi khi cập nhật ứng dụng.";
      console.warn("[Updater] Error:", message);

      // Don't surface noisy errors from silent background checks (e.g., offline on startup)
      if (!isManualCheck && updateState.status === "checking") {
        setUpdateState({
          status: "idle",
          error: null,
        });
        return;
      }

      isManualCheck = false;
      setUpdateState({
        status: "error",
        error: message,
      });
    });
  }

  ipcMain.handle("updater:get-state", () => {
    return { ...updateState, currentVersion: app.getVersion(), isDev };
  });

  ipcMain.handle("updater:check", async () => {
    return checkForUpdates({ manual: true });
  });

  ipcMain.handle("updater:download", async () => {
    return downloadUpdate();
  });

  ipcMain.handle("updater:install", (_event, options = {}) => {
    return quitAndInstall(options);
  });
}

function startAutoUpdateSchedule() {
  if (isDev && !hasDevUpdateConfig()) {
    console.log("[Updater] Skipping auto-update schedule in development mode.");
    return;
  }

  stopAutoUpdateSchedule();

  initialCheckTimer = setTimeout(() => {
    checkForUpdates({ manual: false });
  }, INITIAL_CHECK_DELAY_MS);

  periodicCheckTimer = setInterval(() => {
    if (
      updateState.status === "idle" ||
      updateState.status === "not-available" ||
      updateState.status === "error"
    ) {
      checkForUpdates({ manual: false });
    }
  }, PERIODIC_CHECK_INTERVAL_MS);
}

function stopAutoUpdateSchedule() {
  if (initialCheckTimer) {
    clearTimeout(initialCheckTimer);
    initialCheckTimer = null;
  }
  if (periodicCheckTimer) {
    clearInterval(periodicCheckTimer);
    periodicCheckTimer = null;
  }
}

module.exports = {
  setupUpdaterIpc,
  startAutoUpdateSchedule,
  stopAutoUpdateSchedule,
  checkForUpdates,
};

