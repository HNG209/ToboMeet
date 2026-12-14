import "../global.css";
import "../lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import {
  Stack,
  useRouter,
  useSegments,
  useRootNavigationState,
} from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../lib/supabase";
import LanguageSwitcher from "../components/commons/LanguageSwitcher";
import StoreProvider from "../lib/redux/StoreProvider";
import { store } from "../lib/redux/store";
import { baseApi } from "../lib/redux/api/baseApi";
import { socket } from "../lib/socket";
import Toast from "react-native-toast-message";
import { EventProvider } from "../providers/EventProvider";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { GlobalSocketListeners } from "../providers/GlobalSocketListeners";
import { registerGlobals } from "@livekit/react-native";
import { Session } from "@supabase/supabase-js";

const AGENT_CHAT_STORAGE_KEY = "@tobo_agent_chat_history";

const clearUserCaches = () => {
  store.dispatch(baseApi.util.resetApiState());
  AsyncStorage.removeItem(AGENT_CHAT_STORAGE_KEY).catch(() => {});
};

registerGlobals();

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const navigationState = useRootNavigationState();

  const [isAuthReady, setIsAuthReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [isSplashHidden, setIsSplashHidden] = useState(false);
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      prevUserIdRef.current = data.session?.user?.id ?? null;
      setSession(data.session);
      setIsAuthReady(true);
    });

    // Lắng nghe mọi sự kiện: Đăng nhập, Đăng xuất, Đổi mật khẩu...
    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event, nextSession) => {
        console.log("Sự kiện Auth:", event);
        const nextUserId = nextSession?.user?.id ?? null;

        if (event === "SIGNED_OUT") {
          clearUserCaches();
          if (socket.connected) {
            socket.disconnect();
          }
          prevUserIdRef.current = null;
        } else if (
          nextUserId &&
          prevUserIdRef.current &&
          prevUserIdRef.current !== nextUserId
        ) {
          // Chuyển sang tài khoản khác -> dọn sạch toàn bộ cache cũ
          clearUserCaches();
          if (socket.connected) {
            socket.disconnect();
          }
          prevUserIdRef.current = nextUserId;
        } else if (event === "SIGNED_IN" && nextUserId) {
          // Đăng nhập mới sau khi đã đăng xuất -> đảm bảo RTK Query cache sạch hoàn toàn
          if (!prevUserIdRef.current) {
            store.dispatch(baseApi.util.resetApiState());
          }
          prevUserIdRef.current = nextUserId;
        }

        setSession(nextSession);
      },
    );

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!isAuthReady || !navigationState?.key) return;

    const inAuthGroup = segments[0] === "(auth)";
    const isAuthCallback = segments[0] === "auth";
    const isResetPasswordFlow = segments.includes("forgot-password");

    if (session && (inAuthGroup || isAuthCallback) && !isResetPasswordFlow) {
      if (router.canDismiss()) {
        router.dismissAll();
      }
      router.replace("/dashboard");
    } else if (!session && !inAuthGroup && !isAuthCallback) {
      if (router.canDismiss()) {
        router.dismissAll();
      }
      router.replace("/(auth)/login");
    }

    if (!isSplashHidden) {
      setTimeout(() => {
        SplashScreen.hideAsync()
          .then(() => setIsSplashHidden(true))
          .catch((err) =>
            console.log(
              "Splash Screen already hidden or errored:",
              err.message,
            ),
          );
      }, 100);
    }
  }, [session, isAuthReady, segments, navigationState?.key, isSplashHidden]);

  const showGlobalLanguageSwitcher = segments[0] === "(auth)";
  const isMeetingRoute = segments[0] === "meeting";
  const currentUserId = session ? session.user?.id : undefined;

  if (!isAuthReady || !navigationState?.key) return null; // chặn splash screen qua trang login

  return (
    <SafeAreaProvider>
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: isMeetingRoute ? "#09090b" : "#ffffff",
        }}
        edges={["bottom", "top"]}
      >
        <StoreProvider>
          {showGlobalLanguageSwitcher && <LanguageSwitcher />}
          <EventProvider userId={currentUserId}>
            <GlobalSocketListeners />
            <Stack screenOptions={{ headerShown: false }} />
          </EventProvider>
          <Toast />
        </StoreProvider>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
