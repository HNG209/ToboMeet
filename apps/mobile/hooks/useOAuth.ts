import { useState } from "react";
import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { supabase } from "../lib/supabase";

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

export const useOAuth = () => {
  const router = useRouter();
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isFbLoading, setIsFbLoading] = useState(false);
  const [oauthError, setOauthError] = useState("");

  const handleOAuthLogin = async (provider: "google" | "facebook") => {
    if (provider === "google") setIsGoogleLoading(true);
    else setIsFbLoading(true);

    setOauthError("");

    try {
      const redirectUrl = Linking.createURL("auth/callback");
      console.log("REDIRECT URL:", redirectUrl);

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: provider,
        options: {
          redirectTo: redirectUrl,
          skipBrowserRedirect: true,
        },
      });

      if (error) throw error;

      const result = await WebBrowser.openAuthSessionAsync(
        data.url,
        redirectUrl,
      );

      if (result.type === "success") {
        const params = parseAuthParams(result.url);

        if (params.access_token && params.refresh_token) {
          const { error: sessionError } = await supabase.auth.setSession({
            access_token: params.access_token,
            refresh_token: params.refresh_token,
          });

          if (sessionError) throw sessionError;
          router.replace("/dashboard");
        } else if (params.code) {
          const { error: codeError } =
            await supabase.auth.exchangeCodeForSession(params.code);

          if (codeError) throw codeError;
          router.replace("/dashboard");
        } else {
          throw new Error("URL trả về không chứa token hợp lệ");
        }
      } else if (result.type === "cancel" || result.type === "dismiss") {
        // Kiểm tra xem deep link /auth/callback đã tự xử lý xong session chưa
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session) {
          router.replace("/dashboard");
          return;
        }
        throw new Error("Đăng nhập bị hủy hoặc thất bại");
      } else {
        throw new Error("Đăng nhập bị hủy hoặc thất bại");
      }
    } catch (error: unknown) {
      setOauthError(
        error instanceof Error
          ? error.message
          : "Lỗi mặc định khi đăng nhập Oauth",
      );
    } finally {
      if (provider === "google") setIsGoogleLoading(false);
      else setIsFbLoading(false);
    }
  };

  return {
    handleOAuthLogin,
    isGoogleLoading,
    isFbLoading,
    oauthError,
  };
};
