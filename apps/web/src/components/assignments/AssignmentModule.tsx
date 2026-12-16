import React, { useState, useEffect, useRef } from "react";
import { useDispatch } from "react-redux";
import { AppDispatch } from "@/lib/redux/store";
import {
  assignmentsApi,
  useGetRoomAssignmentsQuery,
  useGetAssignmentDetailQuery,
  useCreateAssignmentMutation,
  useUpdateAssignmentMutation,
  useDeleteAssignmentMutation,
  useSubmitAssignmentMutation,
  useGetSubmissionsQuery,
  useGetMySubmissionQuery,
  useGradeSubmissionMutation,
  useDeleteSubmissionMutation,
  useAddSubmissionCommentMutation,
  useGetAssignmentCommentsQuery,
  useAddAssignmentCommentMutation,
  useDeleteAssignmentCommentMutation,
} from "@/lib/redux/api/assignmentsApi";
import { Assignment } from "./types";
import AssignmentList from "./AssignmentList";
import AssignmentCreate from "./AssignmentCreate";
import AssignmentDetail from "./AssignmentDetail";
import AssignmentGrading from "./AssignmentGrading";
import QuizCreate from "./quiz/QuizCreate";
import QuizTake from "./quiz/QuizTake";
import QuizResult from "./quiz/QuizResult";
import QuizEssayGrading from "./quiz/QuizEssayGrading";
import { Loader2 } from "lucide-react";
import { useSocket } from "@/hooks/useSocket";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

interface AssignmentModuleProps {
  roomId: string;
  userId: string;
  channels: any[];
  roomMembers: any[];
  onViewChange?: (view: string) => void;
  initialAssignmentId?: string | null;
}

