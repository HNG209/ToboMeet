import React, { useState, useEffect } from "react";
import { View, ActivityIndicator, Alert } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { AppDispatch } from "../../lib/redux/store";
import {
  assignmentsApi,
  useGetRoomAssignmentsQuery,
  useCreateAssignmentMutation,
  useUpdateAssignmentMutation,
  useDeleteAssignmentMutation,
  useSubmitAssignmentMutation,
  useGetSubmissionsQuery,
  useGetMySubmissionQuery,
  useGradeSubmissionMutation,
  useDeleteSubmissionMutation,
  useGetAssignmentCommentsQuery,
  useAddAssignmentCommentMutation,
  useDeleteAssignmentCommentMutation,
} from "../../lib/redux/api/assignmentsApi";
import { Assignment } from "./types";
import AssignmentList from "./AssignmentList";
import AssignmentCreate from "./AssignmentCreate";
import AssignmentDetail from "./AssignmentDetail";
import AssignmentGrading from "./AssignmentGrading";
import QuizCreate from "./quiz/QuizCreate";
import QuizTake from "./quiz/QuizTake";
import QuizResult from "./quiz/QuizResult";
import QuizEssayGrading from "./quiz/QuizEssayGrading";
import { socket } from "../../lib/socket";

interface AssignmentModuleProps {
  roomId: string;
  userId: string;
  channels: any[];
  roomMembers: any[];
  onViewChange?: (view: string) => void;
  onOpenLeftDrawer?: () => void;
  onOpenRightDrawer?: () => void;
}

