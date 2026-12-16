// hooks/socket/useNewsFeedSyncSocket.ts
"use client";

import { useEffect, useRef } from "react";
import { useDispatch, useStore } from "react-redux";
import { useSocket } from "@/hooks/useSocket";
import {
  newsFeedApi,
  PostDto,
  CommentDto,
  ReactionStatDto,
  ReactionDto,
  AuthorDto,
} from "@/lib/redux/api/newsFeedApi";
import { usersApi } from "@/lib/redux/api/usersApi";
import { createClient } from "@/lib/supabase/client";
import { AppDispatch, RootState } from "@/lib/redux/store";

type PostUpdatedPayload = Partial<PostDto> & {
  _id: string;
  roomId?: string;
  channelId?: string;
};

type PostDeletedPayload = {
  postId: string;
  roomId?: string;
  channelId?: string;
};

type PostReactionUpdatedPayload = {
  postId: string;
  roomId?: string;
  channelId?: string;
  userId?: string;
  userReaction?: string | null;
  reactionStats: ReactionStatDto[];
  reactedAt?: string;
  actor?: AuthorDto;
};

type CommentCreatedPayload = CommentDto & {
  roomId?: string;
  channelId?: string;
};

type CommentUpdatedPayload = Partial<CommentDto> & {
  _id: string;
  postId: string;
  roomId?: string;
  channelId?: string;
};

type CommentDeletedPayload = {
  commentId: string;
  deletedCommentIds?: string[];
  deletedCount?: number;
  postId: string;
  parentId?: string | null;
  roomId?: string;
  channelId?: string;
};

type CommentReactionUpdatedPayload = {
  commentId: string;
  postId: string;
  roomId?: string;
  channelId?: string;
  userId?: string;
  type?: string | null;
  reactions: ReactionDto[];
};

const MAX_SEEN_IDS = 500;

function trackSeenId(set: Set<string>, id: string): boolean {
  if (!id) return false;
  if (set.has(id)) return false;
  set.add(id);
  if (set.size > MAX_SEEN_IDS) {
    const first = set.values().next().value;
    if (first !== undefined) set.delete(first);
  }
  return true;
}

/**
 * Lắng nghe đồng bộ toàn cục (qua `user_${userId}`) cho toàn bộ NewsFeed (Post, Comment, Reaction):
 * - Hoạt động kể cả khi người dùng ở ngoài phòng, ở kênh khác hoặc trên thiết bị khác.
 * - Chỉ vá (patch) trực tiếp vào RTK Query cache bằng dữ liệu delta, TUYỆT ĐỐI không refetch API.
 * - Chỉ cập nhật những cache entry ĐÃ TỒN TẠI (status === "fulfilled").
 */
