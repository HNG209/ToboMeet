import React from "react";
import { Modal, View, Text, TouchableOpacity, Pressable } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DirectMessageResponse } from "../../types/chat";
import { useTranslation } from "react-i18next";

const COMMON_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "😡"];

interface MobileMessageActionSheetProps {
  visible: boolean;
  message: DirectMessageResponse | null;
  currentUserId?: string;
  onClose: () => void;
  onReact: (messageId: string, emoji: string) => void;
  onReply: (message: DirectMessageResponse) => void;
  onTogglePin: (message: DirectMessageResponse) => void;
  onDelete: (messageId: string) => void;
}

export default function MobileMessageActionSheet({
  visible,
  message,
  currentUserId,
  onClose,
  onReact,
  onReply,
  onTogglePin,
  onDelete,
}: MobileMessageActionSheetProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  if (!message) return null;

  const messageId = message.id || (message as any)._id;
  const isMe = currentUserId ? message.senderId === currentUserId : false;
  const isPinned = Boolean(message.isPinned);

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        onPress={onClose}
        className="flex-1 justify-end bg-black/40"
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{ paddingBottom: Math.max(insets.bottom, 16) + 12 }}
          className="bg-white rounded-t-3xl px-5 pt-4 shadow-2xl"
        >
          {/* Handle bar */}
          <View className="w-10 h-1 bg-slate-200 rounded-full self-center mb-3.5" />

          {/* Reaction Bar */}
          <View className="flex-row items-center justify-around bg-slate-50 p-2.5 rounded-2xl mb-4 border border-slate-100">
            {COMMON_EMOJIS.map((emoji) => (
              <TouchableOpacity
                key={emoji}
                activeOpacity={0.6}
                onPress={() => {
                  if (messageId) {
                    onReact(messageId, emoji);
                  }
                  onClose();
                }}
                className="p-1.5"
              >
                <Text className="text-2xl">{emoji}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Action List */}
          <View className="space-y-1">
            {/* Reply */}
            <TouchableOpacity
              onPress={() => {
                onClose();
                onReply(message);
              }}
              className="flex-row items-center py-3.5 px-3 rounded-xl active:bg-slate-50"
            >
              <Feather name="corner-up-left" size={18} color="#0052FF" className="mr-3.5" />
              <Text className="text-sm font-semibold text-slate-800">
                {t("chat.reply", "Trả lời")}
              </Text>
            </TouchableOpacity>

            {/* Pin / Unpin */}
            <TouchableOpacity
              onPress={() => {
                onClose();
                onTogglePin(message);
              }}
              className="flex-row items-center py-3.5 px-3 rounded-xl active:bg-slate-50"
            >
              <Feather
                name={isPinned ? "bookmark" : "bookmark"}
                size={18}
                color="#D97706"
                className="mr-3.5"
              />
              <Text className="text-sm font-semibold text-slate-800">
                {isPinned
                  ? t("chat.unpin_message", "Bỏ ghim tin nhắn")
                  : t("chat.pin_message", "Ghim tin nhắn")}
              </Text>
            </TouchableOpacity>

            {/* Delete / Recall (Only for sender) */}
            {isMe && (
              <TouchableOpacity
                onPress={() => {
                  onClose();
                  if (messageId) {
                    onDelete(messageId);
                  }
                }}
                className="flex-row items-center py-3.5 px-3 rounded-xl active:bg-red-50"
              >
                <Feather name="trash-2" size={18} color="#EF4444" className="mr-3.5" />
                <Text className="text-sm font-semibold text-red-600">
                  {t("chat.delete_message", "Thu hồi tin nhắn")}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
