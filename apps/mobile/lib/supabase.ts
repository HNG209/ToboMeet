import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = "https://mxmxqllqxtudlrojrrtb.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_iyjKfCUYMkLZU00VzysFJw_T7eQgnXd";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage, // Báo cho Supabase biết đây là môi trường Mobile
    autoRefreshToken: true, // Tự động lấy token mới khi hết hạn
    persistSession: true, // Tự động giữ đăng nhập khi tắt app mở lại
    detectSessionInUrl: false,
  },
});

export const supabaseAuth = {
  /**
   * Đăng nhập bằng Email và Mật khẩu
   */
  async signInWithPassword(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Đăng ký tài khoản mới bằng Email và Mật khẩu
   */
  async signUp(email: string, password: string) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) throw new Error(error.message);

    // Nếu Supabase trả về user nhưng session null (do đang bật Confirm Email)
    if (data.user && !data.session) {
      return { requiresEmailConfirmation: true };
    }

    return { requiresEmailConfirmation: false, data };
  },

  /**
   * Đăng nhập bằng Mạng xã hội (OAuth)
   */
  async signInWithOAuth(provider: "google" | "facebook") {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        // Cần đổi 'tobomeet://' thành scheme thực tế trong app.json của bạn
        redirectTo: "tobomeet://auth/callback",
      },
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * 1. Gửi email chứa mã OTP khôi phục mật khẩu (6 số)
   */
  async sendPasswordResetOtp(email: string) {
    const { error } = await supabase.auth.resetPasswordForEmail(email);
    if (error) throw new Error(error.message);
  },

  /**
   * 2. Xác thực OTP khôi phục mật khẩu.
   * LƯU Ý: Chạy xong hàm này, Supabase sẽ TỰ ĐỘNG lưu Session vào AsyncStorage!
   */
  async verifyPasswordResetOtp(email: string, token: string) {
    const { error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: "recovery",
    });

    if (error) throw new Error(error.message);
    // Không cần return Token nữa! Trạng thái app lúc này đã là "Đang đăng nhập"
  },

  /**
   * 3. Đặt mật khẩu mới (dành cho luồng quên mật khẩu / recovery session).
   * Đi qua BE POST /users/me/password để đóng dấu app_metadata.has_password = true,
   * sau đó đăng xuất để người dùng đăng nhập lại.
   */
  async updatePassword(password: string) {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL;
    if (session?.access_token && apiBaseUrl) {
      const res = await fetch(`${apiBaseUrl}/users/me/password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          newPassword: password.trim(),
          isRecovery: true,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = Array.isArray(data?.message)
          ? data.message[0]
          : data?.message || "Không thể cập nhật mật khẩu.";
        throw new Error(msg);
      }
    } else {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw new Error(error.message);
    }

    await supabase.auth.signOut({ scope: "local" });
  },

  /**
   * 4. Cập nhật hoặc thiết lập mật khẩu khi đang đăng nhập (Profile / Settings).
   * Đi qua BE POST /users/me/password để cập nhật password + app_metadata.has_password = true nguyên tử,
   * sau đó làm mới session trong AsyncStorage mà không đăng xuất.
   */
  async updateUserPassword(newPassword: string, currentPassword?: string) {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      throw new Error("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
    }

    const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL;
    const res = await fetch(`${apiBaseUrl}/users/me/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        newPassword: newPassword.trim(),
        currentPassword: currentPassword?.trim() || undefined,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = Array.isArray(data?.message)
        ? data.message[0]
        : data?.message || "Không thể cập nhật mật khẩu.";
      const err: any = new Error(msg);
      err.isWrongCurrent = Boolean(data?.isWrongCurrent);
      throw err;
    }

    await supabase.auth.refreshSession().catch(() => {});
    return data;
  },

  /**
   * 5. Đặt lại mật khẩu khi đang có recovery session (dành cho người dùng đang đăng nhập đổi mật khẩu qua OTP).
   * Đi qua BE POST /users/me/password để đóng dấu app_metadata.has_password = true và giữ nguyên phiên đăng nhập.
   */
  async resetPasswordStayLoggedIn(newPassword: string) {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      throw new Error("Phiên khôi phục đã hết hạn. Vui lòng thử lại.");
    }

    const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL;
    const res = await fetch(`${apiBaseUrl}/users/me/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        newPassword: newPassword.trim(),
        isRecovery: true,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = Array.isArray(data?.message)
        ? data.message[0]
        : data?.message || "Không thể đặt lại mật khẩu.";
      throw new Error(msg);
    }

    await supabase.auth.refreshSession().catch(() => {});
    return data;
  },
};
