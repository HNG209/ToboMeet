import {
  ActiveMeetingResponse,
  CreateBreakoutRoomDto,
  GetMeetingSessionsArgs,
  MeetingDeviceStatus,
  MeetingJoinResponse,
  MeetingQaResponse,
  MeetingSessionResponse,
  MeetingSessionSearchResponse,
  PageResponse,
  PresignedUploadResponse,
  RoomMemberStatus,
  SessionAttendanceItem,
  WhiteboardAccessResponse,
  WhiteboardSettings,
  WhiteboardTokenResponse,
  WhiteboardUserInfo,
} from "@tobomeet/shared/types";
import { baseApi } from "./baseApi";

interface ExchangeSessionResponse {
  meetingCode: string;
  roomId?: string;
  channelId?: string;
}

export type { WhiteboardAccessResponse, WhiteboardUserInfo, WhiteboardTokenResponse };

export const meetingsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({

    // Join cuộc họp chung (hỗ trợ cả channel + personal)
    joinMeeting: builder.mutation<
      MeetingJoinResponse,
      {
        meetingCode: string;
        deviceId: string;
        displayName?: string;
        forceSwitch?: boolean;
        allowStart?: boolean;
        isE2EE?: boolean;
      }
    >({
      query: (body) => ({
        url: `/meetings/join`,
        method: "POST",
        data: body,
      }),
    }),

    // Kiểm tra quyền start cuộc họp
    canStartMeeting: builder.query<
      {
        canStart: boolean;
        reason?: string;
        isOngoing?: boolean;
        isE2EE?: boolean;
      },
      { meetingCode: string }
    >({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/can-start`,
        method: "GET",
      }),
    }),

    // Lấy hoặc tạo personal meeting
    ensurePersonalMeeting: builder.mutation<{ meetingCode: string }, void>({
      query: () => ({
        url: `/meetings/personal/ensure`,
        method: "POST",
      }),
    }),

    // Lấy hoặc tạo channel meeting
    ensureChannelMeeting: builder.mutation<
      { meetingCode: string },
      { roomId: string; channelId: string }
    >({
      query: ({ roomId, channelId }) => ({
        url: `/rooms/${roomId}/channels/${channelId}/meetings/ensure`,
        method: "POST",
      }),
    }),

    // Lấy trạng thái cuộc họp đang diễn ra trong kênh
    getActiveMeeting: builder.query<
      { isOngoing: boolean; meetingCode: string | null } | ActiveMeetingResponse,
      { roomId: string; channelId: string }
    >({
      query: ({ roomId, channelId }) => ({
        url: `/rooms/${roomId}/channels/${channelId}/meetings/active`,
        method: "GET",
      }),
    }),

    // Kiểm tra trạng thái thiết bị trong cuộc họp
    getDeviceStatus: builder.query<
      MeetingDeviceStatus,
      { meetingCode: string; deviceId: string }
    >({
      query: ({ meetingCode, deviceId }) => ({
        url: `/meetings/${meetingCode}/devices/${deviceId}`,
        method: "GET",
      }),

      providesTags: (result, error, { meetingCode, deviceId }) => [
        {
          type: "DeviceStatus",
          id: `${meetingCode}-${deviceId}`,
        },
      ],
    }),

    getMemberStatus: builder.query<RoomMemberStatus, { meetingCode: string }>({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/member-status`,
        method: "GET",
      }),
    }),

    // Bật/tắt chat trong cuộc họp
    toggleMeetingChat: builder.mutation<
      void,
      {
        meetingCode: string;
        isChatEnabled: boolean;
      }
    >({
      query: ({ meetingCode, isChatEnabled }) => ({
        url: `/meetings/${meetingCode}/chat-status`,
        method: "PUT",
        data: { isChatEnabled },
      }),
    }),

    // Bật/tắt chế độ phòng chờ
    toggleWaitingRoomStatus: builder.mutation<
      void,
      {
        meetingCode: string;
        isWaitingRoomEnabled: boolean;
      }
    >({
      query: ({ meetingCode, isWaitingRoomEnabled }) => ({
        url: `/meetings/${meetingCode}/waiting-room-status`,
        method: "PATCH",
        data: { isWaitingRoomEnabled },
      }),
    }),

    // Duyệt người dùng từ phòng chờ vào cuộc họp chính
    approveParticipant: builder.mutation<
      void,
      {
        code: string;
        identity: string | "all"; // Hỗ trợ duyệt tất cả người chờ bằng cách truyền 'all'
      }
    >({
      query: ({ code, identity }) => ({
        url: `/meetings/${code}/participants/${identity}/approve`,
        method: "PATCH",
      }),
    }),

    // Thay đổi thiết lập quyền duyệt vào phòng
    updateApprovalPermission: builder.mutation<
      void,
      {
        code: string;
        permission: "admin_only" | "member_and_admin" | "everyone";
      }
    >({
      query: ({ code, permission }) => ({
        url: `/meetings/${code}/approval-permission`,
        method: "PATCH",
        data: { permission },
      }),
    }),

    // Đuổi người tham gia ra khỏi cuộc họp
    removeParticipant: builder.mutation<
      void,
      { code: string; identity: string }
    >({
      query: ({ code, identity }) => ({
        url: `/meetings/${code}/participants/${identity}`,
        method: "DELETE",
      }),
    }),

    // Tắt Mic / Camera của người tham gia
    muteParticipant: builder.mutation<
      void,
      {
        code: string;
        identity: string;
        trackType: "audio" | "video";
      }
    >({
      query: ({ code, identity, trackType }) => ({
        url: `/meetings/${code}/participants/${identity}/mute`,
        method: "PUT",
        data: { trackType },
      }),
    }),

    // Đổi tên người tham gia
    renameParticipant: builder.mutation<
      void,
      {
        code: string;
        name: string;
      }
    >({
      query: ({ code, name }) => ({
        url: `/meetings/${code}/participants/rename`,
        method: "PATCH",
        data: { name },
      }),
    }),

    startScreenShare: builder.mutation<void, { meetingCode: string }>({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/screen-share/start`,
        method: "POST",
      }),
    }),

    // Xin cấp token xác thực JWT (RS256) cho Whiteboard của cuộc họp
    getWhiteboardToken: builder.mutation<
      WhiteboardTokenResponse,
      { meetingCode: string }
    >({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/whiteboard-token`,
        method: "POST",
      }),
    }),

    // Kiểm tra quyền truy cập Whiteboard của người dùng
    getWhiteboardAccess: builder.query<WhiteboardAccessResponse, string>({
      query: (code) => ({
        url: `/meetings/${code}/whiteboard-access`,
        method: "GET",
      }),
      providesTags: (_res, _err, code) => [
        { type: "Meetings", id: `whiteboard-access-${code}` },
      ],
    }),

    // Lấy cấu hình phân quyền Whiteboard
    getWhiteboardSettings: builder.query<WhiteboardSettings, string>({
      query: (code) => ({
        url: `/meetings/${code}/whiteboard-settings`,
        method: "GET",
      }),
      providesTags: (_res, _err, code) => [
        { type: "Meetings", id: `whiteboard-${code}` },
      ],
    }),

    // Cập nhật phân quyền Whiteboard
    updateWhiteboardSettings: builder.mutation<
      WhiteboardSettings,
      { code: string; settings: WhiteboardSettings }
    >({
      query: ({ code, settings }) => ({
        url: `/meetings/${code}/whiteboard-settings`,
        method: "PATCH",
        data: settings,
      }),
      invalidatesTags: (_res, _err, { code }) => [
        { type: "Meetings", id: `whiteboard-${code}` },
        { type: "Meetings", id: `whiteboard-access-${code}` },
      ],
    }),


    stopScreenShare: builder.mutation<void, { meetingCode: string }>({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/screen-share/stop`,
        method: "POST",
      }),
    }),

    generatePresignedUploadUrl: builder.mutation<
      PresignedUploadResponse,
      { fileName: string; meetingCode: string }
    >({
      query: (body) => ({
        url: `/meetings/presigned`,
        method: "POST",
        data: body,
      }),
    }),

    // Gửi lời mời
    sendMeetingInvite: builder.mutation<
      any,
      { meetingCode: string; inviteeId: string }
    >({
      query: ({ meetingCode, inviteeId }) => ({
        url: `/meetings/${meetingCode}/invite`,
        method: "POST",
        data: { inviteeId },
      }),
    }),

    // Đổi sessionId lấy meetingCode
    exchangeSession: builder.query<ExchangeSessionResponse, string>({
      query: (sessionId) => ({
        url: `/meetings/sessions/${sessionId}/exchange`,
        method: "GET",
      }),
    }),

    // ====== Breakout room APIs =======

    // Khởi tạo Breakout Room (Gọi bởi Host)
    startBreakoutSession: builder.mutation<
      void,
      {
        code: string;
        rooms: CreateBreakoutRoomDto[];
        durationMinutes?: number;
      }
    >({
      query: ({ code, rooms, durationMinutes }) => ({
        url: `/meetings/${code}/breakout/start`,
        method: "POST",
        data: { rooms, durationMinutes },
      }),
    }),

    // Kết thúc Breakout Room (Gọi bởi Host)
    endBreakoutSession: builder.mutation<void, { code: string }>({
      query: ({ code }) => ({
        url: `/meetings/${code}/breakout/end`,
        method: "POST",
      }),
    }),

    // Xin vào phòng Breakout (Gọi bởi Participant)
    joinBreakoutRoom: builder.mutation<
      MeetingJoinResponse, // Trả về Token và thông tin phòng
      { code: string; breakoutRoomId: string; deviceId: string }
    >({
      query: ({ code, breakoutRoomId, deviceId }) => ({
        url: `/meetings/${code}/breakout/join`,
        method: "POST",
        data: { breakoutRoomId, deviceId },
      }),
    }),

    // Quay lại phòng họp chính (Gọi bởi Participant)
    returnToMainRoom: builder.mutation<
      MeetingJoinResponse,
      { fullBreakoutRoomName: string; deviceId: string }
    >({
      query: ({ fullBreakoutRoomName, deviceId }) => ({
        url: `/meetings/breakout/${fullBreakoutRoomName}/return`,
        method: "POST",
        data: { deviceId },
      }),
    }),

    // Thêm / gán người dùng vào phòng Breakout (Gọi bởi Host)
    assignUsersToBreakout: builder.mutation<
      { success: boolean; breakoutRoomId: string; assignedUsers: string[] },
      { code: string; breakoutRoomId: string; userIds: string[] }
    >({
      query: ({ code, breakoutRoomId, userIds }) => ({
        url: `/meetings/${code}/breakout/assign-users`,
        method: "POST",
        data: { breakoutRoomId, userIds },
      }),
    }),

    // Lấy số lượng thành viên các phòng breakout
    getBreakoutCounts: builder.query<
      { counts: Record<string, number>; serverTime: number },
      { code: string }
    >({
      query: ({ code }) => ({
        url: `/meetings/${code}/breakout/counts`,
        method: "GET",
      }),
      keepUnusedDataFor: 0,
    }),

    // Lấy danh sách các session của meetingCode có phân trang cursor
    getMeetingSessions: builder.query<
      PageResponse<MeetingSessionResponse>,
      GetMeetingSessionsArgs
    >({
      query: ({ meetingCode, cursor, limit = 50 }) => ({
        url: `/meetings/${meetingCode}/sessions`,
        params: { cursor, limit },
      }),

      // Chỉ tạo khoá (Cache Key) dựa trên meetingCode, bỏ qua cursor và limit
      serializeQueryArgs: ({ endpointName, queryArgs }) => {
        const queryKey = queryArgs.meetingCode || "";
        return `${endpointName}-${queryKey}`;
      },

      // Gộp (Merge) dữ liệu mới vào cache cũ khi fetch trang mới
      merge: (currentCache, newItems, { arg }) => {
        if (!arg.cursor) {
          // Nếu gọi lại không có cursor (refresh hoặc đổi mã), ghi đè toàn bộ
          return newItems;
        }

        // Nếu gọi các trang tiếp theo, nối (push) thêm dữ liệu vào mảng items cũ
        currentCache.items.push(...newItems.items);

        // Cập nhật lại các thông tin phân trang
        currentCache.nextCursor = newItems.nextCursor;
        currentCache.hasNext = newItems.hasNext;
        currentCache.limit = newItems.limit;
      },

      // Bắt buộc gọi lại API khi cursor hoặc meetingCode thay đổi
      forceRefetch({ currentArg, previousArg }) {
        return (
          currentArg?.cursor !== previousArg?.cursor ||
          currentArg?.meetingCode !== previousArg?.meetingCode
        );
      },

      providesTags: (result, error, { meetingCode }) => [
        { type: "MeetingSessions", id: meetingCode },
      ],
    }),

    // Lấy thông tin điểm danh / người tham gia của session
    getSessionAttendance: builder.query<
      SessionAttendanceItem[],
      { meetingCode: string; sessionId?: string }
    >({
      query: ({ meetingCode, sessionId }) => ({
        url: `/meetings/${meetingCode}/attendance`,
        params: sessionId ? { sessionId } : undefined,
      }),
    }),

    // Tìm kiếm ngữ nghĩa các phiên họp trong meetingCode
    searchMeetingSessions: builder.query<
      MeetingSessionSearchResponse,
      { meetingCode: string; q: string; limit?: number }
    >({
      query: ({ meetingCode, q, limit = 10 }) => ({
        url: `/meetings/${meetingCode}/sessions/search`,
        params: { q, limit },
      }),
    }),

    // Lấy chi tiết phiên họp (bao gồm tóm tắt, action items, v.v.)
    getSessionDetails: builder.query<
      MeetingSessionResponse,
      { meetingCode: string; sessionId: string }
    >({
      query: ({ meetingCode, sessionId }) => ({
        url: `/meetings/${meetingCode}/sessions/${sessionId}`,
      }),
      providesTags: (result, error, { sessionId }) => [
        { type: "MeetingSessions", id: sessionId },
      ],
    }),

    // Bắt đầu ghi hình cuộc họp trên Cloud (LiveKit Egress)
    startCloudRecording: builder.mutation<void, { meetingCode: string }>({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/record/start`,
        method: "POST",
      }),
    }),

    // Dừng ghi hình cuộc họp trên Cloud (LiveKit Egress)
    stopCloudRecording: builder.mutation<void, { meetingCode: string }>({
      query: ({ meetingCode }) => ({
        url: `/meetings/${meetingCode}/record/stop`,
        method: "POST",
      }),
    }),

    // Hỏi đáp AI về cuộc họp (Meeting Q&A via RAG)
    askSessionQa: builder.mutation<
      MeetingQaResponse,
      { meetingCode: string; sessionId: string; question: string }
    >({
      query: ({ meetingCode, sessionId, question }) => ({
        url: `/meetings/${meetingCode}/sessions/${sessionId}/ask`,
        method: "POST",
        data: { question },
      }),
    }),

    // Lấy câu hỏi gợi ý cho phiên họp
    getSessionQaSuggestions: builder.query<
      string[],
      { meetingCode: string; sessionId: string }
    >({
      query: ({ meetingCode, sessionId }) => ({
        url: `/meetings/${meetingCode}/sessions/${sessionId}/qa-suggestions`,
      }),
    }),
  }),
  overrideExisting: true,
});

