// src/hooks/useBreakoutTimer.ts
import { useState, useEffect, useRef, useCallback } from "react";
import { axiosInstance } from "@/lib/axios";

interface UseBreakoutTimerProps {
  startedAt: number;
  durationMinutes: number;
  meetingCode?: string;
  enabled?: boolean;
}

export interface BreakoutTimerState {
  timeDisplay: string | null;
  remainingSeconds: number | null;
  isExpired: boolean;
  isSynced: boolean;
}

interface SyncAnchor {
  serverTimeAtSync: number;
  monotonicAtSync: number;
}

function getMonotonicNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/**
 * Đồng bộ đồng hồ trực tiếp từ GET /meetings/server-time (không qua RTK Query cache)
 * bằng thuật toán NTP + monotonic clock (performance.now) để chống lệch giờ và chống drift.
 */
export function useBreakoutTimerState({
  startedAt,
  durationMinutes,
  enabled = true,
}: UseBreakoutTimerProps): BreakoutTimerState {
  const isActive = Boolean(enabled && startedAt > 0 && durationMinutes > 0);
  const syncAnchorRef = useRef<SyncAnchor | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [isSynced, setIsSynced] = useState(false);

  const computeAndSetRemaining = useCallback(() => {
    if (!isActive) return;
    const anchor = syncAnchorRef.current;
    const currentServerNow = anchor
      ? anchor.serverTimeAtSync + (getMonotonicNow() - anchor.monotonicAtSync)
      : Date.now();

    const endTime = startedAt + durationMinutes * 60 * 1000;
    const remainingMs = endTime - currentServerNow;
    const nextSeconds = remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 1000);

    setRemainingSeconds((prev) => (prev === nextSeconds ? prev : nextSeconds));
  }, [isActive, startedAt, durationMinutes]);

  const syncServerTime = useCallback(async () => {
    if (!isActive) return;
    try {
      const t0 = getMonotonicNow();
      const res: any = await axiosInstance.get("/meetings/server-time", {
        params: { _t: Date.now() },
        headers: { "Cache-Control": "no-cache" },
      });
      const t1 = getMonotonicNow();

      const serverTime =
        typeof res?.serverTime === "number"
          ? res.serverTime
          : typeof res?.data?.serverTime === "number"
            ? res.data.serverTime
            : null;

      if (serverTime !== null) {
        const rtt = Math.max(0, t1 - t0);
        syncAnchorRef.current = {
          serverTimeAtSync: serverTime + rtt / 2,
          monotonicAtSync: t1,
        };
      }
    } catch {
      // Fallback sang đồng hồ local nếu mất mạng tạm thời để timer không kẹt ở --:--
      if (!syncAnchorRef.current) {
        syncAnchorRef.current = {
          serverTimeAtSync: Date.now(),
          monotonicAtSync: getMonotonicNow(),
        };
      }
    } finally {
      setIsSynced(true);
      computeAndSetRemaining();
    }
  }, [isActive, computeAndSetRemaining]);

  // Đồng bộ giờ server ngay khi phiên breakout bắt đầu / modal mở lại
  useEffect(() => {
    if (!isActive) {
      syncAnchorRef.current = null;
      setIsSynced(false);
      setRemainingSeconds(null);
      return;
    }

    syncServerTime();
  }, [isActive, startedAt, durationMinutes, syncServerTime]);

  // Tick 250ms để chuyển giây chính xác (chỉ setState khi đổi giây nguyên nên không re-render thừa)
  // Đồng thời re-sync ngay khi người dùng quay lại tab (tránh trình duyệt throttle tab nền)
  useEffect(() => {
    if (!isActive || !isSynced) return;

    computeAndSetRemaining();
    const interval = setInterval(computeAndSetRemaining, 250);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        computeAndSetRemaining();
        syncServerTime();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [isActive, isSynced, computeAndSetRemaining, syncServerTime]);

  if (!isActive) {
    return {
      timeDisplay: null,
      remainingSeconds: null,
      isExpired: false,
      isSynced: false,
    };
  }

  if (!isSynced || remainingSeconds === null) {
    return {
      timeDisplay: "--:--",
      remainingSeconds: null,
      isExpired: false,
      isSynced: false,
    };
  }

  return {
    timeDisplay: formatSeconds(remainingSeconds),
    remainingSeconds,
    isExpired: remainingSeconds <= 0,
    isSynced: true,
  };
}

export function useBreakoutTimer(props: UseBreakoutTimerProps): string | null {
  return useBreakoutTimerState(props).timeDisplay;
}
