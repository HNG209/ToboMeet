"use client";

import { useState, useEffect, useCallback } from "react";
import { useIsElectron } from "./useIsElectron";

export type DesktopUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  progress: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
  error: string | null;
  checkedAt: number | null;
  isDev?: boolean;
}

export interface DesktopActionResult {
  ok: boolean;
  reason?: string;
  fallback?: string;
  message?: string;
  state?: DesktopUpdateState;
}

const DEFAULT_STATE: DesktopUpdateState = {
  status: "idle",
  currentVersion: "",
  availableVersion: null,
  releaseNotes: null,
  releaseDate: null,
  progress: 0,
  bytesPerSecond: 0,
  transferred: 0,
  total: 0,
  error: null,
  checkedAt: null,
};

export function useDesktopUpdater() {
  const isElectron = useIsElectron();
  const [hasUpdaterApi, setHasUpdaterApi] = useState(false);
  const [state, setState] = useState<DesktopUpdateState>(DEFAULT_STATE);

  useEffect(() => {
    if (!isElectron || typeof window === "undefined") return;

    const updaterApi = (window as any).electronAPI?.updater;
    if (!updaterApi) {
      setHasUpdaterApi(false);
      return;
    }

    setHasUpdaterApi(true);

    let isMounted = true;
    updaterApi
      .getState?.()
      .then((initialState: DesktopUpdateState) => {
        if (isMounted && initialState) {
          setState(initialState);
        }
      })
      .catch(() => {});

    const unsubscribe = updaterApi.onStatus?.((nextState: DesktopUpdateState) => {
      if (isMounted && nextState) {
        setState(nextState);
      }
    });

    return () => {
      isMounted = false;
      if (typeof unsubscribe === "function") {
        unsubscribe();
      }
    };
  }, [isElectron]);

  const checkForUpdates = useCallback(async (): Promise<DesktopActionResult> => {
    const updaterApi =
      typeof window !== "undefined" ? (window as any).electronAPI?.updater : null;
    if (!updaterApi?.checkForUpdates) {
      return { ok: false, reason: "unsupported" };
    }
    const result: DesktopActionResult = await updaterApi.checkForUpdates();
    if (result?.state) {
      setState(result.state);
    }
    return result;
  }, []);

  const downloadUpdate = useCallback(async (): Promise<DesktopActionResult> => {
    const updaterApi =
      typeof window !== "undefined" ? (window as any).electronAPI?.updater : null;
    if (!updaterApi?.downloadUpdate) {
      return { ok: false, reason: "unsupported" };
    }
    const result: DesktopActionResult = await updaterApi.downloadUpdate();
    if (result?.state) {
      setState(result.state);
    }
    return result;
  }, []);

  const quitAndInstall = useCallback(
    async (options?: { force?: boolean }): Promise<DesktopActionResult> => {
      const updaterApi =
        typeof window !== "undefined" ? (window as any).electronAPI?.updater : null;
      if (!updaterApi?.quitAndInstall) {
        return { ok: false, reason: "unsupported" };
      }
      return updaterApi.quitAndInstall(options || {});
    },
    [],
  );

  return {
    isElectron,
    hasUpdaterApi,
    state,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  };
}