export const {
  useJoinMeetingMutation,
  useCanStartMeetingQuery,
  useLazyCanStartMeetingQuery,
  useEnsurePersonalMeetingMutation,
  useEnsureChannelMeetingMutation,
  useGetActiveMeetingQuery,
  useLazyGetActiveMeetingQuery,
  useGetDeviceStatusQuery,
  useLazyGetDeviceStatusQuery,
  useGetMemberStatusQuery,
  useLazyGetMemberStatusQuery,
  useToggleWaitingRoomStatusMutation,
  useToggleMeetingChatMutation,
  useStartScreenShareMutation,
  useStopScreenShareMutation,
  useUpdateApprovalPermissionMutation,
  useRemoveParticipantMutation,
  useApproveParticipantMutation,
  useMuteParticipantMutation,
  useRenameParticipantMutation,
  useGeneratePresignedUploadUrlMutation,
  useSendMeetingInviteMutation,
  useExchangeSessionQuery,
  useLazyExchangeSessionQuery,

  // Breakout room APIs
  useStartBreakoutSessionMutation, // Bắt đầu phiên breakout
  useEndBreakoutSessionMutation, // Kết thúc phiên breakout
  useAssignUsersToBreakoutMutation, // Gán người dùng vào phòng breakout
  useJoinBreakoutRoomMutation, // Tham gia breakout
  useReturnToMainRoomMutation, // Trở về phòng chính
  useGetBreakoutCountsQuery, // Số lượng người trong từng phòng breakout

  // Meeting Sessions APIs
  useGetMeetingSessionsQuery,
  useLazyGetMeetingSessionsQuery,
  useLazySearchMeetingSessionsQuery,
  useGetSessionAttendanceQuery,
  useLazyGetSessionAttendanceQuery,
  useGetSessionDetailsQuery,
  useAskSessionQaMutation,
  useGetSessionQaSuggestionsQuery,
  useLazyGetSessionQaSuggestionsQuery,

  // Cloud Recording APIs
  useStartCloudRecordingMutation,
  useStopCloudRecordingMutation,

  // Whiteboard token and settings APIs
  useGetWhiteboardTokenMutation,
  useGetWhiteboardAccessQuery,
  useGetWhiteboardSettingsQuery,
  useUpdateWhiteboardSettingsMutation,
} = meetingsApi;


