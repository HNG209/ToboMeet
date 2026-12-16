// hooks/socket/useAssignmentsSyncSocket.ts
"use client";

import { useEffect, useRef } from "react";
import { useDispatch, useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import { assignmentsApi } from "@/lib/redux/api/assignmentsApi";
import { usersApi } from "@/lib/redux/api/usersApi";
import { createClient } from "@/lib/supabase/client";
import { AppDispatch, RootState } from "@/lib/redux/store";

/**
 * Lắng nghe đồng bộ toàn cục (qua `user_${userId}`) cho toàn bộ Assignment trên Web:
 * - Tạo / Giao / Cập nhật / Xóa bài tập
 * - Nộp bài / Hủy nộp bài / Chấm điểm (cả bài tập thường & Quiz)
 * - Thêm / Xóa bình luận bài tập
 * Hoạt động kể cả khi người dùng ở ngoài phòng hoặc trên thiết bị khác.
 * Chỉ vá trực tiếp RTK Query cache khi cache entry ĐÃ TỒN TẠI (`status === "fulfilled"`), TUYỆT ĐỐI không refetch API.
 */
export function useAssignmentsSyncSocket() {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const currentUserIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (!cancelled && session?.user?.id) {
          currentUserIdRef.current = session.user.id;
        }
      })
      .catch(() => {});

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      currentUserIdRef.current = session?.user?.id;
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const getCurrentUserId = (): string | undefined => {
      const me = usersApi.endpoints.getMe.select(undefined)(store.getState())
        ?.data;
      return me?.supabaseId || currentUserIdRef.current;
    };

    const getFulfilledQueries = (endpointName: string): any[] => {
      const queries = (store.getState() as any).api?.queries || {};
      return Object.values(queries).filter(
        (q: any) =>
          q?.endpointName === endpointName && q?.status === "fulfilled",
      );
    };

    const isTeacherViewItem = (list: any[]): boolean => {
      // Teacher list trả về field `submissions: []`, student list trả về `mySubmission`
      return list.some((item) => Array.isArray(item?.submissions));
    };

    const upsertSubmissionInList = (
      submissions: any[],
      submission: any,
    ): any[] => {
      const studentId = String(submission?.studentId || "");
      const subId = String(submission?._id || "");
      const idx = submissions.findIndex(
        (s: any) =>
          (subId && String(s?._id || "") === subId) ||
          (studentId && String(s?.studentId || "") === studentId),
      );
      if (idx !== -1) {
        submissions[idx] = { ...submissions[idx], ...submission };
      } else {
        submissions.unshift(submission);
      }
      return submissions;
    };

    const handleAssignmentUpsert = (data: any) => {
      const assignment = data?.assignment;
      const roomId = String(data?.roomId || assignment?.roomId || "");
      const assignmentId = String(
        data?.assignmentId || assignment?._id || data?._id || "",
      );
      if (!assignment || !roomId || !assignmentId) return;

      const currentUserId = getCurrentUserId();

      // 1. Vá tất cả cache `getRoomAssignments` đã fetch của phòng này
      const roomListQueries = getFulfilledQueries("getRoomAssignments").filter(
        (q) => String(q?.originalArgs?.roomId || "") === roomId,
      );

      roomListQueries.forEach((q) => {
        const filterStatus = q.originalArgs?.status;
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getRoomAssignments",
            q.originalArgs,
            (draft) => {
              if (!Array.isArray(draft)) return;
              const existingIdx = draft.findIndex(
                (a: any) => String(a?._id) === assignmentId,
              );

              const teacherList = isTeacherViewItem(draft);

              // Nếu user không phải teacher và là bài giao cho danh sách cụ thể nhưng user bị gỡ khỏi danh sách -> xóa khỏi cache
              const isCreator =
                currentUserId &&
                String(assignment.createdBy || "") === String(currentUserId);
              const isSpecificType =
                assignment.recipientType === "specific_members" ||
                assignment.recipientType === "current_members";
              const isAssignedToMe =
                !isSpecificType ||
                !currentUserId ||
                (Array.isArray(assignment.recipientMemberIds) &&
                  assignment.recipientMemberIds.includes(currentUserId));

              const shouldRemoveForStatus =
                (filterStatus && assignment.status !== filterStatus) ||
                (assignment.status === "draft" && !isCreator);

              const shouldRemoveForVisibility =
                !teacherList && !isCreator && !isAssignedToMe;

              if (shouldRemoveForStatus || shouldRemoveForVisibility) {
                if (existingIdx !== -1) {
                  draft.splice(existingIdx, 1);
                }
                return;
              }

              if (existingIdx !== -1) {
                draft[existingIdx] = {
                  ...draft[existingIdx],
                  ...assignment,
                };
              } else {
                draft.unshift(
                  teacherList
                    ? { ...assignment, submissions: [] }
                    : { ...assignment, mySubmission: null },
                );
              }
            },
          ),
        );
      });

      // 2. Vá cache `getAssignmentDetail` nếu đã fetch
      const detailEntry = assignmentsApi.endpoints.getAssignmentDetail.select(
        assignmentId,
      )(store.getState());
      if (detailEntry?.status === "fulfilled" && detailEntry.data) {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getAssignmentDetail",
            assignmentId,
            (draft) => {
              if (draft && typeof draft === "object") {
                Object.assign(draft, assignment);
              }
            },
          ),
        );
      }
    };

    const handleAssignmentDeleted = (data: any) => {
      const assignmentId = String(data?.assignmentId || data?._id || "");
      const roomId = String(data?.roomId || "");
      if (!assignmentId) return;

      const roomListQueries = getFulfilledQueries("getRoomAssignments").filter(
        (q) => !roomId || String(q?.originalArgs?.roomId || "") === roomId,
      );

      roomListQueries.forEach((q) => {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getRoomAssignments",
            q.originalArgs,
            (draft) => {
              if (!Array.isArray(draft)) return;
              const idx = draft.findIndex(
                (a: any) => String(a?._id) === assignmentId,
              );
              if (idx !== -1) {
                draft.splice(idx, 1);
              }
            },
          ),
        );
      });
    };

    const handleSubmissionUpsert = (data: any) => {
      const submission = data?.submission;
      const assignmentId = String(
        data?.assignmentId || submission?.assignmentId || "",
      );
      const roomId = String(data?.roomId || submission?.roomId || "");
      const studentId = String(data?.studentId || submission?.studentId || "");
      if (!assignmentId || !submission) return;

      const currentUserId = getCurrentUserId();

      // 1. Vá cache `getSubmissions` (nếu giáo viên đã mở danh sách bài nộp)
      const subsEntry = assignmentsApi.endpoints.getSubmissions.select(
        assignmentId,
      )(store.getState());
      if (subsEntry?.status === "fulfilled" && Array.isArray(subsEntry.data)) {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getSubmissions",
            assignmentId,
            (draft) => {
              if (Array.isArray(draft)) {
                upsertSubmissionInList(draft, submission);
              }
            },
          ),
        );
      }

      // 2. Vá cache `getMySubmission` nếu đúng là bài nộp của user hiện tại
      if (currentUserId && studentId === String(currentUserId)) {
        const mySubEntry = assignmentsApi.endpoints.getMySubmission.select(
          assignmentId,
        )(store.getState());
        if (mySubEntry?.status === "fulfilled") {
          dispatch(
            assignmentsApi.util.updateQueryData(
              "getMySubmission",
              assignmentId,
              () => submission,
            ),
          );
        }

        const myQuizEntry = assignmentsApi.endpoints.getMyQuizAttempt.select(
          assignmentId,
        )(store.getState());
        if (myQuizEntry?.status === "fulfilled" && myQuizEntry.data) {
          dispatch(
            assignmentsApi.util.updateQueryData(
              "getMyQuizAttempt",
              assignmentId,
              (draft) => {
                if (draft && typeof draft === "object") {
                  Object.assign(draft, submission);
                }
              },
            ),
          );
        }
      }

      // 3. Vá trực tiếp trong các cache `getRoomAssignments` đã fetch (cả teacher `submissions` lẫn student `mySubmission`)
      const roomListQueries = getFulfilledQueries("getRoomAssignments").filter(
        (q) => !roomId || String(q?.originalArgs?.roomId || "") === roomId,
      );
      roomListQueries.forEach((q) => {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getRoomAssignments",
            q.originalArgs,
            (draft) => {
              if (!Array.isArray(draft)) return;
              const target = draft.find(
                (a: any) => String(a?._id) === assignmentId,
              );
              if (!target) return;

              if (Array.isArray(target.submissions)) {
                upsertSubmissionInList(target.submissions, submission);
              }
              if (currentUserId && studentId === String(currentUserId)) {
                target.mySubmission = submission;
              }
            },
          ),
        );
      });
    };

    const handleSubmissionDeleted = (data: any) => {
      const assignmentId = String(
        data?.assignmentId || data?.submission?.assignmentId || "",
      );
      const roomId = String(data?.roomId || "");
      const submissionId = String(data?.submissionId || "");
      const studentId = String(data?.studentId || "");
      const preservedSubmission = data?.preservedSubmission ?? null;
      if (!assignmentId) return;

      const currentUserId = getCurrentUserId();

      // 1. Vá cache `getSubmissions` (teacher)
      const subsEntry = assignmentsApi.endpoints.getSubmissions.select(
        assignmentId,
      )(store.getState());
      if (subsEntry?.status === "fulfilled" && Array.isArray(subsEntry.data)) {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getSubmissions",
            assignmentId,
            (draft) => {
              if (!Array.isArray(draft)) return draft;
              if (preservedSubmission) {
                return upsertSubmissionInList(draft, preservedSubmission);
              }
              return draft.filter(
                (s: any) =>
                  (!submissionId || String(s?._id) !== submissionId) &&
                  (!studentId || String(s?.studentId) !== studentId),
              );
            },
          ),
        );
      }

      // 2. Vá cache `getMySubmission` (student)
      if (currentUserId && studentId === String(currentUserId)) {
        const mySubEntry = assignmentsApi.endpoints.getMySubmission.select(
          assignmentId,
        )(store.getState());
        if (mySubEntry?.status === "fulfilled") {
          dispatch(
            assignmentsApi.util.updateQueryData(
              "getMySubmission",
              assignmentId,
              () => preservedSubmission,
            ),
          );
        }
      }

      // 3. Vá trực tiếp trong các cache `getRoomAssignments`
      const roomListQueries = getFulfilledQueries("getRoomAssignments").filter(
        (q) => !roomId || String(q?.originalArgs?.roomId || "") === roomId,
      );
      roomListQueries.forEach((q) => {
        dispatch(
          assignmentsApi.util.updateQueryData(
            "getRoomAssignments",
            q.originalArgs,
            (draft) => {
              if (!Array.isArray(draft)) return;
              const target = draft.find(
                (a: any) => String(a?._id) === assignmentId,
              );
              if (!target) return;

              if (Array.isArray(target.submissions)) {
                if (preservedSubmission) {
                  upsertSubmissionInList(
                    target.submissions,
                    preservedSubmission,
                  );
                } else {
                  target.submissions = target.submissions.filter(
                    (s: any) =>
                      (!submissionId || String(s?._id) !== submissionId) &&
                      (!studentId || String(s?.studentId) !== studentId),
                  );
                }
              }
              if (currentUserId && studentId === String(currentUserId)) {
                target.mySubmission = preservedSubmission;
              }
            },
          ),
        );
      });
    };

    const handleCommentAdded = (data: any) => {
      const assignmentId = String(data?.assignmentId || "");
      const comment = data?.comment;
      const memberId = String(
        data?.memberId || comment?.memberId || comment?.userId || "",
      );
      if (!assignmentId || !comment?._id) return;

      const commentQueries = getFulfilledQueries("getAssignmentComments");
      commentQueries.forEach((q) => {
        const arg = q.originalArgs;
        const argAssignId =
          typeof arg === "string" ? arg : String(arg?.assignmentId || "");
        const argMemberId =
          typeof arg === "object" && arg?.memberId
            ? String(arg.memberId)
            : undefined;

        if (argAssignId !== assignmentId) return;
        if (argMemberId && memberId && argMemberId !== memberId) return;

        dispatch(
          assignmentsApi.util.updateQueryData(
            "getAssignmentComments",
            arg,
            (draft) => {
              if (!Array.isArray(draft)) return;
              const exists = draft.some(
                (c: any) => String(c?._id) === String(comment._id),
              );
              if (!exists) {
                draft.push(comment);
              }
            },
          ),
        );
      });
    };

    const handleCommentDeleted = (data: any) => {
      const assignmentId = String(data?.assignmentId || "");
      const commentId = String(data?.commentId || "");
      if (!assignmentId || !commentId) return;

      const commentQueries = getFulfilledQueries("getAssignmentComments");
      commentQueries.forEach((q) => {
        const arg = q.originalArgs;
        const argAssignId =
          typeof arg === "string" ? arg : String(arg?.assignmentId || "");
        if (argAssignId !== assignmentId) return;

        dispatch(
          assignmentsApi.util.updateQueryData(
            "getAssignmentComments",
            arg,
            (draft) => {
              if (!Array.isArray(draft)) return draft;
              return draft.filter((c: any) => String(c?._id) !== commentId);
            },
          ),
        );
      });
    };

    socket.on("assignment_created", handleAssignmentUpsert);
    socket.on("assignment_published", handleAssignmentUpsert);
    socket.on("assignment_updated", handleAssignmentUpsert);
    socket.on("assignment_deleted", handleAssignmentDeleted);
    socket.on("assignment_submitted", handleSubmissionUpsert);
    socket.on("assignment_submission_deleted", handleSubmissionDeleted);
    socket.on("assignment_graded", handleSubmissionUpsert);
    socket.on("assignment_comment_added", handleCommentAdded);
    socket.on("assignment_comment_deleted", handleCommentDeleted);

    return () => {
      socket.off("assignment_created", handleAssignmentUpsert);
      socket.off("assignment_published", handleAssignmentUpsert);
      socket.off("assignment_updated", handleAssignmentUpsert);
      socket.off("assignment_deleted", handleAssignmentDeleted);
      socket.off("assignment_submitted", handleSubmissionUpsert);
      socket.off("assignment_submission_deleted", handleSubmissionDeleted);
      socket.off("assignment_graded", handleSubmissionUpsert);
      socket.off("assignment_comment_added", handleCommentAdded);
      socket.off("assignment_comment_deleted", handleCommentDeleted);
    };
  }, [socket, dispatch, store]);
}

