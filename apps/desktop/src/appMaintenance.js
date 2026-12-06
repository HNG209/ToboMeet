const fs = require("fs");
const path = require("path");
const { app, ipcMain, shell, session } = require("electron");
const { APP_NAME, isDev } = require("./constants");
const { getMainWindow, getMeetingWindow } = require("./windowManager");
const { hasPendingRecordingExports } = require("./recording");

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

/**
 * Locates the NSIS uninstaller executable installed next to ToboMeet.exe.
 */
function findWindowsUninstaller() {
  const installDir = path.dirname(process.execPath);
  const preferredPath = path.join(installDir, `Uninstall ${APP_NAME}.exe`);

  if (fs.existsSync(preferredPath)) {
    return preferredPath;
  }

  try {
    const entries = fs.readdirSync(installDir);
    const match = entries.find((name) => /^Uninstall.*\.exe$/i.test(name));
    if (match) {
      return path.join(installDir, match);
    }
  } catch (err) {
    console.warn("[AppMaintenance] Failed to scan install directory:", err);
  }

  return null;
}

function setupAppMaintenanceIpc({ onForceQuit } = {}) {
  ipcMain.handle("app:get-info", () => {
    return {
      name: APP_NAME,
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      isDev,
      platform: process.platform,
    };
  });

  ipcMain.handle("app:uninstall", async (_event, options = {}) => {
    const { clearData = false, force = false } = options || {};

    if (!app.isPackaged) {
      return {
        ok: false,
        reason: "dev-mode",
        message: "Không thể gỡ cài đặt ứng dụng khi đang chạy ở chế độ phát triển (dev mode).",
      };
    }

    if (hasPendingRecordingExports()) {
      return {
        ok: false,
        reason: "recording-export-pending",
        message: "Đang xuất video ghi hình, vui lòng đợi hoàn tất trước khi gỡ cài đặt.",
      };
    }

    if (!force && isUserInMeeting()) {
      return {
        ok: false,
        reason: "in-meeting",
        message: "Bạn đang ở trong cuộc họp. Vui lòng rời cuộc họp hoặc xác nhận gỡ ngay.",
      };
    }

    if (process.platform === "win32") {
      const uninstallerPath = findWindowsUninstaller();

      if (!uninstallerPath) {
        try {
          await shell.openExternal("ms-settings:appsfeatures");
          return {
            ok: true,
            fallback: "windows-settings",
            message: "Đã mở trang Apps & Features của Windows để gỡ cài đặt ToboMeet.",
          };
        } catch (err) {
          console.error("[AppMaintenance] Failed to open Windows Apps settings:", err);
          return {
            ok: false,
            reason: "uninstaller-not-found",
            message: "Không tìm thấy trình gỡ cài đặt. Vui lòng gỡ ToboMeet trong Windows Settings > Apps.",
          };
        }
      }

      // Disable Windows auto-start so no broken startup entry remains after uninstall
      try {
        app.setLoginItemSettings({
          openAtLogin: false,
          path: process.execPath,
          args: ["--hidden"],
        });
      } catch (err) {
        console.warn("[AppMaintenance] Failed to disable auto-start before uninstall:", err);
      }

      // Optionally clear persisted desktop session & cache before uninstalling
      if (clearData) {
        try {
          const meetingSession = session.fromPartition("persist:tobomeet");
          await meetingSession.clearStorageData();
          await meetingSession.clearCache();
        } catch (err) {
          console.warn("[AppMaintenance] Failed to clear session data before uninstall:", err);
        }
      }

      // shell.openPath uses Windows ShellExecute: auto-handles UAC elevation (allowElevation: true) and detaches cleanly
      const launchError = await shell.openPath(uninstallerPath);
      if (launchError) {
        console.error("[AppMaintenance] Failed to launch uninstaller:", launchError);
        return {
          ok: false,
          reason: "launch-failed",
          message: `Không thể khởi chạy trình gỡ cài đặt: ${launchError}`,
        };
      }

      // Allow IPC response to reach renderer, then exit immediately so Windows releases locks on ToboMeet.exe
      setTimeout(() => {
        if (typeof onForceQuit === "function") {
          onForceQuit();
        } else {
          app.quit();
        }
      }, 350);

      return { ok: true };
    }

    // Fallback for non-Windows platforms
    try {
      shell.showItemInFolder(process.execPath);
      return {
        ok: true,
        fallback: "show-in-folder",
        message: "Đã mở thư mục chứa ứng dụng để bạn gỡ bỏ thủ công.",
      };
    } catch (err) {
      return {
        ok: false,
        reason: "unsupported-platform",
        message: "Tính năng gỡ cài đặt tự động hiện chỉ hỗ trợ Windows.",
      };
    }
  });
}

module.exports = {
  setupAppMaintenanceIpc,
};