export default function AssignmentModule({
  roomId,
  userId,
  channels = [],
  roomMembers = [],
  onViewChange,
  onOpenLeftDrawer,
  onOpenRightDrawer,
}: AssignmentModuleProps) {
  const dispatch = useDispatch<AppDispatch>();
  const { t } = useTranslation();
  const [view, setView] = useState<
    "list" | "create" | "create_quiz" | "edit" | "detail" | "grade" |
    "quiz_take" | "quiz_result" | "quiz_essay_grade"
  >("list");
  const [selectedAssignment, setSelectedAssignment] = useState<Assignment | null>(null);
  const [activeTab, setActiveTab] = useState<"upcoming" | "grading" | "overdue" | "returned" | "draft">("upcoming");

  const { data: assignments = [], isLoading, refetch, isFetching } = useGetRoomAssignmentsQuery({
    roomId,
    status: activeTab === "draft" ? "draft" : undefined,
  });

  useEffect(() => {
    if (onViewChange) {
      onViewChange(view);
    }
  }, [view, onViewChange]);

  // Determine if current user is teacher / owner
  const currentUserRole = roomMembers.find(
    (m: any) => (m.userId || m.supabaseId) === userId
  )?.role;
  const isTeacher =
    ["owner", "admin"].includes(currentUserRole?.toLowerCase() || "") ||
    roomMembers[0]?.userId === userId;

  // Queries for student submission - phải khai báo TRƯỚC useEffect
  const { data: mySubmission = null, refetch: refetchMySubmission } = useGetMySubmissionQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment || isTeacher }
  );

  // Queries for teacher submissions
  const { data: submissions = [], refetch: refetchSubmissions } = useGetSubmissionsQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment || !isTeacher }
  );

  // Comments query
  const { data: comments = [], refetch: refetchComments } = useGetAssignmentCommentsQuery(
    selectedAssignment?._id || "",
    { skip: !selectedAssignment }
  );

  // Stable refs để tránh stale closures trong socket listeners
  const selectedAssignmentRef = React.useRef(selectedAssignment);
  const refetchMySubmissionRef = React.useRef(refetchMySubmission);
  const refetchSubmissionsRef = React.useRef(refetchSubmissions);
  const refetchCommentsRef = React.useRef(refetchComments);
  const isTeacherRef = React.useRef(isTeacher);

  useEffect(() => { selectedAssignmentRef.current = selectedAssignment; }, [selectedAssignment]);
  useEffect(() => { refetchMySubmissionRef.current = refetchMySubmission; }, [refetchMySubmission]);
  useEffect(() => { refetchSubmissionsRef.current = refetchSubmissions; }, [refetchSubmissions]);
  useEffect(() => { refetchCommentsRef.current = refetchComments; }, [refetchComments]);
  useEffect(() => { isTeacherRef.current = isTeacher; }, [isTeacher]);

  // Realtime Socket.IO synchronization for Mobile
  // Dependency array KHÔNG có selectedAssignment/refetch functions để tránh re-register listeners
  useEffect(() => {
    const joinRoomSocket = () => {
      if (roomId) {
        console.log("[MOBILE] [SOCKET] Emitting join_room for roomId:", roomId);
        socket.emit("join_room", roomId);
      }
    };

    // Chỉ giữ lại UI side-effect (đồng bộ selectedAssignment & đóng view khi bị xóa).
    // Toàn bộ việc vá RTK Query cache do `useAssignmentsSyncSocket` đảm nhận, không refetch API.
    const handleAssignmentUpdated = (data: any) => {
      if (String(data.roomId || data.assignment?.roomId || "") !== String(roomId)) return;
      const eventAssignId = String(data.assignmentId || data.assignment?._id || data._id || "");
      const cur = selectedAssignmentRef.current;
      if (cur && eventAssignId && eventAssignId === String(cur._id)) {
        setSelectedAssignment((prev) => (prev ? { ...prev, ...(data.assignment || {}) } : null));
      }
    };

    const handleAssignmentDeleted = (data: any) => {
      const eventAssignId = String(data.assignmentId || data._id || "");
      if (String(data.roomId || "") !== String(roomId) && !eventAssignId) return;
      const cur = selectedAssignmentRef.current;
      if (cur && eventAssignId && String(cur._id) === eventAssignId) {
        Alert.alert(t("room.notice"), t("assignments.deleted_notice"));
        setSelectedAssignment(null);
        setView("list");
      }
    };

    socket.on("assignment_updated", handleAssignmentUpdated);
    socket.on("assignment_published", handleAssignmentUpdated);
    socket.on("assignment_deleted", handleAssignmentDeleted);

    return () => {
      socket.off("assignment_updated", handleAssignmentUpdated);
      socket.off("assignment_published", handleAssignmentUpdated);
      socket.off("assignment_deleted", handleAssignmentDeleted);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const router = useRouter();

  const [createAssignment, { isLoading: isCreating }] = useCreateAssignmentMutation();
  const [updateAssignment, { isLoading: isUpdating }] = useUpdateAssignmentMutation();
  const [deleteAssignment] = useDeleteAssignmentMutation();
  const [submitAssignment, { isLoading: isSubmitting }] = useSubmitAssignmentMutation();
  const [gradeSubmission, { isLoading: isGrading }] = useGradeSubmissionMutation();
  const [deleteSubmission] = useDeleteSubmissionMutation();
  const [addAssignmentComment] = useAddAssignmentCommentMutation();
  const [deleteAssignmentComment] = useDeleteAssignmentCommentMutation();

  const handleSelectAssignment = (assignment: Assignment) => {
    setSelectedAssignment(assignment);
    if (assignment.status === "draft") {
      setView("edit");
    } else {
      setView("detail"); // inline view, Back giữ đúng activeTab
    }
  };

  const handleCreateAssignment = async (payload: any) => {
    try {
      if (view === "edit" && selectedAssignment) {
        const updated = await updateAssignment({ id: selectedAssignment._id, body: payload }).unwrap();
        Alert.alert(t("room.success"), t("assignments.toast_update_success", { defaultValue: "Cập nhật nhiệm vụ thành công!" }));
        setSelectedAssignment((prev) => (prev ? { ...prev, ...payload, ...(updated || {}) } : null));
        if (selectedAssignment.status === "draft" && payload.status !== "published") {
          setView("list");
          setSelectedAssignment(null);
        } else {
          setView("detail");
        }
      } else {
        await createAssignment(payload).unwrap();
        Alert.alert(
          t("room.success"),
          payload.status === "published"
            ? t("assignments.toast_create_success")
            : t("assignments.toast_save_draft_success")
        );
        setView("list");
        setSelectedAssignment(null);
      }
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleSubmitAssignment = async (attachments: any[]) => {
    if (!selectedAssignment) return;
    try {
      await submitAssignment({ id: selectedAssignment._id, body: { attachments } }).unwrap();
      Alert.alert(t("room.success"), t("assignments.toast_submit_success"));
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleDeleteSubmission = async () => {
    if (!selectedAssignment) return;
    try {
      await deleteSubmission(selectedAssignment._id).unwrap();
      dispatch(
        assignmentsApi.util.updateQueryData("getMySubmission", selectedAssignment._id, (old: any) => {
          if (!old) return null;
          if (old.score !== undefined || old.feedback) {
            return {
              ...old,
              attachments: [],
              submittedAt: undefined,
              submissionStatus: "not_submitted",
            };
          }
          return null;
        })
      );
      dispatch(
        assignmentsApi.util.invalidateTags([
          { type: "Submissions", id: "LIST" },
          { type: "Submissions", id: `MY_${selectedAssignment._id}` },
          { type: "Assignments", id: "LIST" },
          { type: "Assignments", id: selectedAssignment._id },
        ])
      );
      try {
        refetchMySubmission();
      } catch (e) {}
      Alert.alert(t("room.success"), t("assignments.remove_submission"));
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleDeleteAssignment = async () => {
    if (!selectedAssignment) return;
    try {
      await deleteAssignment(selectedAssignment._id).unwrap();
      Alert.alert(t("room.success"), t("assignments.deleted_notice"));
      setSelectedAssignment(null);
      setView("list");
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleAddComment = async (
    targetAssignmentId: string,
    content: string,
    memberId?: string
  ) => {
    try {
      const newComment = await addAssignmentComment({
        assignmentId: targetAssignmentId,
        content,
        memberId,
      }).unwrap();
      if (newComment) {
        dispatch(
          assignmentsApi.util.updateQueryData("getAssignmentComments", targetAssignmentId, (draft) => {
            if (Array.isArray(draft)) {
              const exists = draft.some((c: any) => c._id === newComment._id);
              if (!exists) {
                draft.push(newComment);
              }
            }
          })
        );
      }
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || t("assignments.toast_error_generic"));
      throw err;
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!selectedAssignment) return;
    try {
      await deleteAssignmentComment({
        assignmentId: selectedAssignment._id,
        commentId,
      }).unwrap();
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || "Xóa phản hồi thất bại");
    }
  };

  const handleGradeSubmission = async (
    submissionId: string,
    score: number | undefined,
    feedback: string
  ) => {
    if (!selectedAssignment) return;
    try {
      await gradeSubmission({
        submissionId,
        body: { score, feedback },
        assignmentId: selectedAssignment._id,
      }).unwrap();
      try { refetchSubmissions(); } catch (e) {}
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  if (isLoading) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50">
        <ActivityIndicator size="large" color="#0052FF" />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-slate-50">
      {view === "list" && (
        <AssignmentList
          assignments={assignments}
          isTeacher={isTeacher}
          onSelect={handleSelectAssignment}
          onCreateClick={() => setView("create")}
          onCreateQuizClick={() => setView("create_quiz")}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          onRefresh={refetch}
          isRefreshing={isFetching}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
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
            if (view === "edit" && selectedAssignment && selectedAssignment.status !== "draft") {
              setView("detail");
            } else {
              setView("list");
              setSelectedAssignment(null);
            }
          }}
          onSubmit={handleCreateAssignment}
          isSubmitting={isCreating || isUpdating}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
        />
      )}

      {view === "create_quiz" && (
        <QuizCreate
          roomId={roomId}
          channels={channels}
          roomMembers={roomMembers}
          userId={userId}
          assignmentToEdit={undefined}
          onBack={() => {
            setView("list");
          }}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
        />
      )}

      {/* ─── Quiz: Làm bài ─── */}
      {view === "quiz_take" && selectedAssignment && (
        <QuizTake
          assignment={selectedAssignment}
          userId={userId}
          onBack={() => setView("detail")}
          onSubmitted={() => {
            setView("quiz_result");
          }}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
        />
      )}

      {/* ─── Quiz: Kết quả ─── */}
      {view === "quiz_result" && selectedAssignment && (
        <QuizResult
          assignment={selectedAssignment}
          userId={userId}
          onBack={() => {
            setView("detail");
          }}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
        />
      )}

      {/* ─── Quiz: Chấm tự luận (trưởng nhóm) ─── */}
      {view === "quiz_essay_grade" && selectedAssignment && (
        <QuizEssayGrading
          assignment={selectedAssignment}
          roomMembers={roomMembers}
          onBack={() => setView("detail")}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
        />
      )}

      {view === "detail" && selectedAssignment && (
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
          }}
          onSubmit={handleSubmitAssignment}
          isSubmitting={isSubmitting}
          onGradeClick={() => setView("grade")}
          onGradeSubmission={handleGradeSubmission}
          onEditAssignment={() => setView("edit")}
          refetchSubmission={isTeacher ? refetchSubmissions : refetchMySubmission}
          onDeleteSubmission={handleDeleteSubmission}
          onDeleteAssignment={handleDeleteAssignment}
          onAddComment={handleAddComment}
          onDeleteComment={handleDeleteComment}
          onOpenLeftDrawer={onOpenLeftDrawer}
          onOpenRightDrawer={onOpenRightDrawer}
          onCreateClick={() => setView("create")}
          onCreateQuizClick={() => setView("create_quiz")}
          onStartQuiz={
            selectedAssignment.type === "quiz" && !isTeacher
              ? () => setView("quiz_take")
              : undefined
          }
          onViewQuizResult={
            selectedAssignment.type === "quiz" && !isTeacher && mySubmission?.submittedAt
              ? () => setView("quiz_result")
              : undefined
          }
          onGradeEssay={
            selectedAssignment.type === "quiz" && isTeacher
              ? () => setView("quiz_essay_grade")
              : undefined
          }
        />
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
    </View>
  );
}
