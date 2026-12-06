const { Tray, Menu } = require("electron");
const { ICON_PATH, APP_NAME } = require("./constants");

let tray = null;

/**
 * Initializes the system tray with context menu and click handlers.
 * @param {Object} handlers
 * @param {Function} handlers.onOpen - Callback when user clicks 'Open' or clicks tray icon
 * @param {Function} [handlers.onCheckForUpdates] - Callback when user clicks 'Check for Updates'
 * @param {Function} handlers.onQuit - Callback when user clicks 'Quit'
 */
function createTray({ onOpen, onCheckForUpdates, onQuit }) {
  if (tray) return tray;

  tray = new Tray(ICON_PATH);

  const menuTemplate = [
    {
      label: `Open ${APP_NAME}`,
      click: () => {
        if (typeof onOpen === "function") onOpen();
      },
    },
  ];

  if (typeof onCheckForUpdates === "function") {
    menuTemplate.push({
      label: "Check for Updates",
      click: () => {
        onCheckForUpdates();
      },
    });
  }

  menuTemplate.push(
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        if (typeof onQuit === "function") onQuit();
      },
    },
  );

  const contextMenu = Menu.buildFromTemplate(menuTemplate);

  tray.setToolTip(`${APP_NAME} - Video Conferencing Platform`);
  tray.setContextMenu(contextMenu);

  tray.on("click", () => {
    if (typeof onOpen === "function") onOpen();
  });

  tray.on("double-click", () => {
    if (typeof onOpen === "function") onOpen();
  });

  return tray;
}

function getTray() {
  return tray;
}

function destroyTray() {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}

module.exports = {
  createTray,
  getTray,
  destroyTray,
};
