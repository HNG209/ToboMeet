import { baseApi } from "./baseApi";

export interface EvidenceDto {
  url: string;
  fileName: string;
  fileSize: number;
}

export interface CreateReportDto {
  reportedUserId: string;
  reason: string;
  description?: string;
  createdAt: string;
  roomId?: string;
  roomName?: string;
  roomCode?: string;
  evidences?: EvidenceDto[];
}

export interface ReportEvidenceSignedUrlResponse {
  signedUrl: string;
  url: string;
  fileName: string;
}

export const reportsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    createReport: builder.mutation<void, CreateReportDto>({
      query: (body) => ({
        url: "/reports",
        method: "POST",
        data: body,
      }),
    }),
    getReportEvidenceSignedUrl: builder.mutation<
      ReportEvidenceSignedUrlResponse,
      { fileName: string; mimeType?: string }
    >({
      query: (body) => ({
        url: "/reports/evidence/signed-url",
        method: "POST",
        data: body,
      }),
    }),
  }),
  overrideExisting: true,
});

export const {
  useCreateReportMutation,
  useGetReportEvidenceSignedUrlMutation,
} = reportsApi;
