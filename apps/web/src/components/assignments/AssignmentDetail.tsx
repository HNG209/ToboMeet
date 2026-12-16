import React, { useEffect, useState, useRef } from "react";
import { Assignment, Submission } from "./types";
import {
  ArrowLeft,
  Calendar,
  File,
  FileUp,
  CheckCircle2,
  Clock,
  UserCheck,
  Lock,
  ChevronDown,
  ChevronRight,
  Trash2,
  X,
  Plus,
  Grid,
  List,
  FolderPlus,
  Loader2,
  FileText,
  Paperclip,
  HelpCircle,
} from "lucide-react";
import { uploadReportEvidence } from "@/services/uploadService";
import { toast } from "sonner";
import { useSocket } from "@/hooks/useSocket";
import { useTranslations } from "next-intl";
import AssignmentDetailHeader from "./detail/AssignmentDetailHeader";
import SubmissionTabs from "./detail/SubmissionTabs";
import SubmissionMembersTable, { MemberWithSubmission } from "./detail/SubmissionMembersTable";
import GradingModal from "./detail/GradingModal";
import MemberCommentsModal from "./detail/MemberCommentsModal";
import { calculateSubmissionTiming } from "./utils/submissionTimeHelper";
import { downloadFileDirectly } from "./utils/downloadHelper";
import { useMemo } from "react";

interface AssignmentDetailProps {
  assignment: Assignment;
  submission: Submission | null;
  submissions?: Submission[];
  isTeacher: boolean;
  roomMembers: any[];
  comments?: any[];
  userId?: string;
  onBack: () => void;
  onSubmit: (attachments: any[]) => Promise<void>;
  isSubmitting: boolean;
  onGradeClick: () => void;
  onGrade?: (
    studentId: string,
    submissionId: string | undefined,
    score: number | undefined,
    feedback: string
  ) => Promise<void>;
  isGrading?: boolean;
  onEditAssignment?: () => void;
  refetchSubmission?: () => void;
  onDeleteSubmission: () => Promise<void>;
  onDeleteAssignment?: () => Promise<void>;
  onAddComment: (assignmentId: string, content: string, memberId?: string) => Promise<void>;
  onDeleteComment?: (commentId: string) => Promise<void>;
  onTakeQuiz?: () => void;
  onViewQuizResult?: () => void;
  onGradeQuizEssay?: () => void;
}

