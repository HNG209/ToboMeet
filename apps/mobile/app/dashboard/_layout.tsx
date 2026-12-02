import React from "react";
import { Tabs } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { View } from "react-native";
import { useGetMeQuery } from "../../lib/redux/features/users/usersApi";
import { useNotificationCacheManager } from "../../hooks/useNotificationCacheManager";
import { useTranslation } from "react-i18next";
import {
  DashboardDrawerProvider,
  useDashboardDrawer,
} from "../../components/dashboard/DashboardDrawerContext";
import UserDrawerModal from "../../components/dashboard/UserDrawerModal";

function DrawerModals() {
  const { isUserDrawerOpen, closeUserDrawer } = useDashboardDrawer();

  return (
    <UserDrawerModal
      isOpen={isUserDrawerOpen}
      onClose={closeUserDrawer}
    />
  );
}

function DashboardTabs() {
  const { t } = useTranslation();
  const { data: myProfile } = useGetMeQuery();
  const { updateUnreadNotificationBadge } = useNotificationCacheManager();

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: "#0052FF",
          tabBarInactiveTintColor: "#94A3B8",
          tabBarStyle: {
            height: 64,
            paddingBottom: 8,
            paddingTop: 8,
            borderTopWidth: 1,
            borderTopColor: "#f1f5f9",
            backgroundColor: "#ffffff",
            elevation: 8,
            shadowColor: "#000",
            shadowOffset: { width: 0, height: -2 },
            shadowOpacity: 0.05,
            shadowRadius: 8,
          },
          tabBarLabelStyle: {
            fontSize: 10,
            fontWeight: "bold",
          },
          tabBarHideOnKeyboard: true,
        }}
      >
        {/* Tab 1: Nhóm */}
        <Tabs.Screen
          name="index"
          options={{
            title: t("dashboard.tab_rooms", "Nhóm"),
            tabBarIcon: ({ color, size }) => (
              <Feather name="video" size={size} color={color} />
            ),
          }}
        />

        {/* Tab 2: Trò chuyện */}
        <Tabs.Screen
          name="chat"
          options={{
            title: t("dashboard.tab_chat", "Trò chuyện"),
            tabBarIcon: ({ color, size }) => (
              <Feather name="message-square" size={size} color={color} />
            ),
          }}
        />

        {/* Tab 3: Lịch */}
        <Tabs.Screen
          name="calendar"
          options={{
            title: t("dashboard.tab_calendar", "Lịch"),
            tabBarIcon: ({ color, size }) => (
              <Feather name="calendar" size={size} color={color} />
            ),
          }}
        />

        {/* Tab 4: Thông báo */}
        <Tabs.Screen
          name="notifications"
          listeners={{
            tabPress: () => {
              if (myProfile?.hasUnreadNotifications) {
                updateUnreadNotificationBadge(false);
              }
            },
          }}
          options={{
            title: t("dashboard.tab_notification", "Thông báo"),
            tabBarIcon: ({ color, size }) => (
              <View>
                <Feather name="bell" size={size} color={color} />
                {myProfile?.hasUnreadNotifications && (
                  <View className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-red-500 rounded-full border-[1.5px] border-white" />
                )}
              </View>
            ),
          }}
        />

        {/* Ẩn hoàn toàn tab Cài đặt khỏi bottom tabs */}
        <Tabs.Screen
          name="settings"
          options={{
            href: null,
          }}
        />
      </Tabs>

      {/* Drawers: User info drawer */}
      <DrawerModals />
    </View>
  );
}

export default function DashboardLayout() {
  return (
    <DashboardDrawerProvider>
      <DashboardTabs />
    </DashboardDrawerProvider>
  );
}
