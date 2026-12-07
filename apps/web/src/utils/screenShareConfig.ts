import {
  ScreenShareCaptureOptions,
  TrackPublishOptions,
  VideoCodec,
  VideoPreset,
} from "livekit-client";

/**
 * Kiểm tra trình duyệt/thiết bị có hỗ trợ encode H.264 hay không.
 * - Chrome, Edge, Safari, Firefox, Electron, iOS/Android đều hỗ trợ H.264
 *   (ưu tiên GPU Hardware Encoder nếu có, tự động dùng OpenH264 software nếu máy không có GPU hỗ trợ).
 * - Nếu trình duyệt/OS hoàn toàn không có H.264 (vd một số bản Chromium Linux tùy biến),
 *   tự động fallback về VP8.
 */
export function getPreferredScreenShareCodec(): VideoCodec {
  if (
    typeof RTCRtpSender !== "undefined" &&
    typeof RTCRtpSender.getCapabilities === "function"
  ) {
    try {
      const capabilities = RTCRtpSender.getCapabilities("video");
      const supportsH264 = capabilities?.codecs?.some(
        (c) => c.mimeType.toLowerCase() === "video/h264",
      );
      if (supportsH264) {
        return "h264";
      }
    } catch {
      // Fallback sang vp8 nếu không đọc được capabilities
    }
  }
  return "vp8";
}

export const SCREEN_SHARE_CAPTURE_OPTIONS: ScreenShareCaptureOptions = {
  audio: true,
  selfBrowserSurface: "include",
  systemAudio: "include",
  resolution: {
    width: 1920,
    height: 1080,
    frameRate: 30,
  },
  // Tránh bug Chrome L1T3 khóa trần 5 FPS khi đặt contentHint = "detail"
  contentHint: "motion",
};

export function getScreenSharePublishOptions(): Pick<
  TrackPublishOptions,
  | "videoCodec"
  | "simulcast"
  | "degradationPreference"
  | "screenShareEncoding"
  | "screenShareSimulcastLayers"
> {
  return {
    videoCodec: getPreferredScreenShareCodec(),
    simulcast: true,
    degradationPreference: "balanced",
    screenShareEncoding: {
      maxBitrate: 2_500_000,
      maxFramerate: 30,
    },
    // Chỉ dùng 1 tầng phụ 720p @ 30fps thay vì 2 tầng 10fps/15fps để giảm tải encode & giữ mượt
    screenShareSimulcastLayers: [new VideoPreset(1280, 720, 1_500_000, 30)],
  };
}