export default function AssignmentModule({
  roomId,
  userId,
  channels,
  roomMembers,
  onViewChange,
  initialAssignmentId,
}: AssignmentModuleProps) {
  const socket = useSocket();
  const t = useTranslations("room.assignments_i18n");
  const deletingAssignmentIdRef = useRef<string | null>(null);
  const dispatch = useDispatch<AppDispatch>();
  const [activeAssignmentId, setActiveAssignmentId] = useState<string | null>(initialAssignmentId || null);
  const [view, setView] = useState<
    | "list"
    | "create"
    | "create_quiz"
    | "edit"
    | "detail"
    | "grade"
    | "take_quiz"
    | "quiz_result"
    | "grade_quiz_essay"
  >(initialAssignmentId ? "detail" : "list");
  const [selectedAssignment, setSelectedAssignment] = useState<Assignment | null>(null);
  const [activeTab, setActiveTab] = useState<"upcoming" | "grading" | "overdue" | "returned" | "draft">("upcoming");

  const { data: assignments = [], isLoading, refetch } = useGetRoomAssignmentsQuery({
    roomId,
    status: activeTab === "draft" ? "draft" : undefined,
  });

  // Truy vấn trực tiếp chi tiết nhiệm vụ theo activeAssignmentId
  const { data: directAssignmentData } = useGetAssignmentDetailQuery(
    activeAssignmentId || "",
    { skip: !activeAssignmentId }
  );

  // Khi có dữ liệu chi tiết, lập tức mở xem chi tiết (Hình 2)
  useEffect(() => {
    if (directAssignmentData && activeAssignmentId) {
      setSelectedAssignment(directAssignmentData);
      if (directAssignmentData.status === "draft") {
        setView("edit");
      } else {
        setView("detail");
      }
    }
  }, [directAssignmentData, activeAssignmentId]);

  // Cập nhật khi prop initialAssignmentId thay đổi
  useEffect(() => {
    if (initialAssignmentId) {
      setActiveAssignmentId(initialAssignmentId);
      setView("detail");
    }
  }, [initialAssignmentId]);

  // Lắng nghe trực tiếp sự kiện điều hướng từ Bảng tin
  useEffect(() => {
    const handleNavigate = (e: any) => {
      const assignId = e.detail?.assignmentId;
      if (assignId) {
        setActiveAssignmentId(assignId);
        setView("detail");
      }
    };
    window.addEventListener("navigate-to-assignment", handleNavigate);
    return () => {
      window.removeEventListener("navigate-to-assignment", handleNavigate);
    };
  }, []);

  useEffect(() => {
    if (onViewChange) {
      onViewChange(view);
    }
  }, [view, onViewChange]);

  useEffect(() => {
    const handleTriggerAssignment = () => {
      setView("create");
    };
    const handleTriggerQuiz = () => {
      setView("create_quiz");
    };

    window.addEventListener("trigger-create-assignment", handleTriggerAssignment);
    window.addEventListener("trigger-create-quiz", handleTriggerQuiz);

    return () => {
      window.removeEventListener("trigger-create-assignment", handleTriggerAssignment);
      window.removeEventListener("trigger-create-quiz", handleTriggerQuiz);
    };
  }, []);



  const [createAssignment, { isLoading: isCreating }] = useCreateAssignmentMutation();
  const [updateAssignment, { isLoading: isUpdating }] = useUpdateAssignmentMutation();
  const [submitAssignment, { isLoading: isSubmitting }] = useSubmitAssignmentMutation();
  const [gradeSubmission, { isLoading: isGrading }] = useGradeSubmissionMutation();
  const [deleteSubmission] = useDeleteSubmissionMutation();
  const [addAssignmentComment] = useAddAssignmentCommentMutation();
  const [deleteAssignmentComment] = useDeleteAssignmentCommentMutation();
  const [deleteAssignment] = useDeleteAssignmentMutation();

  // Xác định xem user có phải giáo viên/chủ phòng hay không
  // Dựa vào members list truyền từ RoomContent
  const currentUserRole = roomMembers.find((m: any) => m.userId === userId)?.role;
  const isTeacher =
    ["owner", "admin", "teacher", "leader"].includes(currentUserRole?.toLowerCase() || "") ||
    roomMembers[0]?.userId === userId; // fallback: đầu danh sách thường là owner

  // Queries cho học viên
  const { data: mySubmission = null, refetch: refetchMySubmission } = useGetMySubmissionQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment || isTeacher }
  );

  // Queries cho giáo viên
  const { data: submissions = [], refetch: refetchSubmissions } = useGetSubmissionsQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment || !isTeacher }
  );

  // Comments độc lập
  const { data: comments = [], refetch: refetchComments } = useGetAssignmentCommentsQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment }
  );


  // Dùng ref để giữ tham chiếu tới các hàm mới nhất, tránh stale closures trong socket listeners
  const selectedAssignmentRef = React.useRef(selectedAssignment);
  const refetchMySubmissionRef = React.useRef(refetchMySubmission);
  const refetchSubmissionsRef = React.useRef(refetchSubmissions);
  const refetchCommentsRef = React.useRef(refetchComments);
  const isTeacherRef = React.useRef(isTeacher);
  const roomMembersRef = React.useRef(roomMembers);

  useEffect(() => { selectedAssignmentRef.current = selectedAssignment; }, [selectedAssignment]);
  useEffect(() => { refetchMySubmissionRef.current = refetchMySubmission; }, [refetchMySubmission]);
  useEffect(() => { refetchSubmissionsRef.current = refetchSubmissions; }, [refetchSubmissions]);
  useEffect(() => { refetchCommentsRef.current = refetchComments; }, [refetchComments]);
  useEffect(() => { isTeacherRef.current = isTeacher; }, [isTeacher]);
  useEffect(() => { roomMembersRef.current = roomMembers; }, [roomMembers]);

  // Chỉ giữ lại các UI side-effect (toast, đóng view khi bài đang xem bị xóa, đồng bộ state cục bộ selectedAssignment).
  // Việc vá RTK Query cache toàn cục do `useAssignmentsSyncSocket` đảm nhận mà không refetch API.
  useEffect(() => {
    const handleAssignmentCreatedOrPublished = (data: any) => {
      if (String(data.roomId || data.assignment?.roomId || "") !== String(roomId)) return;
      const a = data.assignment;
      if (a && String(a.createdBy) !== String(userId)) {
        const isTarget = !a.recipientMemberIds?.length || a.recipientMemberIds.includes(userId);
        if (isTarget) {
          if (a.type === "quiz") {
            toast.info(t("toast_new_quiz_assigned", { title: a.title }));
          } else {
            toast.info(t("toast_new_task_assigned", { title: a.title }));
          }
        }
      }
    };

    const handleAssignmentUpdated = (data: any) => {
      if (String(data.roomId || data.assignment?.roomId || "") !== String(roomId)) return;
      const eventAssignId = String(data.assignmentId || data.assignment?._id || data._id || "");
      const currentSelected = selectedAssignmentRef.current;
      if (currentSelected && eventAssignId && eventAssignId === String(currentSelected._id)) {
        setSelectedAssignment((prev) =>
          prev ? { ...prev, ...(data.assignment || {}) } : null
        );
      }
    };

    const handleAssignmentDeleted = (data: any) => {
      const deletedId = String(data.assignmentId || data._id || "");
      if (String(data.roomId || "") !== String(roomId) && !deletedId) return;
      // Nếu chính client này vừa thực hiện thao tác xóa nhiệm vụ này, bỏ qua hoàn toàn toast đỏ
      if (deletingAssignmentIdRef.current && deletingAssignmentIdRef.current === deletedId) {
        return;
      }
      const currentSelected = selectedAssignmentRef.current;
      if (currentSelected && deletedId && String(currentSelected._id) === deletedId) {
        try {
          localStorage.removeItem(`quiz_autosave_${deletedId}_${userId}`);
        } catch {}
        toast.error(t("toast_deleted_by_system"));
        setSelectedAssignment(null);
        setView("list");
      }
    };

    const handleAssignmentSubmitted = (data: any) => {
      if (String(data.roomId || data.submission?.roomId || "") !== String(roomId)) return;
      const eventAssignId = String(data.submission?.assignmentId || data.assignmentId || "");
      const currentSelected = selectedAssignmentRef.current;
      if (
        currentSelected &&
        eventAssignId &&
        eventAssignId === String(currentSelected._id) &&
        isTeacherRef.current
      ) {
        const subStudentId = String(data.submission?.studentId || data.studentId || "");
        if (subStudentId !== String(userId)) {
          const student = roomMembersRef.current?.find((m: any) => m.userId === subStudentId);
          const name = student?.displayName || student?.name || "Một thành viên";
          toast.info(t("toast_quiz_submitted_teacher", { name }), {
            id: `quiz_submit_${subStudentId}_${eventAssignId}`,
          });
        }
      }
    };

    const handleAssignmentGraded = (data: any) => {
      if (String(data.roomId || data.submission?.roomId || "") !== String(roomId)) return;
      const eventAssignId = String(data.submission?.assignmentId || data.assignmentId || "");
      const currentSelected = selectedAssignmentRef.current;
      if (
        currentSelected &&
        eventAssignId &&
        eventAssignId === String(currentSelected._id) &&
        !isTeacherRef.current
      ) {
        const targetStudentId = String(data.studentId || data.submission?.studentId || "");
        if (targetStudentId === String(userId)) {
          toast.success(t("toast_quiz_graded_student", { title: currentSelected.title }));
        }
      }
    };

    socket.on("assignment_created", handleAssignmentCreatedOrPublished);
    socket.on("assignment_published", handleAssignmentCreatedOrPublished);
    socket.on("assignment_updated", handleAssignmentUpdated);
    socket.on("assignment_deleted", handleAssignmentDeleted);
    socket.on("assignment_submitted", handleAssignmentSubmitted);
    socket.on("assignment_graded", handleAssignmentGraded);

    return () => {
      socket.off("assignment_created", handleAssignmentCreatedOrPublished);
      socket.off("assignment_published", handleAssignmentCreatedOrPublished);
      socket.off("assignment_updated", handleAssignmentUpdated);
      socket.off("assignment_deleted", handleAssignmentDeleted);
      socket.off("assignment_submitted", handleAssignmentSubmitted);
      socket.off("assignment_graded", handleAssignmentGraded);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const handleSelectAssignment = (assignment: Assignment) => {
    setSelectedAssignment(assignment);
    if (assignment.status === "draft") {
      setView("edit");
    } else {
      setView("detail");
    }
  };

  const handleCreateAssignment = async (payload: any) => {
    try {
      if (view === "edit" && selectedAssignment) {
        const updated = await updateAssignment({ id: selectedAssignment._id, body: payload }).unwrap();
        toast.success(t("toast_update_success"));
        setSelectedAssignment((prev) => (prev ? { ...prev, ...payload, ...(updated || {}) } : null));
        setView("detail");
      } else {
        await createAssignment(payload).unwrap();
        toast.success(payload.status === "published" ? t("toast_create_success") : t("toast_save_draft_success"));
        setView("list");
        setSelectedAssignment(null);
      }
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_error_generic"));
    }
  };

  const handleSubmitAssignment = async (attachments: any[]) => {
    if (!selectedAssignment) return;
    try {
      await submitAssignment({ id: selectedAssignment._id, body: { attachments } }).unwrap();
      toast.success(t("toast_submit_success"));
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_submit_failed"));
    }
  };

  const handleDeleteSubmission = async () => {
    if (!selectedAssignment) return;
    try {
      await deleteSubmission(selectedAssignment._id).unwrap();
      dispatch(
        assignmentsApi.util.updateQueryData("getMySubmission", selectedAssignment._id, () => null)
      );
      toast.success(t("toast_unsubmit_success"));
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_unsubmit_failed"));
    }
  };

  const handleDeleteAssignment = async () => {
    if (!selectedAssignment) return;
    const targetId = String(selectedAssignment._id);
    try {
      deletingAssignmentIdRef.current = targetId;
      await deleteAssignment(targetId).unwrap();
      toast.success(t("toast_delete_success"));
      setSelectedAssignment(null);
      setView("list");
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_delete_failed"));
    } finally {
      setTimeout(() => {
        if (deletingAssignmentIdRef.current === targetId) {
          deletingAssignmentIdRef.current = null;
        }
      }, 3000);
    }
  };

  const handleAddComment = async (assignmentId: string, content: string, memberId?: string) => {
    try {
      await addAssignmentComment({
        assignmentId,
        content,
        memberId,
      }).unwrap();
      toast.success(t("toast_comment_add_success"));
      refetchComments();
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_comment_add_failed"));
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!selectedAssignment) return;
    try {
      await deleteAssignmentComment({
        assignmentId: selectedAssignment._id,
        commentId,
      }).unwrap();
      toast.success(t("toast_comment_del_success"));
    } catch (err: any) {
      toast.error(err?.data?.message || t("toast_comment_del_failed"));
    }
  };

  const handleGradeSubmission = async (
    studentId: string,
    submissionId: string | undefined,
    score: number | undefined,
    feedback: string
  ) => {
    if (!selectedAssignment) return;
    try {
      await gradeSubmission({
        studentId,
        submissionId,
        body: { score, feedback },
        assignmentId: selectedAssignment._id,
      }).unwrap();
      refetchSubmissions();
    } catch (err: any) {
      toast.error(err?.data?.message || err?.message || t("toast_grade_failed"));
    }
  };

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-slate-50">
        <Loader2 className="w-8 h-8 text-brand-500 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-white">
      {view === "list" && (
        <AssignmentList
          assignments={assignments}
          isTeacher={isTeacher}
          onSelect={handleSelectAssignment}
          onCreateClick={() => setView("create")}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
        />
      )}

      {(view === "create" || view === "edit") && (
        <AssignmentCreate
          roomId={roomId}
          channels={channels}
          roomMembers={roomMembers}
          userId={userId}
          assignmentToEdit={view === "edit" ? selectedAssignment || undefined : undefined}
          onBack={() => {
            if (view === "edit" && selectedAssignment) {
              setView("detail");
            } else {
              setView("list");
              setSelectedAssignment(null);
            }
          }}
          onSubmit={handleCreateAssignment}
          isSubmitting={isCreating || isUpdating}
        />
      )}

      {view === "create_quiz" && (
        <QuizCreate
          roomId={roomId}
          channels={channels}
          roomMembers={roomMembers}
          userId={userId}
          assignmentToEdit={selectedAssignment?.type === "quiz" ? selectedAssignment : undefined}
          onBack={() => {
            if (selectedAssignment) {
              setView("detail");
            } else {
              setView("list");
              setSelectedAssignment(null);
            }
          }}
        />
      )}

      {view === "detail" && (
        selectedAssignment ? (
          <AssignmentDetail
            assignment={selectedAssignment}
            submission={mySubmission}
            submissions={submissions}
            isTeacher={isTeacher}
            roomMembers={roomMembers}
            comments={comments}
            userId={userId}
            onBack={() => {
              setView("list");
              setSelectedAssignment(null);
              setActiveAssignmentId(null);
            }}
            onSubmit={handleSubmitAssignment}
            isSubmitting={isSubmitting}
            onGradeClick={() => setView("grade")}
            onGrade={handleGradeSubmission}
            isGrading={isGrading}
            onEditAssignment={() => {
              if (selectedAssignment?.type === "quiz") {
                setView("create_quiz");
              } else {
                setView("edit");
              }
            }}
            onTakeQuiz={() => setView("take_quiz")}
            onViewQuizResult={() => setView("quiz_result")}
            onGradeQuizEssay={() => setView("grade_quiz_essay")}
            refetchSubmission={() => {
              if (!isTeacher) {
                try { refetchMySubmission(); } catch (e) {}
              }
            }}
            onDeleteSubmission={handleDeleteSubmission}
            onDeleteAssignment={handleDeleteAssignment}
            onAddComment={handleAddComment}
            onDeleteComment={handleDeleteComment}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center bg-slate-50">
            <Loader2 className="w-8 h-8 text-brand-500 animate-spin" />
          </div>
        )
      )}

      {view === "grade" && selectedAssignment && (
        <AssignmentGrading
          assignment={selectedAssignment}
          submissions={submissions}
          roomMembers={roomMembers}
          onBack={() => setView("detail")}
          onGrade={handleGradeSubmission}
          isGrading={isGrading}
        />
      )}

      {view === "take_quiz" && selectedAssignment && (
        <QuizTake
          assignment={selectedAssignment}
          userId={userId}
          onBack={() => setView("detail")}
          onSubmitted={() => {
            try { refetchMySubmission(); } catch {}
            setView("quiz_result");
          }}
        />
      )}

      {view === "quiz_result" && selectedAssignment && (
        <QuizResult
          assignment={selectedAssignment}
          userId={userId}
          onBack={() => setView("detail")}
        />
      )}

      {view === "grade_quiz_essay" && selectedAssignment && (
        <QuizEssayGrading
          assignment={selectedAssignment}
          roomMembers={roomMembers}
          onBack={() => setView("detail")}
        />
      )}
    </div>
  );
}