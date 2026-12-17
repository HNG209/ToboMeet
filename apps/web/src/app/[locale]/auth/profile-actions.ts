"use server";

import { createClient } from "@/lib/supabase/server";

const NESTJS_BASE_URL =
  process.env.NESTJS_BASE_URL || "http://localhost:3001/api";

export interface UserAuthInfoResult {
  success: boolean;
  providers: string[];
  hasPassword: boolean;
  email?: string;
  error?: string;
}

/**
 * Server action to get user authentication identities and providers.
 * Runs in Server environment where HTTP-only cookies are readable via next/headers.
 */
export async function getUserAuthInfo(): Promise<UserAuthInfoResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return {
        success: false,
        providers: [],
        hasPassword: false,
        error: userError?.message || "User not found",
      };
    }

    const detected = new Set<string>();

    // 1. Check user.identities
    if (Array.isArray(user.identities)) {
      user.identities.forEach((id) => {
        if (id.provider) detected.add(id.provider.toLowerCase());
      });
    }

    // 2. Fallback to getUserIdentities() if identities array is empty
    if (detected.size === 0) {
      try {
        const { data: idData } = await supabase.auth.getUserIdentities();
        if (Array.isArray(idData?.identities)) {
          idData.identities.forEach((id) => {
            if (id.provider) detected.add(id.provider.toLowerCase());
          });
        }
      } catch {
        // ignore
      }
    }

    // 3. Check app_metadata
    const appProviders = user.app_metadata?.providers;
    if (Array.isArray(appProviders)) {
      appProviders.forEach((p) => p && detected.add(p.toLowerCase()));
    }
    if (user.app_metadata?.provider) {
      detected.add(user.app_metadata.provider.toLowerCase());
    }
    if (user.app_metadata?.has_password === true) {
      detected.add("email");
    }

    // 4. Fallback if user has email and no oauth provider detected
    if (detected.size === 0 && user.email) {
      detected.add("email");
    }

    const hasPassword = detected.has("email");

    return {
      success: true,
      providers: Array.from(detected),
      hasPassword,
      email: user.email,
    };
  } catch (err: any) {
    return {
      success: false,
      providers: [],
      hasPassword: false,
      error: err?.message || "Internal server error",
    };
  }
}

/**
 * Server Action to update or set user password using Supabase Auth SSR.
 * - If currentPassword is provided, Supabase validates it against the active password.
 * - If currentPassword is not provided (e.g. user signed up via OAuth without a password),
 *   Supabase links the new password directly.
 * - Automatically updates the session cookies via @supabase/ssr without logging out.
 */
export async function updateUserPassword({
  currentPassword,
  newPassword,
}: {
  currentPassword?: string;
  newPassword: string;
}): Promise<{ success: boolean; error?: string; isWrongCurrent?: boolean }> {
  try {
    const supabase = await createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      return {
        success: false,
        error: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      };
    }

    const res = await fetch(`${NESTJS_BASE_URL}/users/me/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        newPassword: newPassword.trim(),
        currentPassword: currentPassword?.trim() || undefined,
      }),
      cache: "no-store",
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const rawMessage = Array.isArray(data?.message)
        ? data.message[0]
        : data?.message || data?.error || "Không thể cập nhật mật khẩu.";
      const msg = String(rawMessage).toLowerCase();
      const isWrongCurrent =
        Boolean(data?.isWrongCurrent) ||
        msg.includes("current") ||
        msg.includes("hiện tại") ||
        msg.includes("incorrect") ||
        msg.includes("invalid") ||
        msg.includes("wrong");

      return {
        success: false,
        error: rawMessage,
        isWrongCurrent,
      };
    }

    // Làm mới session để cookie & JWT nhận ngay app_metadata.has_password = true
    await supabase.auth.refreshSession().catch(() => {});

    return { success: true };
  } catch (err: any) {
    console.error("[updateUserPassword] Unexpected error:", err);
    return {
      success: false,
      error: err?.message || "Internal server error",
    };
  }
}

/**
 * Server Action to reset password when in a recovery session (for logged-in user who verified OTP).
 * Does NOT sign out, allowing the user to seamlessly transition to an active session with the new password.
 */
export async function resetUserPasswordWithRecoverySession(
  newPassword: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      return {
        success: false,
        error: "Phiên khôi phục đã hết hạn. Vui lòng xác thực OTP lại.",
      };
    }

    const res = await fetch(`${NESTJS_BASE_URL}/users/me/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        newPassword: newPassword.trim(),
        isRecovery: true,
      }),
      cache: "no-store",
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const rawMessage = Array.isArray(data?.message)
        ? data.message[0]
        : data?.message || data?.error || "Không thể đặt lại mật khẩu.";
      return { success: false, error: rawMessage };
    }

    await supabase.auth.refreshSession().catch(() => {});

    return { success: true };
  } catch (err: any) {
    console.error(
      "[resetUserPasswordWithRecoverySession] Unexpected error:",
      err,
    );
    return {
      success: false,
      error: err?.message || "Internal server error",
    };
  }
}




