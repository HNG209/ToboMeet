import React, { useEffect, useState, useRef } from "react";
import { View, ActivityIndicator, Text, TouchableOpacity, Alert } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { AppDispatch } from "../../lib/redux/store";
import {
  assignmentsApi,
  useGetAssignmentDetailQuery,
  useGetMySubmissionQuery,
  useGetSubmissionsQuery,
  useGetAssignmentCommentsQuery,
  useSubmitAssignmentMutation,
  useDeleteSubmissionMutation,
  useAddAssignmentCommentMutation,
  useDeleteAssignmentCommentMutation,
  useGradeSubmissionMutation,
} from "../../lib/redux/api/assignmentsApi";
import { supabase } from "../../lib/supabase";
import { socket } from "../../lib/socket";
import AssignmentDetail from "../../components/assignments/AssignmentDetail";
import AssignmentGrading from "../../components/assignments/AssignmentGrading";

export default function AssignmentDetailScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { t } = useTranslation();
  const router = useRouter();
  const { id, roomId: paramRoomId } = useLocalSearchParams<{ id: string; roomId?: string }>();
  const assignmentId = id as string;

  const [userId, setUserId] = useState<string>("");
  const [view, setView] = useState<"detail" | "grade">("detail");

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data.user) {
        setUserId(data.user.id);
      }
    });
  }, []);

  const {
    data: assignment,
    isLoading: isLoadingDetail,
    error: detailError,
    refetch: refetchDetail,
  } = useGetAssignmentDetailQuery(assignmentId, {
    skip: !assignmentId,
  });

  const isTeacher =
    assignment && userId
      ? assignment.createdBy === userId || assignment.isTeacher === true
      : false;

  const { data: mySubmission = null, refetch: refetchMySubmission } = useGetMySubmissionQuery(
    assignmentId,
    { skip: !assignmentId || isTeacher }
  );

  const { data: submissions = [], refetch: refetchSubmissions } = useGetSubmissionsQuery(
    assignmentId,
    { skip: !assignmentId || !isTeacher }
  );

  const { data: comments = [], refetch: refetchComments } = useGetAssignmentCommentsQuery(
    assignmentId,
    { skip: !assignmentId }
  );

  const [submitAssignment, { isLoading: isSubmitting }] = useSubmitAssignmentMutation();
  const [deleteSubmission] = useDeleteSubmissionMutation();
  const [addAssignmentComment] = useAddAssignmentCommentMutation();
  const [deleteAssignmentComment] = useDeleteAssignmentCommentMutation();
  const [gradeSubmission, { isLoading: isGrading }] = useGradeSubmissionMutation();

  const targetRoomId = assignment?.roomId || paramRoomId;

  const refetchDetailRef = useRef(refetchDetail);
  const refetchMySubmissionRef = useRef(refetchMySubmission);
  const refetchSubmissionsRef = useRef(refetchSubmissions);
  const refetchCommentsRef = useRef(refetchComments);
  const isTeacherRef = useRef(isTeacher);

  useEffect(() => { refetchDetailRef.current = refetchDetail; }, [refetchDetail]);
  useEffect(() => { refetchMySubmissionRef.current = refetchMySubmission; }, [refetchMySubmission]);
  useEffect(() => { refetchSubmissionsRef.current = refetchSubmissions; }, [refetchSubmissions]);
  useEffect(() => { refetchCommentsRef.current = refetchComments; }, [refetchComments]);
  useEffect(() => { isTeacherRef.current = isTeacher; }, [isTeacher]);

  // Chỉ giữ lại UI side-effect khi bài tập đang xem bị xóa.
  // Toàn bộ việc vá RTK Query cache do `useAssignmentsSyncSocket` đảm nhận, không refetch API.
  useEffect(() => {
    const handleAssignmentDeleted = (data: any) => {
      const eventAssignId = String(data?.assignmentId || data?._id || "");
      if (eventAssignId && eventAssignId === String(assignmentId)) {
        Alert.alert(t("room.notice"), t("assignments.deleted_notice"), [
          {
            text: "OK",
            onPress: () => {
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace("/dashboard");
              }
            },
          },
        ]);
      }
    };

    socket.on("assignment_deleted", handleAssignmentDeleted);

    return () => {
      socket.off("assignment_deleted", handleAssignmentDeleted);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignmentId, t]);

  const handleSubmitAssignment = async (attachments: any[]) => {
    if (!assignmentId) return;
    try {
      await submitAssignment({ id: assignmentId, body: { attachments } }).unwrap();
      Alert.alert(t("room.success"), t("assignments.toast_submit_success"));
      refetchMySubmission();
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleDeleteSubmission = async () => {
    if (!assignmentId) return;
    try {
      await deleteSubmission(assignmentId).unwrap();
      dispatch(
        assignmentsApi.util.updateQueryData("getMySubmission", String(assignmentId), (old: any) => {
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
          { type: "Submissions", id: `MY_${assignmentId}` },
          { type: "Assignments", id: "LIST" },
          { type: "Assignments", id: String(assignmentId) },
        ])
      );
      Alert.alert(t("room.success"), t("assignments.remove_submission"));
      refetchMySubmission();
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleAddComment = async (targetAssignmentId: string, content: string, memberId?: string) => {
    try {
      await addAssignmentComment({
        assignmentId: targetAssignmentId,
        content,
        memberId,
      }).unwrap();
      refetchComments();
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!assignmentId) return;
    try {
      await deleteAssignmentComment({
        assignmentId,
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
    if (!assignmentId) return;
    try {
      await gradeSubmission({
        submissionId,
        body: { score, feedback },
        assignmentId,
      }).unwrap();
      refetchSubmissions();
    } catch (err: any) {
      Alert.alert(t("room.error"), err?.data?.message || err?.message || t("assignments.toast_error_generic"));
    }
  };

  if (isLoadingDetail) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50">
        <ActivityIndicator size="large" color="#0052FF" />
      </View>
    );
  }

  if (detailError || !assignment) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50 p-6">
        <Feather name="alert-circle" size={48} color="#EF4444" />
        <Text className="text-slate-800 font-bold text-base mt-4 text-center">
          {t("assignments.deleted_notice")}
        </Text>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/dashboard"))}
          className="mt-6 bg-[#0052FF] px-6 py-3 rounded-xl"
        >
          <Text className="text-white font-bold text-sm">{t("dashboard.step_back")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-slate-50">
      {view === "detail" && (
        <AssignmentDetail
          assignment={assignment}
          submission={mySubmission}
          submissions={submissions}
          isTeacher={isTeacher}
          roomMembers={[]}
          comments={comments}
          userId={userId}
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/dashboard"))}
          onSubmit={handleSubmitAssignment}
          isSubmitting={isSubmitting}
          onGradeClick={() => setView("grade")}
          onGradeSubmission={handleGradeSubmission}
          refetchSubmission={refetchMySubmission}
          onDeleteSubmission={handleDeleteSubmission}
          onAddComment={handleAddComment}
          onDeleteComment={handleDeleteComment}
          onOpenLeftDrawer={() => (router.canGoBack() ? router.back() : router.replace("/dashboard"))}
        />
      )}

      {view === "grade" && (
        <AssignmentGrading
          assignment={assignment}
          submissions={submissions}
          roomMembers={[]}
          onBack={() => setView("detail")}
          onGrade={handleGradeSubmission}
          isGrading={isGrading}
        />
      )}
    </View>
  );
}
