const { app, session } = require("electron");
const { APP_NAME, APP_ID, CLIENT_ORIGIN, isDev } = require("./src/constants");
const {
  createMainWindow,
  getMainWindow,
  restoreAndFocus,
  setQuitting,
} = require("./src/windowManager");
const { createTray, destroyTray } = require("./src/trayManager");
const {
  initMainSocket,
  setupSocketIpc,
  disconnectSocket,
} = require("./src/socketManager");
const { setupScreenShareHandler } = require("./src/screenShare");
const {
  setupRecordingIpc,
  hasPendingRecordingExports,
  waitForRecordingExports,
} = require("./src/recording");
const {
  registerProtocolClient,
  setupDesktopAuthIpc,
  handleProtocolUrl,
  extractProtocolUrlFromArgv,
  flushQueuedDeepLink,
  cleanupDesktopAuth,
} = require("./src/desktopAuth");
const {
  setupUpdaterIpc,
  startAutoUpdateSchedule,
  stopAutoUpdateSchedule,
  checkForUpdates,
} = require("./src/updater");
const { setupAppMaintenanceIpc } = require("./src/appMaintenance");

// Set Windows App User Model ID so notifications and taskbar show 'ToboMeet'
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}
app.setName(APP_NAME);

// Đăng ký Custom Protocol tobomeet:// (dùng cho bản Prod & hỗ trợ fallback)
registerProtocolClient();

// ==========================================
// SINGLE INSTANCE LOCK & DEEP LINK HANDLERS
// ==========================================
let isQuitting = false;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  // Windows & Linux: bắt URL tobomeet:// khi hệ điều hành gọi lại instance đang chạy
  app.on("second-instance", (_event, commandLine) => {
    restoreAndFocus();
    const deepLinkUrl = extractProtocolUrlFromArgv(commandLine);
    if (deepLinkUrl) {
      handleProtocolUrl(deepLinkUrl);
    }
  });

  // macOS: bắt URL tobomeet:// qua sự kiện open-url
  app.on("open-url", (event, url) => {
    event.preventDefault();
    restoreAndFocus();
    handleProtocolUrl(url);
  });
}

// ==========================================
// APPLICATION LIFECYCLE
// ==========================================
function prepareForImmediateQuit() {
  isQuitting = true;
  setQuitting(true);
  stopAutoUpdateSchedule();
  cleanupDesktopAuth();
  destroyTray();
  disconnectSocket();
}

async function handleQuit() {
  isQuitting = true;
  setQuitting(true);
  stopAutoUpdateSchedule();
  if (hasPendingRecordingExports()) {
    console.log("[Main] Waiting for background recording exports to finish before quitting...");
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.hide();
    }
    try {
      await waitForRecordingExports();
    } catch (err) {
      console.warn("[Main] Error while waiting for recording exports:", err);
    }
  }
  cleanupDesktopAuth();
  destroyTray();
  disconnectSocket();
  app.quit();
}

app.whenReady().then(() => {
  // 1. Configure session permissions (media, clipboard, fullscreen, notifications, audio output)
  const meetingSession = session.fromPartition("persist:tobomeet");
  const allowedOrigins = new Set([new URL(CLIENT_ORIGIN).origin]);
  if (isDev) {
    allowedOrigins.add("http://localhost:3000");
    allowedOrigins.add("http://127.0.0.1:3000");
  }
  const allowedPermissions = new Set([
    "media",
    "mediaKeySystem",
    "display-capture",
    "clipboard-sanitized-write",
    "clipboard-write",
    "clipboard-read",
    "fullscreen",
    "notifications",
    "speaker-selection",
    "screen-wake-lock",
  ]);
  const isTrustedOrigin = (webContents, urlOrOrigin) => {
    const candidate = urlOrOrigin || webContents?.getURL?.() || "";
    if (!candidate) return false;
    try {
      return allowedOrigins.has(new URL(candidate).origin);
    } catch {
      return false;
    }
  };

  meetingSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => {
      if (!allowedPermissions.has(permission)) return false;
      return isTrustedOrigin(
        webContents,
        requestingOrigin || details?.securityOrigin || details?.requestingUrl,
      );
    },
  );

  meetingSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const granted =
        allowedPermissions.has(permission) &&
        isTrustedOrigin(
          webContents,
          details?.requestingUrl || details?.securityOrigin,
        );
      callback(granted);
    },
  );

  // 2. Initialize screen sharing, recording, external browser auth, auto-updater, and app maintenance handlers
  setupScreenShareHandler(meetingSession);
  setupRecordingIpc();
  setupDesktopAuthIpc();
  setupUpdaterIpc({
    onPrepareQuit: prepareForImmediateQuit,
  });
  setupAppMaintenanceIpc({
    onForceQuit: () => {
      prepareForImmediateQuit();
      app.quit();
    },
  });

  // 3. Initialize Socket.IO bridge and connection
  setupSocketIpc();
  initMainSocket();

  // 4. Create primary window
  const isHiddenStartup = process.argv.includes("--hidden") || process.argv.includes("--minimized");

  const mainWindow = createMainWindow({
    startHidden: isHiddenStartup,
    onCloseRequested: (event) => {
      if (!isQuitting) {
        event.preventDefault();
        mainWindow.hide();
      }
    },
  });

  // Xử lý deep link nếu app được khởi động trực tiếp từ tobomeet://
  const initialDeepLink = extractProtocolUrlFromArgv(process.argv);
  if (initialDeepLink) {
    mainWindow.webContents.once("did-finish-load", () => {
      handleProtocolUrl(initialDeepLink);
    });
  } else {
    mainWindow.webContents.once("did-finish-load", () => {
      flushQueuedDeepLink();
    });
  }

  // 5. Create system tray
  createTray({
    onOpen: () => {
      restoreAndFocus();
    },
    onCheckForUpdates: () => {
      restoreAndFocus();
      checkForUpdates({ manual: true });
    },
    onQuit: () => {
      handleQuit();
    },
  });

  // 6. Start automatic background update checks (packaged builds only)
  startAutoUpdateSchedule();

  app.on("activate", () => {
    const win = getMainWindow();
    if (win) {
      restoreAndFocus();
    } else {
      createMainWindow({
        onCloseRequested: (event) => {
          if (!isQuitting) {
            event.preventDefault();
            const currentWin = getMainWindow();
            if (currentWin) currentWin.hide();
          }
        },
      });
    }
  });
});

let isWaitingForExportsOnQuit = false;

app.on("before-quit", (event) => {
  isQuitting = true;
  setQuitting(true);
  stopAutoUpdateSchedule();
  if (hasPendingRecordingExports() && !isWaitingForExportsOnQuit) {
    event.preventDefault();
    isWaitingForExportsOnQuit = true;
    console.log("[Main] Waiting for background recording exports before quitting...");
    waitForRecordingExports().finally(() => {
      app.quit();
    });
    return;
  }
  cleanupDesktopAuth();
  disconnectSocket();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    if (isQuitting) {
      app.quit();
    }
  }
});