export default function AssignmentDetail({
  assignment,
  submission,
  submissions = [],
  isTeacher,
  roomMembers,
  comments = [],
  userId,
  onBack,
  onSubmit,
  isSubmitting,
  onGradeClick,
  onGrade,
  isGrading = false,
  onEditAssignment,
  refetchSubmission,
  onDeleteSubmission,
  onDeleteAssignment,
  onAddComment,
  onDeleteComment,
  onTakeQuiz,
  onViewQuizResult,
  onGradeQuizEssay,
}: AssignmentDetailProps) {
  const socket = useSocket();
  const t = useTranslations("room.assignments_i18n");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isCommentsExpanded, setIsCommentsExpanded] = useState(false);
  const [commentInput, setCommentInput] = useState("");
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [commentToDelete, setCommentToDelete] = useState<string | null>(null);
  const [isDeletingComment, setIsDeletingComment] = useState(false);

  const handleConfirmDeleteComment = async () => {
    if (!commentToDelete || !onDeleteComment || isDeletingComment) return;
    try {
      setIsDeletingComment(true);
      await onDeleteComment(commentToDelete);
      setCommentToDelete(null);
    } catch (e) {
      console.error("Delete comment error:", e);
    } finally {
      setIsDeletingComment(false);
    }
  };

  // Form states
  const [attachments, setAttachments] = useState<any[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [downloadingAttName, setDownloadingAttName] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"grid" | "list">("list");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Teacher View States
  const [activeTeacherTab, setActiveTeacherTab] = useState<"need_return" | "returned">("need_return");
  const [searchQuery, setSearchQuery] = useState("");
  const [gradingModalIndex, setGradingModalIndex] = useState<number | null>(null);
  const [activeCommentMember, setActiveCommentMember] = useState<MemberWithSubmission | null>(null);

  // Danh sách học viên mục tiêu (loại trừ người tạo)
  const targetMembers = useMemo(() => {
    const list = (roomMembers || []).filter(
      (m) => (m.userId || m.supabaseId) !== assignment.createdBy
    );
    if (assignment.recipientMemberIds && assignment.recipientMemberIds.length > 0) {
      const recipientSet = new Set(assignment.recipientMemberIds);
      return list.filter((m) => recipientSet.has(m.userId || m.supabaseId));
    }
    return list;
  }, [roomMembers, assignment.createdBy, assignment.recipientMemberIds]);

  // Ghép nối mỗi học viên với bài nộp tương ứng
  const membersWithSubmissions = useMemo<MemberWithSubmission[]>(() => {
    const subMap = new Map<string, Submission>();
    for (const s of submissions || []) {
      const existing = subMap.get(s.studentId);
      if (!existing) {
        subMap.set(s.studentId, s);
      } else {
        const existingHasSubmitted = !!existing.submittedAt;
        const currentHasSubmitted = !!s.submittedAt;
        if (!existingHasSubmitted && currentHasSubmitted) {
          subMap.set(s.studentId, s);
        } else if (existingHasSubmitted && currentHasSubmitted) {
          const sScore = s.score ?? (s as any).quizScore ?? -1;
          const exScore = existing.score ?? (existing as any).quizScore ?? -1;
          if (sScore > exScore) {
            subMap.set(s.studentId, s);
          }
        }
      }
    }

    return targetMembers.map((member) => {
      const uId = member.userId || member.supabaseId;
      const sub = subMap.get(uId);
      const isQuiz = assignment.type === "quiz";
      // Quiz: submittedAt being set is the authoritative signal of submission
      // Regular: require attachments or content
      const isSubmitted = isQuiz
        ? !!sub?.submittedAt
        : !!sub?.submittedAt &&
          ((sub.attachments && sub.attachments.length > 0) ||
            !!(sub as any).content);
      // For quiz: use quizScore as fallback when score not yet set (pending essay grading)
      const effectiveScore = sub?.score ?? (isQuiz ? sub?.quizScore : undefined);
      const gradingStatus = (sub as any)?.gradingStatus as string | null | undefined;
      // isGraded = teacher has completed all necessary grading:
      // - Regular assignment: score or feedback given
      // - Quiz: auto_graded (all MCQ) or manually graded (graded) by teacher
      //   pending_manual = still needs essay grading → not yet "returned"
      const isGraded = sub
        ? isQuiz
          ? gradingStatus === "auto_graded" || gradingStatus === "graded" || sub.score !== undefined
          : sub.score !== undefined || !!sub.feedback
        : false;
      const timing = calculateSubmissionTiming(sub?.submittedAt, assignment.deadline);

      return {
        userId: uId,
        displayName: member.displayName || "Người dùng",
        email: member.email,
        avatarUrl: member.avatarUrl,
        role: member.role,
        submission: sub,
        isSubmitted,
        isGraded,
        timing,
      };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetMembers, submissions, assignment.deadline, assignment.type]);

  // Lọc theo tìm kiếm và tab
  const filteredMembers = useMemo(() => {
    let list = membersWithSubmissions;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (m) =>
          m.displayName.toLowerCase().includes(q) ||
          (m.email && m.email.toLowerCase().includes(q))
      );
    }
    if (activeTeacherTab === "returned") {
      return list.filter((m) => m.isGraded);
    } else {
      // Cần trả về: bao gồm đã nộp chưa chấm và chưa nộp
      return list.filter((m) => !m.isGraded);
    }
  }, [membersWithSubmissions, searchQuery, activeTeacherTab]);

  const needReturnCount = useMemo(
    () => membersWithSubmissions.filter((m) => m.isSubmitted && !m.isGraded).length,
    [membersWithSubmissions]
  );
  const returnedCount = useMemo(
    () => membersWithSubmissions.filter((m) => m.isGraded).length,
    [membersWithSubmissions]
  );

  // Sync attachments with submission when it changes
  useEffect(() => {
    if (submission) {
      setAttachments(submission.attachments || []);
    } else {
      setAttachments([]);
    }
  }, [submission]);

  const hasActiveSubmission = !!(
    submission &&
    submission.submissionStatus !== "not_submitted" &&
    submission.submittedAt
  );

  const assignmentId = String(assignment?._id || (assignment as any)?.id || "");
  const assignmentRoomId = assignment?.roomId;

  const isTeacherRef = useRef(isTeacher);
  useEffect(() => {
    isTeacherRef.current = isTeacher;
  }, [isTeacher]);

  const refetchSubmissionRef = useRef(refetchSubmission);
  useEffect(() => {
    refetchSubmissionRef.current = refetchSubmission;
  }, [refetchSubmission]);

  // Việc đồng bộ realtime chấm điểm / hủy bài nộp đã do `useAssignmentsSyncSocket` vá thẳng vào RTK Query cache (không refetch).

  // Date formatting helpers matching Moodle format (e.g. Sunday, 15 December 2024, 12:00 AM)
  const formatLMSDate = (dateStr: string | Date) => {
    if (!dateStr) return "-";
    const date = new Date(dateStr);
    const weekdays = [
      t("detail.weekdays.0"),
      t("detail.weekdays.1"),
      t("detail.weekdays.2"),
      t("detail.weekdays.3"),
      t("detail.weekdays.4"),
      t("detail.weekdays.5"),
      t("detail.weekdays.6"),
    ];
    const months = [
      t("detail.months.0"),
      t("detail.months.1"),
      t("detail.months.2"),
      t("detail.months.3"),
      t("detail.months.4"),
      t("detail.months.5"),
      t("detail.months.6"),
      t("detail.months.7"),
      t("detail.months.8"),
      t("detail.months.9"),
      t("detail.months.10"),
      t("detail.months.11"),
    ];

    const weekday = weekdays[date.getDay()];
    const day = date.getDate();
    const month = months[date.getMonth()];
    const year = date.getFullYear();

    let hours = date.getHours();
    const minutes = date.getMinutes().toString().padStart(2, "0");
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12;
    const timeStr = `${hours}:${minutes} ${ampm}`;

    return `${weekday}, ${day} ${month} ${year}, ${timeStr}`;
  };

  const getRemainingOrOverdueText = (deadlineStr: string, submissionDateStr?: string) => {
    if (!deadlineStr) return "-";
    const deadline = new Date(deadlineStr);
    const target = submissionDateStr ? new Date(submissionDateStr) : new Date();

    const diffMs = deadline.getTime() - target.getTime();
    const isOverdue = diffMs < 0;
    const absDiff = Math.abs(diffMs);

    const totalSeconds = Math.floor(absDiff / 1000);
    const totalMinutes = Math.floor(totalSeconds / 60);
    const totalHours = Math.floor(totalMinutes / 60);
    const totalDays = Math.floor(totalHours / 24);

    const years = Math.floor(totalDays / 365);
    const remainingDays = totalDays % 365;

    let timeText = "";
    if (years > 0) {
      timeText = t("detail.time_units.years_days", { years, days: remainingDays });
    } else if (totalDays > 0) {
      const remainingHours = totalHours % 24;
      timeText = t("detail.time_units.days_hours", { days: totalDays, hours: remainingHours });
    } else if (totalHours > 0) {
      const remainingMinutes = totalMinutes % 60;
      timeText = t("detail.time_units.hours_minutes", { hours: totalHours, minutes: remainingMinutes });
    } else if (totalMinutes > 0) {
      const remainingSeconds = totalSeconds % 60;
      timeText = t("detail.time_units.minutes_seconds", { minutes: totalMinutes, seconds: remainingSeconds });
    } else {
      timeText = t("detail.time_units.seconds", { seconds: totalSeconds });
    }

    if (submissionDateStr) {
      if (isOverdue) {
        return <span className="text-red-600 font-medium">{t("detail.remaining_overdue.submitted_late", { time: timeText })}</span>;
      } else {
        return <span className="text-brand-600 font-medium">{t("detail.remaining_overdue.submitted_early", { time: timeText })}</span>;
      }
    } else {
      if (isOverdue) {
        return <span className="text-red-600 font-bold">{t("detail.remaining_overdue.late", { time: timeText })}</span>;
      } else {
        return <span className="text-slate-700 font-medium">{t("detail.remaining_overdue.left", { time: timeText })}</span>;
      }
    }
  };

  const getFileIconAndStyle = (fileName: string) => {
    const ext = fileName.split(".").pop()?.toLowerCase();
    switch (ext) {
      case "pdf":
        return { style: "bg-red-50 text-red-600 border-red-100", label: "PDF" };
      case "zip":
      case "rar":
      case "7z":
        return { style: "bg-purple-50 text-purple-600 border-purple-100", label: "ZIP" };
      case "doc":
      case "docx":
        return { style: "bg-blue-50 text-blue-600 border-blue-100", label: "Word" };
      case "xls":
      case "xlsx":
        return { style: "bg-emerald-50 text-emerald-600 border-emerald-100", label: "Excel" };
      case "png":
      case "jpg":
      case "jpeg":
      case "webp":
        return { style: "bg-amber-50 text-amber-600 border-amber-100", label: "Image" };
      default:
        return { style: "bg-slate-50 text-slate-600 border-slate-100", label: "File" };
    }
  };

  const formatScoreDisplay = (score?: number, maxScore?: number) => {
    const formattedScore = (score ?? 0).toLocaleString("vi-VN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const formattedMax = (maxScore ?? 100).toLocaleString("vi-VN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `${formattedScore} / ${formattedMax}`;
  };

  // Upload handler for files
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    if (attachments.length + files.length > 20) {
      toast.error(t("detail.toast_file_limit"));
      return;
    }

    setIsUploading(true);
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size > 10 * 1024 * 1024) {
          toast.error(t("detail.toast_file_size", { name: file.name }));
          continue;
        }

        const uploaded = await uploadReportEvidence(file);
        setAttachments((prev) => [
          ...prev,
          {
            name: file.name,
            url: uploaded.url,
            size: file.size,
            type: file.type,
            uploadedAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || t("detail.toast_upload_fail"));
    } finally {
      setIsUploading(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    if (attachments.length + files.length > 20) {
      toast.error(t("detail.toast_file_limit"));
      return;
    }

    setIsUploading(true);
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size > 10 * 1024 * 1024) {
          toast.error(t("detail.toast_file_size", { name: file.name }));
          continue;
        }

        const uploaded = await uploadReportEvidence(file);
        setAttachments((prev) => [
          ...prev,
          {
            name: file.name,
            url: uploaded.url,
            size: file.size,
            type: file.type,
            uploadedAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || t("detail.toast_upload_fail"));
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveAttachment = (idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveSubmission = async () => {
    if (attachments.length === 0) {
      toast.error(t("detail.toast_min_one_file"));
      return;
    }
    await onSubmit(attachments);
    setIsFormOpen(false);
  };

  const handleAddCommentSubmit = async () => {
    if (!commentInput.trim() || !assignment) return;
    await onAddComment(assignment._id, commentInput.trim());
    setCommentInput("");
  };

  const resolveMemberName = (userId: string) => {
    const member = roomMembers.find((m) => m.userId === userId || m.supabaseId === userId);
    return member?.displayName || t("detail.member_fallback");
  };

  const getRoleLabel = (role: string) => {
    const r = role?.toLowerCase();
    if (r === "owner" || r === "admin") {
      return t("detail.roles.leader");
    }
    return null;
  };

  const now = new Date();
  const isOverdue = assignment.deadline ? now > new Date(assignment.deadline) : false;
  // Nhiệm vụ bị khóa nộp: hết hạn VÀ chính sách là khóa sau deadline
  const isLocked = isOverdue && assignment.submissionPolicy === "lock_after_deadline";

  // Kiểm tra riêng bài trắc nghiệm: đã hết hạn (quá deadline / quá closeDate / quá endDate / hoặc tắt acceptingResponses)
  const isQuizSettingsExpired = assignment.type === "quiz" && (
    (assignment.quizSettings?.closeDate ? now > new Date(assignment.quizSettings.closeDate) : false) ||
    (assignment.quizSettings?.endDate ? now > new Date(assignment.quizSettings.endDate) : false) ||
    assignment.quizSettings?.acceptingResponses === false
  );
  const isQuizExpired = assignment.type === "quiz" && (isOverdue || isQuizSettingsExpired || isLocked);

  // 1. TRƯỞNG NHÓM VIEW (QUẢN LÝ NHIỆM VỤ, TABS & CHẤM BÀI)
  if (isTeacher) {
    return (
      <div className="flex-1 flex flex-col h-full bg-slate-50 overflow-hidden">
        {/* Header thông tin nhiệm vụ + Sửa + Menu 3 chấm xuất Excel */}
        <AssignmentDetailHeader
          assignment={assignment}
          isTeacher={isTeacher}
          onBack={onBack}
          onEdit={() => onEditAssignment && onEditAssignment()}
          onDelete={onDeleteAssignment}
        />

        {/* Quiz Banner for Teacher */}
        {assignment.type === "quiz" && onGradeQuizEssay && (
          <div className="px-6 py-2.5 bg-blue-50 border-b border-blue-100 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-blue-800 font-semibold">
              <HelpCircle className="w-4 h-4 text-[#0052FF]" />
              <span>{t("quiz_banner_type")}</span>
            </div>
            <button
              type="button"
              onClick={onGradeQuizEssay}
              className="px-3 py-1.5 bg-[#0052FF] hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors"
            >
              {t("quiz_grade_essay_btn")}
            </button>
          </div>
        )}

        {/* 2 Tabs quản lý trạng thái + Tìm kiếm */}
        <SubmissionTabs
          activeTab={activeTeacherTab}
          onTabChange={setActiveTeacherTab}
          needReturnCount={needReturnCount}
          returnedCount={returnedCount}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
        />

        {/* Bảng danh sách thành viên */}
        <SubmissionMembersTable
          assignment={assignment}
          members={filteredMembers}
          activeTab={activeTeacherTab}
          comments={comments}
          onOpenComments={(member) => setActiveCommentMember(member)}
          onSelectMember={(item) => {
            const idx = filteredMembers.findIndex((m) => m.userId === item.userId);
            if (idx !== -1) {
              setGradingModalIndex(idx);
            }
          }}
        />

        {/* Modal bình luận theo từng thành viên */}
        <MemberCommentsModal
          isOpen={!!activeCommentMember}
          onClose={() => setActiveCommentMember(null)}
          assignment={assignment}
          member={activeCommentMember}
          comments={comments.filter((c: any) => {
            const mId = activeCommentMember?.userId;
            return (c.memberId || c.userId) === mId;
          })}
          currentUserId={userId}
          onAddComment={(content) =>
            onAddComment(
              assignment._id,
              content,
              activeCommentMember?.userId
            )
          }
          onDeleteComment={onDeleteComment}
        />

        {/* Modal chấm bài chia đôi màn hình khi click học viên */}
        {gradingModalIndex !== null && onGrade && (
          <GradingModal
            isOpen={gradingModalIndex !== null}
            onClose={() => setGradingModalIndex(null)}
            assignment={assignment}
            members={filteredMembers}
            currentMemberIndex={gradingModalIndex}
            onNavigateMember={(newIdx) => setGradingModalIndex(newIdx)}
            onGrade={onGrade}
            isGrading={!!isGrading}
          />
        )}
      </div>
    );
  }

  // 2. THÀNH VIÊN VIEW (XÂY DỰNG GIAO DIỆN KIỂU LMS HOÀN CHỈNH)
  return (
    <div className="flex-1 flex flex-col min-h-0 bg-slate-50 overflow-hidden relative">
      {/* Header */}
      <div className="h-14 px-6 border-b border-slate-200 bg-white flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500 transition-colors"
          >
            <ArrowLeft size={18} />
          </button>
          <span className="font-bold text-slate-800 text-sm">{t("detail.title")}</span>
        </div>
      </div>

      {/* Main Container */}
      <div className="flex-1 overflow-y-auto p-6 pb-24 flex flex-col gap-6 max-w-none w-full px-8">
        {/* Title */}
        <h1 className="text-xl font-bold text-slate-900 leading-tight">
          {assignment.title}
        </h1>

        {/* Opened & Due time */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col gap-2">
          <div className="text-xs text-slate-600">
            <span className="font-bold text-slate-800">{t("detail.opened")}:</span>{" "}
            {formatLMSDate(assignment.createdAt)}
          </div>
          <div className="text-xs text-slate-600">
            <span className="font-bold text-slate-800">{t("detail.due")}:</span>{" "}
            {formatLMSDate(assignment.deadline)}
          </div>
        </div>

        {/* Instructions and Teacher Attachments */}
        {(assignment.description || (assignment.attachments && assignment.attachments.length > 0)) && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col gap-5">
            {/* 1. Phần Mô tả nhiệm vụ */}
            {assignment.description && (
              <div className="flex flex-col gap-2">
                <div className="text-slate-800 font-bold text-sm">
                  {t("detail.description_title", { defaultValue: "Mô tả nhiệm vụ" })}
                </div>
                <div className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap bg-slate-50/60 p-3.5 rounded-xl border border-slate-100">
                  {assignment.description}
                </div>
              </div>
            )}

            {/* 2. Phần Tệp đính kèm nhiệm vụ */}
            {assignment.attachments && assignment.attachments.length > 0 && (
              <div className={`flex flex-col gap-2.5 ${assignment.description ? 'border-t border-slate-100 pt-5' : ''}`}>
                <div className="text-slate-800 font-bold text-sm">
                  {t("detail.attachments_title", { defaultValue: "Tệp đính kèm" })}
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  {assignment.attachments.map((file, idx) => {
                    const fileMeta = getFileIconAndStyle(file.name);
                    const isDownloading = downloadingAttName === file.name;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={async () => {
                          if (downloadingAttName) return;
                          setDownloadingAttName(file.name);
                          try {
                            await downloadFileDirectly(file.url, file.name);
                          } finally {
                            setDownloadingAttName(null);
                          }
                        }}
                        disabled={isDownloading}
                        className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 hover:border-brand-500 hover:bg-slate-100/70 rounded-xl text-xs transition-all hover:text-brand-600 cursor-pointer active:bg-slate-200 disabled:opacity-75 text-left group shadow-2xs"
                        title={`Tải xuống ${file.name}`}
                      >
                        <div className="flex items-center gap-2.5 truncate min-w-0 flex-1 mr-2">
                          {isDownloading ? (
                            <Loader2 size={16} className="text-brand-600 animate-spin shrink-0" />
                          ) : (
                            <File size={16} className="text-slate-400 group-hover:text-brand-600 shrink-0 transition-colors" />
                          )}
                          <span className="font-medium text-slate-700 group-hover:text-slate-900 truncate">{file.name}</span>
                        </div>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 ${fileMeta.style}`}>
                          {fileMeta.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}



        {/* Action Button for Member */}
        <div className="flex gap-3 flex-wrap">
          {assignment.type === "quiz" ? (
            submission?.submittedAt || (submission?.quizAnswers && submission.quizAnswers.length > 0) ? (
              <>
                <button
                  type="button"
                  onClick={onViewQuizResult}
                  className="px-5 py-2.5 bg-[#0052FF] hover:bg-blue-700 text-white rounded-xl text-sm font-bold transition-all shadow-sm flex items-center justify-center cursor-pointer active:scale-98"
                >
                  <span>{t("quiz_view_result_btn")}</span>
                </button>
                {assignment.quizSettings?.allowMultipleAttempts && !isQuizExpired && (
                  <button
                    type="button"
                    onClick={onTakeQuiz}
                    className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-sm font-bold transition-all shadow-sm flex items-center gap-2 cursor-pointer active:scale-98 border border-slate-200"
                  >
                    <span>{t("quiz_retake_btn")}</span>
                  </button>
                )}
              </>
            ) : isQuizExpired ? (
              <div className="flex items-center gap-2 px-4 py-2.5 bg-red-50 border border-red-100 text-red-600 rounded-xl text-xs font-semibold">
                <Lock size={14} />
                <span>{t("quiz_locked_notice")}</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={onTakeQuiz}
                className="px-5 py-2.5 bg-[#0052FF] hover:bg-blue-700 text-white rounded-xl text-sm font-bold transition-all shadow-sm flex items-center justify-center cursor-pointer active:scale-98"
              >
                <span>{t("quiz_start_btn")}</span>
              </button>
            )
          ) : isLocked ? (
            /* Nhiệm vụ đã khóa — không cho nộp/sửa bài mới */
            <div className="flex items-center gap-2 px-4 py-2.5 bg-red-50 border border-red-100 text-red-600 rounded-xl text-xs font-semibold">
              <Lock size={14} />
              <span>{t("assignment_expired_locked")}</span>
            </div>
          ) : !hasActiveSubmission ? (
            <button
              onClick={() => setIsFormOpen(true)}
              className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-bold transition-all shadow-sm flex items-center gap-1.5 cursor-pointer active:scale-98"
            >
              <span>{t("detail.add_submission")}</span>
            </button>
          ) : (
            <>
              {/* Chỉ cho sửa/xóa khi chưa bị khóa */}
              <button
                onClick={() => setIsFormOpen(true)}
                className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-98"
              >
                {t("detail.edit_submission")}
              </button>
              <button
                onClick={() => setShowConfirmDelete(true)}
                className="px-5 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 hover:border-red-300 rounded-xl text-xs font-bold transition-all cursor-pointer active:scale-98"
              >
                {t("detail.remove_submission")}
              </button>
            </>
          )}
        </div>

        {/* Accordion File picker Form (Popup Modal) */}
        {isFormOpen && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in p-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col w-full max-w-2xl transform transition-all duration-300">
              <button
                onClick={() => setIsFormOpen(false)}
                className="flex justify-between items-center px-6 py-4 border-b border-slate-100 font-bold text-base text-slate-800 hover:bg-slate-50/50 shrink-0"
              >
                <div className="flex items-center gap-2">
                  <ChevronDown size={20} />
                  <span>{hasActiveSubmission ? t("detail.edit_submission") : t("detail.add_submission")}</span>
                </div>
              </button>

              <div className="p-6 flex flex-col gap-5 max-h-[75vh] overflow-y-auto">
                <div className="flex justify-between items-center text-[10px] text-slate-400">
                  <span>{t("detail.submitted_files")}</span>
                  <span>{t("detail.max_size_hint")}</span>
                </div>

                {/* Toolbar */}
                <div className="flex justify-between items-center bg-slate-50 border border-slate-200 rounded-t-xl p-2 text-slate-500 text-xs">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="p-1 hover:bg-slate-200 rounded text-slate-600"
                      title="Thêm file"
                    >
                      <Plus size={16} />
                    </button>
                    <button className="p-1 hover:bg-slate-200 rounded text-slate-600 opacity-55 cursor-not-allowed">
                      <FolderPlus size={16} />
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => setViewMode("grid")}
                      className={`p-1 rounded ${viewMode === "grid" ? "bg-white text-slate-800 shadow-xs" : "hover:bg-slate-200"}`}
                    >
                      <Grid size={14} />
                    </button>
                    <button
                      onClick={() => setViewMode("list")}
                      className={`p-1 rounded ${viewMode === "list" ? "bg-white text-slate-800 shadow-xs" : "hover:bg-slate-200"}`}
                    >
                      <List size={14} />
                    </button>
                  </div>
                </div>

                <input
                  type="file"
                  multiple
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.rar,.7z,image/*"
                  className="hidden"
                />

                {/* Drag and Drop Zone */}
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  className="border-x border-b border-slate-200 p-8 flex flex-col items-center justify-center gap-3 bg-slate-50/20 text-slate-400 min-h-[160px] rounded-b-xl hover:border-brand-500 hover:bg-slate-50/40 transition-all relative"
                >
                  {isUploading ? (
                    <>
                      <Loader2 size={32} className="animate-spin text-brand-600" />
                      <span className="text-xs text-slate-500 font-medium">{t("detail.uploading_hint")}</span>
                    </>
                  ) : attachments.length === 0 ? (
                    <>
                      <FileUp size={36} className="opacity-40" />
                      <span className="text-xs text-slate-500 font-medium">{t("detail.drop_zone_hint")}</span>
                    </>
                  ) : viewMode === "grid" ? (
                    <div className="grid grid-cols-3 gap-3 w-full">
                      {attachments.map((file, idx) => {
                        const meta = getFileIconAndStyle(file.name);
                        return (
                          <div key={idx} className="border border-slate-200 rounded-xl p-3 bg-white flex flex-col items-center gap-2 relative">
                            <button
                              onClick={() => handleRemoveAttachment(idx)}
                              className="absolute top-1.5 right-1.5 p-1 bg-red-50 text-red-500 rounded-full hover:bg-red-100"
                            >
                              <X size={12} />
                            </button>
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${meta.style}`}>
                              {meta.label}
                            </span>
                            <span className="text-[11px] text-slate-700 truncate w-full text-center">{file.name}</span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2 w-full">
                      {attachments.map((file, idx) => {
                        const meta = getFileIconAndStyle(file.name);
                        return (
                          <div key={idx} className="flex justify-between items-center bg-white border border-slate-100 p-2.5 rounded-xl text-xs w-full">
                            <div className="flex items-center gap-2 truncate">
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0 ${meta.style}`}>
                                {meta.label}
                              </span>
                              <span className="font-medium text-slate-700 truncate">{file.name}</span>
                            </div>
                            <button
                              onClick={() => handleRemoveAttachment(idx)}
                              className="p-1 hover:bg-red-50 text-red-500 rounded-lg"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="text-[10px] text-slate-400">
                  {t("detail.accepted_types")}
                </div>

                {/* Form actions */}
                <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                  <button
                    onClick={() => setIsFormOpen(false)}
                    className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-semibold rounded-lg transition-all"
                  >
                    {t("detail.cancel")}
                  </button>
                  <button
                    onClick={handleSaveSubmission}
                    disabled={isSubmitting || isUploading}
                    className="px-5 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-slate-300 text-white text-xs font-bold rounded-lg transition-all shadow-sm"
                  >
                    {t("detail.save_changes")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Trạng thái bài nộp Table */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col">
          <div className="px-6 py-4 border-b border-slate-100">
            <h3 className="font-bold text-slate-800 text-base">{t("detail.submit_status")}</h3>
          </div>

          <table className="w-full text-xs text-left border-collapse">
            <tbody>
              {/* Trạng thái bài nộp */}
              <tr className="border-b border-slate-100">
                <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                  {t("detail.submit_status")}
                </td>
                <td className="p-4">
                  {hasActiveSubmission ? (
                    <span className="inline-block px-3 py-1 bg-brand-50 text-brand-700 border border-brand-100 font-semibold rounded-md">
                      {t("detail.submit_status_submitted")}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">{t("detail.submit_status_not_submitted")}</span>
                  )}
                </td>
              </tr>

              {/* Trạng thái chấm điểm */}
              <tr className="border-b border-slate-100">
                <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                  {t("detail.grade_status")}
                </td>
                <td className="p-4">
                  {submission?.score !== undefined ? (
                    <span className="inline-block px-3 py-1 bg-purple-50 text-purple-700 border border-purple-100 font-semibold rounded-md">
                      {t("detail.grade_status_graded", { score: submission.score ?? 0, maxScore: assignment.maxScore ?? 0 })}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-semibold">{t("detail.grade_status_not_graded")}</span>
                  )}
                </td>
              </tr>

              {/* Thời gian còn lại */}
              <tr className="border-b border-slate-100">
                <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                  {t("detail.time_remaining")}
                </td>
                <td className="p-4">
                  {hasActiveSubmission
                    ? getRemainingOrOverdueText(assignment.deadline, submission?.submittedAt)
                    : getRemainingOrOverdueText(assignment.deadline)}
                </td>
              </tr>

              {/* Chỉnh sửa lần cuối */}
              {hasActiveSubmission && submission?.submittedAt && (
                <tr className="border-b border-slate-100">
                  <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                    {t("detail.last_modified")}
                  </td>
                  <td className="p-4 text-slate-600">
                    {formatLMSDate(submission.updatedAt || submission.submittedAt)}
                  </td>
                </tr>
              )}

              {/* Nộp tập tin */}
              {hasActiveSubmission && submission?.attachments && submission.attachments.length > 0 && (
                <tr className="border-b border-slate-100">
                  <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                    {t("detail.submitted_files")}
                  </td>
                  <td className="p-4">
                    <div className="flex flex-col gap-2.5">
                      {submission.attachments.map((file, idx) => {
                        const meta = getFileIconAndStyle(file.name);
                        return (
                          <a
                            key={idx}
                            href={file.url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-2 hover:underline hover:text-brand-600 transition-colors"
                          >
                            <File size={16} className="text-slate-400 shrink-0" />
                            <span className="text-slate-700 font-medium truncate max-w-[240px]">{file.name}</span>
                            {file.uploadedAt && (
                              <span className="text-[10px] text-slate-400">
                                ({new Date(file.uploadedAt).toLocaleString("vi-VN")})
                              </span>
                            )}
                          </a>
                        );
                      })}
                    </div>
                  </td>
                </tr>
              )}

              {/* Bình luận */}
              <tr>
                <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100 rounded-bl-2xl">
                  {t("detail.comments_label")}
                </td>
                <td className="p-4 rounded-br-2xl">
                  <div className="flex flex-col gap-3 pb-3">
                    <button
                      onClick={() => setIsCommentsExpanded(!isCommentsExpanded)}
                      className="flex items-center gap-1 text-xs text-slate-700 hover:text-slate-800 font-semibold"
                    >
                      {isCommentsExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span>{t("detail.comments_count", { count: comments.length })}</span>
                    </button>

                    {isCommentsExpanded && (
                      <div className="flex flex-col gap-3 mt-2 border-t border-slate-100 pt-3">
                        {comments.length > 0 ? (
                          <div className="flex flex-col gap-2.5 max-h-52 overflow-y-auto">
                            {comments.map((comment, index) => (
                              <div key={index} className="bg-slate-50 border border-slate-100 p-2.5 rounded-xl flex flex-col gap-0.5">
                                {/* Row 1: TÊN (trái) và BUTTON XÓA (phải) */}
                                <div className="flex justify-between items-center text-[10px]">
                                  <span className="font-bold text-slate-700 flex items-center gap-1.5">
                                    {resolveMemberName(comment.userId)}
                                    {getRoleLabel(comment.role) && (
                                      <span className="text-[9px] bg-brand-50 text-brand-700 border border-brand-100 px-1 py-0.2 rounded font-semibold uppercase">
                                        {getRoleLabel(comment.role)}
                                      </span>
                                    )}
                                  </span>
                                  {comment.userId === userId && onDeleteComment && (
                                    <button
                                      type="button"
                                      onClick={() => setCommentToDelete(comment._id)}
                                      className="text-slate-400 hover:text-red-500 p-0.5 rounded transition-colors"
                                      title={t("detail.delete_comment_btn")}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  )}
                                </div>

                                {/* Row 2: THỜI GIAN */}
                                <span className="text-[10px] text-slate-400">
                                  {new Date(comment.createdAt).toLocaleString("vi-VN")}
                                </span>

                                {/* Row 3: NỘI DUNG */}
                                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{comment.content}</p>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 italic">{t("detail.no_comments")}</span>
                        )}

                        {/* Add comment box */}
                        <div className="flex gap-2 items-end">
                          <textarea
                            rows={2}
                            value={commentInput}
                            onChange={(e) => setCommentInput(e.target.value)}
                            placeholder={t("detail.write_reply")}
                            className="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-xs focus:outline-none resize-none"
                          />
                          <button
                            onClick={handleAddCommentSubmit}
                            disabled={!commentInput.trim()}
                            className="px-3.5 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-slate-300 text-white rounded-lg text-[11px] font-bold shadow-xs transition-colors"
                          >
                            {t("detail.send")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Khối Nhận xét (Feedback) */}
        {submission && (submission.score !== undefined || submission.gradedAt || submission.feedback) && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col">
            <div className="px-6 py-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-800 text-base">{t("detail.feedback_title")}</h3>
            </div>

            <table className="w-full text-xs text-left border-collapse">
              <tbody>
                {/* Dòng 1: Đánh giá */}
                <tr className="border-b border-slate-100">
                  <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100">
                    {t("detail.grade_label")}
                  </td>
                  <td className="p-4 text-slate-700 font-medium">
                    {formatScoreDisplay(submission.score, assignment.maxScore)}
                  </td>
                </tr>

                {/* Dòng 2: Đánh giá cho */}
                <tr className={submission.feedback ? "border-b border-slate-100" : ""}>
                  <td className={`w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100 ${!submission.feedback ? "rounded-bl-2xl" : ""}`}>
                    {t("detail.graded_on_label")}
                  </td>
                  <td className={`p-4 text-slate-700 ${!submission.feedback ? "rounded-br-2xl" : ""}`}>
                    {formatLMSDate(submission.gradedAt || submission.updatedAt)}
                  </td>
                </tr>

                {/* Dòng 3: Lời nhận xét (nếu có) */}
                {submission.feedback && (
                  <tr>
                    <td className="w-1/3 p-4 bg-slate-50/50 font-bold text-slate-700 border-r border-slate-100 rounded-bl-2xl">
                      {t("detail.feedback_comments_label")}
                    </td>
                    <td className="p-4 text-slate-700 whitespace-pre-wrap rounded-br-2xl">
                      {submission.feedback}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Popup */}
      {showConfirmDelete && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 mx-4 flex flex-col transform transition-all duration-300">
            <h3 className="text-base font-bold text-slate-900 mb-2">{t("detail.delete_confirm_title")}</h3>
            <p className="text-xs text-slate-600 mb-6 leading-relaxed">
              {t("detail.delete_confirm_desc")}
            </p>
            <div className="flex justify-end gap-3 shrink-0">
              <button
                onClick={() => setShowConfirmDelete(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors border border-slate-200"
              >
                {t("detail.cancel")}
              </button>
              <button
                onClick={async () => {
                  if (onDeleteAssignment && isTeacher) {
                    await onDeleteAssignment();
                  } else {
                    await onDeleteSubmission();
                  }
                  setShowConfirmDelete(false);
                }}
                className="px-4 py-2 text-xs font-bold text-white bg-[#d9534f] hover:bg-[#c9302c] rounded-lg transition-colors shadow-sm"
              >
                {t("detail.delete_confirm_btn")}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Delete Comment Confirmation Popup */}
      {commentToDelete && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-xs animate-fade-in p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 mx-4 flex flex-col transform transition-all duration-300">
            <h3 className="text-base font-bold text-slate-900 mb-2">
              {t("detail.confirm_delete_comment_title")}
            </h3>
            <p className="text-xs text-slate-600 mb-6 leading-relaxed">
              {t("detail.confirm_delete_comment_msg")}
            </p>
            <div className="flex justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setCommentToDelete(null)}
                disabled={isDeletingComment}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors border border-slate-200"
              >
                {t("detail.cancel_btn")}
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteComment}
                disabled={isDeletingComment}
                className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:bg-red-300 rounded-lg transition-colors shadow-sm flex items-center gap-1.5"
              >
                {isDeletingComment && <Loader2 size={13} className="animate-spin" />}
                {t("detail.delete_comment_btn")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