export function useNewsFeedSyncSocket() {
  const socket = useSocket();
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const currentUserIdRef = useRef<string | undefined>(undefined);
  const seenCreatedCommentsRef = useRef<Set<string>>(new Set());
  const seenDeletedCommentsRef = useRef<Set<string>>(new Set());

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

    const getCachedPostsTargets = (
      roomId?: string,
      channelId?: string,
    ): Array<{ roomId: string; channelId: string }> => {
      const state = store.getState();
      if (roomId && channelId) {
        const entry = newsFeedApi.endpoints.getPosts.select({
          roomId,
          channelId,
        })(state);
        if (entry?.status === "fulfilled" && Array.isArray(entry.data)) {
          return [{ roomId, channelId }];
        }
        return [];
      }

      // Fallback cho các emitter cũ không gửi kèm roomId/channelId
      const queries = (state as any).api?.queries || {};
      const targets: Array<{ roomId: string; channelId: string }> = [];
      for (const q of Object.values(queries) as any[]) {
        if (
          q?.endpointName === "getPosts" &&
          q?.status === "fulfilled" &&
          Array.isArray(q?.data) &&
          q?.originalArgs?.roomId &&
          q?.originalArgs?.channelId
        ) {
          if (roomId && q.originalArgs.roomId !== roomId) continue;
          targets.push({
            roomId: q.originalArgs.roomId,
            channelId: q.originalArgs.channelId,
          });
        }
      }
      return targets;
    };

    const isCommentsCached = (postId: string): boolean => {
      if (!postId) return false;
      const entry = newsFeedApi.endpoints.getComments.select(postId)(
        store.getState(),
      );
      return entry?.status === "fulfilled" && Array.isArray(entry.data);
    };

    const isPostReactionsCached = (postId: string): boolean => {
      if (!postId) return false;
      const entry = newsFeedApi.endpoints.getPostReactions.select(postId)(
        store.getState(),
      );
      return entry?.status === "fulfilled" && Array.isArray(entry.data);
    };

    const canSeeAssignmentPost = (
      post: Partial<PostDto>,
      currentUserId?: string,
    ): boolean => {
      if (!post.isAssignment) return true;
      const isAuthor = Boolean(currentUserId && post.authorId === currentUserId);
      const isAssigned =
        post.recipientType === "specific_members" ||
        post.recipientType === "current_members"
          ? Boolean(
              currentUserId && post.recipientMemberIds?.includes(currentUserId),
            )
          : true;
      return isAuthor || isAssigned;
    };

    const handlePostCreated = (newPost: PostDto) => {
      if (!newPost?._id || !newPost.roomId || !newPost.channelId) return;
      const currentUserId = getCurrentUserId();
      if (!canSeeAssignmentPost(newPost, currentUserId)) return;

      const targets = getCachedPostsTargets(newPost.roomId, newPost.channelId);
      targets.forEach((args) => {
        dispatch(
          newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
            const exists = draft.some((p) => p._id === newPost._id);
            if (!exists) {
              draft.unshift(newPost);
            }
          }),
        );
      });
    };

    const handlePostUpdated = (updatedPost: PostUpdatedPayload) => {
      if (!updatedPost?._id) return;
      const currentUserId = getCurrentUserId();
      const targets = getCachedPostsTargets(
        updatedPost.roomId,
        updatedPost.channelId,
      );

      targets.forEach((args) => {
        dispatch(
          newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
            const index = draft.findIndex((p) => p._id === updatedPost._id);
            if (index === -1) return;

            if (!canSeeAssignmentPost(updatedPost, currentUserId)) {
              draft.splice(index, 1);
              return;
            }

            // Bảo toàn các field mang tính cá nhân của người xem hiện tại nếu payload không gửi
            const existing = draft[index];
            draft[index] = {
              ...existing,
              ...updatedPost,
              userReaction:
                updatedPost.userReaction !== undefined &&
                updatedPost.authorId === currentUserId
                  ? updatedPost.userReaction
                  : existing.userReaction,
              reactionStats:
                updatedPost.reactionStats !== undefined
                  ? updatedPost.reactionStats
                  : existing.reactionStats,
              commentsCount:
                updatedPost.commentsCount !== undefined
                  ? updatedPost.commentsCount
                  : existing.commentsCount,
            };
          }),
        );
      });
    };

    const handlePostDeleted = (data: PostDeletedPayload) => {
      if (!data?.postId) return;
      const targets = getCachedPostsTargets(data.roomId, data.channelId);
      targets.forEach((args) => {
        dispatch(
          newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
            const index = draft.findIndex((p) => p._id === data.postId);
            if (index !== -1) {
              draft.splice(index, 1);
            }
          }),
        );
      });
    };

    const handlePostReactionUpdated = (data: PostReactionUpdatedPayload) => {
      if (!data?.postId || !Array.isArray(data.reactionStats)) return;
      const currentUserId = getCurrentUserId();
      const targets = getCachedPostsTargets(data.roomId, data.channelId);

      targets.forEach((args) => {
        dispatch(
          newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
            const post = draft.find((p) => p._id === data.postId);
            if (!post) return;
            post.reactionStats = data.reactionStats;
            if (currentUserId && data.userId === currentUserId) {
              post.userReaction = data.userReaction ?? null;
            }
          }),
        );
      });

      // Nếu modal danh sách người đã thả cảm xúc đã từng được mở (có cache), vá trực tiếp không refetch
      if (data.userId && isPostReactionsCached(data.postId)) {
        dispatch(
          newsFeedApi.util.updateQueryData(
            "getPostReactions",
            data.postId,
            (draft) => {
              const existingIdx = draft.findIndex(
                (r) => r.userId === data.userId,
              );
              if (!data.userReaction) {
                if (existingIdx !== -1) {
                  draft.splice(existingIdx, 1);
                }
                return;
              }

              const nextEntry = {
                userId: data.userId!,
                reaction: data.userReaction,
                reactedAt: data.reactedAt || new Date().toISOString(),
                user: data.actor ||
                  draft[existingIdx]?.user || {
                    userId: data.userId!,
                    displayName: "Người dùng ẩn danh",
                    avatarUrl: "",
                    role: "member" as const,
                  },
              };

              if (existingIdx !== -1) {
                draft[existingIdx] = nextEntry;
              } else {
                draft.push(nextEntry);
              }
            },
          ),
        );
      }
    };

    const handleCommentCreated = (newComment: CommentCreatedPayload) => {
      if (!newComment?._id || !newComment.postId) return;

      // Chống cộng trùng commentsCount nếu event bị phát lặp
      const isFirstTimeSeen = trackSeenId(
        seenCreatedCommentsRef.current,
        newComment._id,
      );

      if (isFirstTimeSeen) {
        const targets = getCachedPostsTargets(
          newComment.roomId,
          newComment.channelId,
        );
        targets.forEach((args) => {
          dispatch(
            newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
              const post = draft.find((p) => p._id === newComment.postId);
              if (post) {
                post.commentsCount = (post.commentsCount || 0) + 1;
              }
            }),
          );
        });
      }

      if (isCommentsCached(newComment.postId)) {
        dispatch(
          newsFeedApi.util.updateQueryData(
            "getComments",
            newComment.postId,
            (draft) => {
              const exists = draft.some((c) => c._id === newComment._id);
              if (!exists) {
                draft.push(newComment);
              }
            },
          ),
        );
      }
    };

    const handleCommentUpdated = (updatedComment: CommentUpdatedPayload) => {
      if (!updatedComment?._id || !updatedComment.postId) return;
      if (!isCommentsCached(updatedComment.postId)) return;

      dispatch(
        newsFeedApi.util.updateQueryData(
          "getComments",
          updatedComment.postId,
          (draft) => {
            const index = draft.findIndex((c) => c._id === updatedComment._id);
            if (index !== -1) {
              draft[index] = { ...draft[index], ...updatedComment };
            }
          },
        ),
      );
    };

    const handleCommentDeleted = (data: CommentDeletedPayload) => {
      if (!data?.commentId || !data?.postId) return;

      const isFirstTimeSeen = trackSeenId(
        seenDeletedCommentsRef.current,
        data.commentId,
      );

      const idsToRemove = new Set<string>(
        data.deletedCommentIds && data.deletedCommentIds.length > 0
          ? data.deletedCommentIds
          : [data.commentId],
      );
      const decrementBy = data.deletedCount ?? idsToRemove.size ?? 1;

      if (isFirstTimeSeen) {
        const targets = getCachedPostsTargets(data.roomId, data.channelId);
        targets.forEach((args) => {
          dispatch(
            newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
              const post = draft.find((p) => p._id === data.postId);
              if (post) {
                post.commentsCount = Math.max(
                  0,
                  (post.commentsCount || 0) - decrementBy,
                );
              }
            }),
          );
        });
      }

      if (isCommentsCached(data.postId)) {
        dispatch(
          newsFeedApi.util.updateQueryData(
            "getComments",
            data.postId,
            (draft) =>
              draft.filter(
                (c) =>
                  !idsToRemove.has(c._id) &&
                  (!c.parentId || !idsToRemove.has(c.parentId)),
              ),
          ),
        );
      }
    };

    const handleCommentReactionUpdated = (
      data: CommentReactionUpdatedPayload,
    ) => {
      if (!data?.commentId || !data?.postId || !Array.isArray(data.reactions)) {
        return;
      }
      if (!isCommentsCached(data.postId)) return;

      dispatch(
        newsFeedApi.util.updateQueryData(
          "getComments",
          data.postId,
          (draft) => {
            const comment = draft.find((c) => c._id === data.commentId);
            if (comment) {
              comment.reactions = data.reactions;
            }
          },
        ),
      );
    };

    const handleRsvpUpdated = (data: {
      eventId: string;
      userId: string;
      status: string;
    }) => {
      if (!data?.eventId) return;
      const currentUserId = getCurrentUserId();
      if (!currentUserId || data.userId !== currentUserId) return;

      const targets = getCachedPostsTargets();
      targets.forEach((args) => {
        dispatch(
          newsFeedApi.util.updateQueryData("getPosts", args, (draft) => {
            draft.forEach((p) => {
              const evId = p.calendarEvent?._id || p.eventId || p.meetingId;
              if (p.isMeeting && evId === data.eventId && p.calendarEvent) {
                p.calendarEvent.isJoined = data.status === "ACCEPTED";
              }
            });
          }),
        );
      });
    };

    socket.on("post_created", handlePostCreated);
    socket.on("post_updated", handlePostUpdated);
    socket.on("post_deleted", handlePostDeleted);
    socket.on("post_reaction_updated", handlePostReactionUpdated);
    socket.on("comment_created", handleCommentCreated);
    socket.on("comment_updated", handleCommentUpdated);
    socket.on("comment_deleted", handleCommentDeleted);
    socket.on("comment_reaction_updated", handleCommentReactionUpdated);
    socket.on("rsvp_updated", handleRsvpUpdated);

    return () => {
      socket.off("post_created", handlePostCreated);
      socket.off("post_updated", handlePostUpdated);
      socket.off("post_deleted", handlePostDeleted);
      socket.off("post_reaction_updated", handlePostReactionUpdated);
      socket.off("comment_created", handleCommentCreated);
      socket.off("comment_updated", handleCommentUpdated);
      socket.off("comment_deleted", handleCommentDeleted);
      socket.off("comment_reaction_updated", handleCommentReactionUpdated);
      socket.off("rsvp_updated", handleRsvpUpdated);
    };
  }, [socket, dispatch, store]);
}

