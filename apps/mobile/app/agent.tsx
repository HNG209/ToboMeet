import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Alert,
} from "react-native";
import Animated, {
  KeyboardState,
  runOnJS,
  useAnimatedKeyboard,
  useAnimatedReaction,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Bot } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useDispatch } from "react-redux";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { axiosInstance } from "../lib/axios";
import { calendarApi } from "../lib/redux/api/calendarApi";

interface ToolInvocation {
  toolName: string;
  args?: any;
  result?: any;
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  toolInvocations?: ToolInvocation[];
}

const STORAGE_KEY = "@tobo_agent_chat_history";

export default function AgentScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const dispatch = useDispatch();
  const insets = useSafeAreaInsets();

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [isHistoryLoaded, setIsHistoryLoaded] = useState(false);

  const flatListRef = useRef<FlatList<Message>>(null);

  // 1. Tải lịch sử trò chuyện từ AsyncStorage
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(STORAGE_KEY);
        if (saved && isMounted) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMessages(parsed);
          }
        }
      } catch (err) {
        console.warn("[AgentScreen] Error loading history:", err);
      } finally {
        if (isMounted) setIsHistoryLoaded(true);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, []);

  // 2. Lưu lịch sử khi có tin nhắn mới (giữ lại tối đa 30 tin nhắn)
  useEffect(() => {
    if (!isHistoryLoaded) return;
    try {
      if (messages.length > 0) {
        AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
      } else {
        AsyncStorage.removeItem(STORAGE_KEY);
      }
    } catch (err) {
      console.warn("[AgentScreen] Error saving history:", err);
    }
  }, [messages, isHistoryLoaded]);

  // Tự động cuộn xuống cuối khi có tin nhắn mới hoặc bàn phím mở
  const scrollToBottom = useCallback((animated = true) => {
    setTimeout(() => {
      flatListRef.current?.scrollToEnd({ animated });
    }, 80);
  }, []);

  useEffect(() => {
    scrollToBottom(true);
  }, [messages.length, loading, scrollToBottom]);

  // Theo dõi bàn phím qua Reanimated WindowInsetsAnimationCompat (tương thích Android 15/16 edge-to-edge).
  // Bật cả isStatusBarTranslucentAndroid & isNavigationBarTranslucentAndroid để giữ nguyên edge-to-edge
  // (không chèn margin vào action_bar_root), rồi trừ insets.bottom của root SafeAreaView để ô nhập nằm sát mép bàn phím.
  const keyboard = useAnimatedKeyboard({
    isStatusBarTranslucentAndroid: true,
    isNavigationBarTranslucentAndroid: true,
  });

  const bottomInset = insets.bottom;
  const animatedContainerStyle = useAnimatedStyle(() => {
    const h = keyboard.height.value;
    return {
      paddingBottom: h > 0 ? Math.max(0, h - bottomInset) : 0,
    };
  }, [bottomInset]);

  useAnimatedReaction(
    () => keyboard.state.value,
    (state, prevState) => {
      if (state === KeyboardState.OPEN && prevState !== KeyboardState.OPEN) {
        runOnJS(scrollToBottom)(true);
      }
    },
    [scrollToBottom],
  );

  // Xóa lịch sử trò chuyện với hộp thoại xác nhận
  const handleClearHistory = () => {
    if (messages.length === 0) return;
    Alert.alert(
      t("ai_agent.clear_history_title", "Xóa lịch sử trò chuyện"),
      t(
        "ai_agent.clear_history_confirm",
        "Bạn có chắc chắn muốn xóa toàn bộ lịch sử trò chuyện với Tobo Agent?",
      ),
      [
        {
          text: t("ai_agent.clear_history_cancel", "Hủy"),
          style: "cancel",
        },
        {
          text: t("ai_agent.clear_history_ok", "Xóa"),
          style: "destructive",
          onPress: () => {
            setMessages([]);
            AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
          },
        },
      ],
    );
  };

  // Gửi tin nhắn tới AI agent backend
  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend || input).trim();
    if (!text || loading) return;

    const locale = i18n.language === "vi" ? "vi-VN" : "en-US";
    const userMsg: Message = {
      id: `user-${Date.now()}`,
      role: "user",
      content: text,
      timestamp: new Date().toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setInput("");
    setLoading(true);
    scrollToBottom(true);

    try {
      const historyPayload = messages.slice(-20).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = (await axiosInstance.post(
        "/ai-agent/chat",
        {
          message: text,
          history: historyPayload,
        },
        { timeout: 30000 },
      )) as {
        reply: string;
        toolInvocations?: ToolInvocation[];
        error?: string;
      };

      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: res?.reply || t("ai_agent.welcome_title"),
        timestamp: new Date().toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
        }),
        toolInvocations: res?.toolInvocations,
      };

      setMessages((prev) => [...prev, assistantMsg]);

      if (
        res?.toolInvocations?.some(
          (inv) => inv.toolName === "createCalendarEvent" && inv.result?.success,
        )
      ) {
        dispatch(calendarApi.util.invalidateTags(["CalendarEvent"]));
      }
    } catch (err: any) {
      const errMsg: Message = {
        id: `err-${Date.now()}`,
        role: "assistant",
        content:
          err?.message ||
          t(
            "ai_agent.error_connection",
            "Rất tiếc, đã có lỗi kết nối tới Tobo Agent. Vui lòng thử lại sau.",
          ),
        timestamp: new Date().toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setLoading(false);
      scrollToBottom(true);
    }
  };

  // Danh sách gợi ý câu hỏi nhanh khi bắt đầu
  const quickPrompts = [
    {
      label: t("ai_agent.prompt_today_label", "Lịch hôm nay của tôi thế nào?"),
      text: t("ai_agent.prompt_today_text", "Hôm nay tôi có lịch họp gì không?"),
      icon: "calendar",
    },
    {
      label: t("ai_agent.prompt_free_label", "Ngày mai tôi có rảnh lúc 10h không?"),
      text: t("ai_agent.prompt_free_text", "Ngày mai lúc 10:00 tôi có rảnh không?"),
      icon: "clock",
    },
    {
      label: t("ai_agent.prompt_create_label", "Tạo lịch họp 9h sáng mai"),
      text: t(
        "ai_agent.prompt_create_text",
        "Tạo cho tôi một cuộc họp 'Họp công việc' vào lúc 9h sáng mai trong 1 tiếng",
      ),
      icon: "plus-circle",
    },
  ];

  const renderFormattedText = (content: string, isUser: boolean) => {
    const lines = content.split("\n");
    return (
      <View className="space-y-1">
        {lines.map((line, lineIdx) => {
          const trimmed = line.trim();
          if (!trimmed) {
            return <View key={lineIdx} className="h-1.5" />;
          }

          const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ");
          const lineText = isBullet ? trimmed.substring(2) : line;

          const parts = lineText.split(/(\*\*[^*]+\*\*)/g);
          const renderedParts = parts.map((part, pIdx) => {
            if (part.startsWith("**") && part.endsWith("**")) {
              return (
                <Text
                  key={pIdx}
                  className={`font-bold ${isUser ? "text-white" : "text-slate-900"}`}
                >
                  {part.slice(2, -2)}
                </Text>
              );
            }
            return (
              <Text
                key={pIdx}
                className={isUser ? "text-white" : "text-slate-800"}
              >
                {part}
              </Text>
            );
          });

          if (isBullet) {
            return (
              <View key={lineIdx} className="flex-row items-start pl-1 my-0.5">
                <View
                  className={`w-1.5 h-1.5 rounded-full mt-2 mr-2 ${
                    isUser ? "bg-white" : "bg-indigo-600"
                  }`}
                />
                <Text className="flex-1 leading-5 text-[14px]">
                  {renderedParts}
                </Text>
              </View>
            );
          }

          return (
            <Text
              key={lineIdx}
              className={`leading-5 text-[14px] ${isUser ? "text-white" : "text-slate-800"}`}
            >
              {renderedParts}
            </Text>
          );
        })}
      </View>
    );
  };

  const renderToolInvocations = (invocations?: ToolInvocation[]) => {
    if (!invocations || invocations.length === 0) return null;

    return (
      <View className="mb-2 pb-2 border-b border-slate-100 space-y-1.5">
        {invocations.map((inv, idx) => {
          if (inv.toolName === "checkCalendarAvailability") {
            const isFree = inv.result?.isFree;
            const count = inv.result?.eventCount || 0;
            return (
              <View
                key={idx}
                className="flex-row items-center bg-indigo-50 px-2.5 py-1.5 rounded-lg border border-indigo-100"
              >
                <Feather name="calendar" size={13} color="#4F46E5" />
                <Text className="text-[12px] font-semibold text-indigo-700 ml-1.5 flex-1">
                  {isFree
                    ? t("ai_agent.calendar_free", "Lịch đang trống")
                    : t("ai_agent.calendar_busy", {
                        count,
                        defaultValue: `Có ${count} sự kiện`,
                      })}
                </Text>
              </View>
            );
          }

          if (inv.toolName === "createCalendarEvent") {
            const isSuccess = inv.result?.success;
            return (
              <View
                key={idx}
                className={`flex-row items-center px-2.5 py-1.5 rounded-lg border ${
                  isSuccess
                    ? "bg-emerald-50 border-emerald-200"
                    : "bg-rose-50 border-rose-200"
                }`}
              >
                <Feather
                  name={isSuccess ? "check-circle" : "alert-circle"}
                  size={13}
                  color={isSuccess ? "#059669" : "#E11D48"}
                />
                <Text
                  className={`text-[12px] font-semibold ml-1.5 flex-1 ${
                    isSuccess ? "text-emerald-700" : "text-rose-700"
                  }`}
                >
                  {isSuccess
                    ? t("ai_agent.tool_created", {
                        title: inv.result?.title || "",
                        defaultValue: `Đã tạo: "${inv.result?.title || ""}"`,
                      })
                    : t("ai_agent.tool_create_failed", "Tạo lịch không thành công")}
                </Text>
              </View>
            );
          }

          if (
            inv.toolName === "semanticSearchCalendar" ||
            inv.toolName === "searchCalendar"
          ) {
            const count = inv.result?.matchCount ?? inv.result?.total ?? 0;
            return (
              <View
                key={idx}
                className="flex-row items-center bg-purple-50 px-2.5 py-1.5 rounded-lg border border-purple-100"
              >
                <Feather name="search" size={13} color="#7C3AED" />
                <Text className="text-[12px] font-semibold text-purple-700 ml-1.5 flex-1">
                  {count > 0
                    ? `Tìm thấy ${count} cuộc họp tương đồng`
                    : "Không tìm thấy cuộc họp phù hợp"}
                </Text>
              </View>
            );
          }

          if (inv.toolName === "searchMeetingSessions") {
            const count = inv.result?.matchCount ?? 0;
            const sessionsFound: any[] = inv.result?.sessions || [];
            return (
              <View key={idx} className="gap-1.5">
                <View className="flex-row items-center bg-sky-50 px-2.5 py-1.5 rounded-lg border border-sky-200">
                  <Feather name="video" size={13} color="#0284C7" />
                  <Text className="text-[12px] font-semibold text-sky-700 ml-1.5 flex-1">
                    {count > 0
                      ? t("ai_agent.tool_found_sessions", {
                          count,
                          defaultValue: `Tìm thấy ${count} phiên họp`,
                        })
                      : t("ai_agent.tool_no_sessions", {
                          defaultValue: "Không tìm thấy phiên họp phù hợp",
                        })}
                  </Text>
                </View>

                {sessionsFound.length > 0 && (
                  <View className="gap-1.5">
                    {sessionsFound.slice(0, 3).map((s: any, sIdx: number) => {
                      const canJumpRoom = Boolean(s.roomId && s.channelId);
                      const canJumpPersonal = Boolean(!canJumpRoom && s.sessionId);
                      const canJump = canJumpRoom || canJumpPersonal;
                      return (
                        <TouchableOpacity
                          key={s.sessionId || `sess-${sIdx}`}
                          disabled={!canJump}
                          activeOpacity={0.75}
                          onPress={() => {
                            if (canJumpRoom) {
                              router.push({
                                pathname: "/room/[id]",
                                params: {
                                  id: String(s.roomId),
                                  channelId: String(s.channelId),
                                  tab: "sessions",
                                  sessionId: String(s.sessionId || ""),
                                },
                              });
                            } else if (canJumpPersonal) {
                              router.push({
                                pathname: "/settings/personal-meeting-history",
                                params: {
                                  ...(s.meetingCode
                                    ? { meetingCode: String(s.meetingCode) }
                                    : {}),
                                  sessionId: String(s.sessionId),
                                },
                              });
                            }
                          }}
                          className={`flex-row items-center justify-between px-2.5 py-2 rounded-xl border ${
                            canJump
                              ? "bg-slate-50 border-slate-200 active:bg-sky-50 active:border-sky-200"
                              : "bg-slate-50 border-slate-100"
                          }`}
                        >
                          <View className="flex-1 mr-2">
                            <Text
                              className="text-[12px] font-bold text-slate-800"
                              numberOfLines={1}
                            >
                              {s.title || "Phiên họp"}
                            </Text>
                            <Text
                              className="text-[10.5px] text-slate-500 mt-0.5"
                              numberOfLines={1}
                            >
                              {s.roomName
                                ? `${s.roomName}${s.channelName ? ` • #${s.channelName}` : ""}`
                                : t("ai_agent.personal_meeting", "Cuộc họp cá nhân")}
                              {s.startedAt ? ` • ${s.startedAt}` : ""}
                            </Text>
                          </View>
                          {canJump && (
                            <Feather name="chevron-right" size={14} color="#0284C7" />
                          )}
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
              </View>
            );
          }

          return null;
        })}
      </View>
    );
  };

  const renderMessageItem = ({ item }: { item: Message }) => {
    const isUser = item.role === "user";

    return (
      <View
        className={`mb-3.5 px-4 flex-row ${
          isUser ? "justify-end" : "justify-start"
        }`}
      >
        {!isUser && (
          <View className="w-8 h-8 rounded-full bg-indigo-600 items-center justify-center mr-2 mt-0.5 shadow-xs">
            <Bot size={16} color="#ffffff" />
          </View>
        )}

        <View className={`max-w-[82%] ${isUser ? "items-end" : "items-start"}`}>
          <View
            className={`rounded-2xl px-4 py-3 shadow-xs ${
              isUser
                ? "bg-[#0052FF] rounded-tr-xs"
                : "bg-white border border-slate-200/80 rounded-tl-xs"
            }`}
          >
            {!isUser && renderToolInvocations(item.toolInvocations)}
            {renderFormattedText(item.content, isUser)}
          </View>

          <Text className="text-[10px] text-slate-400 mt-1 px-1">
            {item.timestamp}
          </Text>
        </View>
      </View>
    );
  };

  const renderEmptyState = () => (
    <View className="px-5 py-6 items-center">
      <View className="w-16 h-16 rounded-3xl bg-indigo-600 items-center justify-center shadow-lg shadow-indigo-200 mb-3.5">
        <Bot size={32} color="#ffffff" />
      </View>

      <Text className="text-lg font-bold text-slate-800 text-center mb-1.5">
        {t("ai_agent.welcome_title", "Xin chào! Tôi có thể giúp gì cho bạn?")}
      </Text>

      <Text className="text-[13px] text-slate-500 text-center leading-5 max-w-[320px] mb-6">
        {t(
          "ai_agent.welcome_desc",
          "Tôi là trợ lý AI của ToboMeet. Bạn có thể hỏi xem lịch của mình có đang trống không hoặc nhờ tôi tạo lịch họp mới.",
        )}
      </Text>

      {/* Danh sách gợi ý */}
      <View className="w-full">
        <Text className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2.5 px-1">
          {t("ai_agent.quick_prompts", "Gợi ý nhanh")}
        </Text>

        <View className="space-y-2">
          {quickPrompts.map((q, idx) => (
            <TouchableOpacity
              key={idx}
              activeOpacity={0.7}
              onPress={() => handleSendMessage(q.text)}
              className="bg-white p-3.5 rounded-2xl border border-slate-200/90 flex-row items-center justify-between shadow-xs"
            >
              <View className="flex-row items-center flex-1 mr-2">
                <View className="w-8 h-8 rounded-xl bg-indigo-50 items-center justify-center mr-3">
                  <Feather name={q.icon as any} size={16} color="#4F46E5" />
                </View>
                <Text className="text-[13px] font-medium text-slate-700 flex-1">
                  {q.label}
                </Text>
              </View>
              <Feather name="arrow-up-right" size={16} color="#94A3B8" />
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </View>
  );

  const canSend = input.trim().length > 0 && !loading;

  return (
    <Animated.View
      style={[{ flex: 1, backgroundColor: "#F8FAFC" }, animatedContainerStyle]}
    >
      {/* ── Header riêng của Tobo Agent có nút Trở về ── */}
      <View className="flex-row items-center justify-between px-3.5 py-3 border-b border-slate-100 bg-white">
        <View className="flex-row items-center flex-1">
          <TouchableOpacity
            onPress={() => router.back()}
            className="p-1.5 rounded-full mr-2"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Feather name="arrow-left" size={22} color="#1E293B" />
          </TouchableOpacity>

          <View className="w-9 h-9 rounded-full bg-blue-50 border border-blue-100 items-center justify-center mr-2.5">
            <Bot size={18} color="#0052FF" />
          </View>

          <Text className="text-base font-bold text-slate-900">Tobo Agent</Text>
        </View>

        {messages.length > 0 ? (
          <TouchableOpacity
            onPress={handleClearHistory}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            className="w-9 h-9 rounded-full bg-slate-100 items-center justify-center"
          >
            <Feather name="rotate-ccw" size={16} color="#64748B" />
          </TouchableOpacity>
        ) : (
          <View style={{ width: 36 }} />
        )}
      </View>

      {/* ── Danh sách tin nhắn ── */}
      <FlatList
        ref={flatListRef}
        style={{ flex: 1 }}
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={renderMessageItem}
        contentContainerStyle={{
          paddingVertical: 16,
          flexGrow: 1,
        }}
        ListEmptyComponent={renderEmptyState}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="none"
        onLayout={() => {
          if (messages.length > 0) {
            flatListRef.current?.scrollToEnd({ animated: false });
          }
        }}
        onContentSizeChange={() => {
          if (messages.length > 0) {
            flatListRef.current?.scrollToEnd({ animated: false });
          }
        }}
        ListFooterComponent={
          loading ? (
            <View className="mb-3 px-4 flex-row justify-start items-center">
              <View className="w-8 h-8 rounded-full bg-indigo-600 items-center justify-center mr-2 shadow-xs">
                <Bot size={18} color="#ffffff" />
              </View>
              <View className="bg-white border border-slate-200/80 rounded-2xl rounded-tl-xs px-3.5 py-2.5 shadow-xs flex-row items-center">
                <ActivityIndicator size="small" color="#4F46E5" />
                <Text className="text-[12px] text-slate-600 ml-2 font-medium">
                  {t("ai_agent.thinking", "Tobo Agent đang xử lý...")}
                </Text>
              </View>
            </View>
          ) : null
        }
      />

      {/* ── Ô nhập tin nhắn (đồng bộ kích thước & style pill của MobileChatModal, không có icon đính kèm) ── */}
      <View className="px-3 py-2.5 border-t border-slate-100 bg-white">
        <View className="flex-row items-center">
          <View className="flex-1 rounded-full flex-row items-center px-3.5 bg-slate-100 border border-slate-200/80">
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder={t(
                "ai_agent.input_placeholder",
                "Hỏi về lịch hoặc yêu cầu tạo lịch mới...",
              )}
              placeholderTextColor="#94A3B8"
              multiline
              maxLength={1000}
              editable={!loading}
              onFocus={() => scrollToBottom(true)}
              style={{ maxHeight: 100 }}
              className="flex-1 py-2.5 text-slate-800 text-[15px]"
            />
            <TouchableOpacity
              onPress={() => handleSendMessage()}
              disabled={!canSend}
              activeOpacity={0.7}
              className="pl-2 py-1"
            >
              {loading ? (
                <ActivityIndicator size="small" color="#0052FF" />
              ) : (
                <Feather
                  name="send"
                  size={18}
                  color={canSend ? "#0052FF" : "#94A3B8"}
                />
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Animated.View>
  );
}

