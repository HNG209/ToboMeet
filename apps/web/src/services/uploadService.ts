import axios from "axios";
import { store } from "@/lib/redux/store";
import { reportsApi } from "@/lib/redux/api/reportsApi";

export interface UploadResponse {
  url: string;
  fileName: string;
  fileSize: number;
}

export const uploadReportEvidence = async (
  file: File,
  onProgress?: (progress: number) => void
): Promise<UploadResponse> => {
  const mimeType = file.type || "application/octet-stream";

  // Bước 1: Yêu cầu Backend cấp Signed Upload URL qua RTK Query (reportsApi)
  const { signedUrl, url, fileName } = await store
    .dispatch(
      reportsApi.endpoints.getReportEvidenceSignedUrl.initiate({
        fileName: file.name,
        mimeType,
      }),
    )
    .unwrap();

  // Bước 2: Upload tệp trực tiếp từ Frontend lên Cloudflare R2 qua Signed URL
  // Sử dụng thư viện axios gốc (không qua axiosInstance) để tránh bị ghi đè baseURL hoặc ảnh hưởng bởi interceptors
  await axios.put(signedUrl, file, {
    headers: {
      "Content-Type": mimeType,
    },
    onUploadProgress: (progressEvent) => {
      if (progressEvent.total && onProgress) {
        const percentCompleted = Math.round(
          (progressEvent.loaded * 100) / progressEvent.total
        );
        onProgress(percentCompleted);
      }
    },
  });

  return {
    url,
    fileName,
    fileSize: file.size,
  };
};
