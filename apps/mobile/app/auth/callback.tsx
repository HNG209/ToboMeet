import React, { useEffect, useRef } from "react";
import { View, ActivityIndicator, Text } from "react-native";
import { useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useTranslation } from "react-i18next";
import { supabase } from "../../lib/supabase";

WebBrowser.maybeCompleteAuthSession();

function parseAuthParams(url: string): Record<string, string> {
  const result: Record<string, string> = {};
  const hashIndex = url.indexOf("#");
  const queryIndex = url.indexOf("?");

  const extract = (part: string) => {
    part.split("&").forEach((pair) => {
      const eqIndex = pair.indexOf("=");
      if (eqIndex > 0) {
        const key = decodeURIComponent(pair.slice(0, eqIndex));
        const value = decodeURIComponent(pair.slice(eqIndex + 1));
        result[key] = value;
      }
    });
  };

  if (queryIndex !== -1) {
    const queryPart =
      hashIndex !== -1 && hashIndex > queryIndex
        ? url.slice(queryIndex + 1, hashIndex)
        : url.slice(queryIndex + 1);
    extract(queryPart);
  }
  if (hashIndex !== -1) {
    extract(url.slice(hashIndex + 1));
  }
  return result;
}

export default function AuthCallbackScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const incomingUrl = Linking.useURL();
  const handledRef = useRef(false);

  useEffect(() => {
    let isMounted = true;

    const completeAuthFromUrl = async (url: string | null) => {
      if (!url || handledRef.current) return;

      const params = parseAuthParams(url);

      if (params.access_token && params.refresh_token) {
        handledRef.current = true;
        try {
          const { error } = await supabase.auth.setSession({
            access_token: params.access_token,
            refresh_token: params.refresh_token,
          });
          if (!error && isMounted) {
            router.replace("/dashboard");
            return;
          }
        } catch (err) {
          console.error("[AuthCallback] setSession error:", err);
        }
        handledRef.current = false;
      } else if (params.code) {
        handledRef.current = true;
        try {
          const { error } = await supabase.auth.exchangeCodeForSession(
            params.code,
          );
          if (!error && isMounted) {
            router.replace("/dashboard");
            return;
          }
        } catch (err) {
          console.error("[AuthCallback] exchangeCodeForSession error:", err);
        }
        handledRef.current = false;
      }
    };

    const run = async () => {
      // Nếu useOAuth đã thiết lập session thành công trước đó -> vào thẳng trang chủ
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session && isMounted) {
        handledRef.current = true;
        router.replace("/dashboard");
        return;
      }

      if (incomingUrl) {
        await completeAuthFromUrl(incomingUrl);
      } else {
        const initialUrl = await Linking.getInitialURL();
        await completeAuthFromUrl(initialUrl);
      }
    };

    run();

    // Phòng trường hợp session không được thiết lập sau khi redirect -> quay về login
    const fallbackTimer = setTimeout(async () => {
      if (!isMounted || handledRef.current) return;
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!isMounted) return;
      if (session) {
        router.replace("/dashboard");
      } else {
        router.replace("/(auth)/login");
      }
    }, 4500);

    return () => {
      isMounted = false;
      clearTimeout(fallbackTimer);
    };
  }, [incomingUrl, router]);

  return (
    <View className="flex-1 bg-white items-center justify-center px-6">
      <ActivityIndicator size="large" color="#0052FF" />
      <Text className="mt-4 text-sm font-medium text-slate-600 text-center">
        {t("login.completing_sign_in", "Đang hoàn tất đăng nhập...")}
      </Text>
    </View>
  );
}

