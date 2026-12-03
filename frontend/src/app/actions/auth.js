"use server";

import { cookies } from "next/headers";
import { COOKIE_BASE } from "@/lib/cookieOptions";

const API_BASE_URL = process.env.API_BASE_URL ?? "http://192.168.68.129:8000/api/v1";

// Mirrors the backend's JWT lifetimes (15 min access, 7 day refresh).
const ACCESS_MAX_AGE = 60 * 15;
const REFRESH_MAX_AGE = 60 * 60 * 24 * 7;

const GENERIC_ERROR = "Something went wrong. Please try again.";
const NETWORK_ERROR = "We couldn't reach the server. Please try again in a moment.";

async function callApi(path, body) {
  try {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null, network: true };
  }
}

// Turns an API failure into { error, fieldErrors, values } where `error` is ALWAYS a short, user-friendly
// sentence (shown as a toast). Server/technical failures never leak through: 5xx and unparseable
// responses become a generic message; only the backend's own 4xx validation/auth text is passed on.
function toErrorState({ status, data, network }, values, fallback) {
  if (network) return { error: NETWORK_ERROR, fieldErrors: {}, values };

  const err = data?.error;
  const fieldErrors = {};
  for (const [field, messages] of Object.entries(err?.details ?? {})) {
    if (Array.isArray(messages)) fieldErrors[field] = messages.join(" ");
  }
  const firstFieldError = Object.values(fieldErrors)[0];

  let error;
  if (!err || status >= 500) error = GENERIC_ERROR;
  else if (err.code === "throttled") error = "Too many attempts. Please wait a moment and try again.";
  else if (firstFieldError) error = firstFieldError;
  else if (err.code === "validation_error") error = fallback;
  else error = typeof err.message === "string" && err.message.length <= 160 ? err.message : fallback;

  return { error, fieldErrors, values };
}

async function startSession({ access, refresh }) {
  const store = await cookies();
  store.set("access_token", access, { ...COOKIE_BASE, maxAge: ACCESS_MAX_AGE });
  store.set("refresh_token", refresh, { ...COOKIE_BASE, maxAge: REFRESH_MAX_AGE });
}

const text = (formData, key) => String(formData.get(key) ?? "").trim();

// Register: on success the account exists but the user is NOT signed in; the client shows a toast
// and sends them to the login page.
export async function registerAction(_prev, formData) {
  const values = { full_name: text(formData, "full_name"), phone: text(formData, "phone"), email: text(formData, "email") };
  const password = String(formData.get("password") ?? "");

  // Missing required fields are shown inline next to the inputs (no toast needed)
  const fieldErrors = {};
  if (!values.full_name) fieldErrors.full_name = "Please enter your name.";
  if (!values.phone) fieldErrors.phone = "Please enter your mobile number.";
  if (!password) fieldErrors.password = "Please choose a password.";
  if (Object.keys(fieldErrors).length) return { error: "", fieldErrors, values };

  const result = await callApi("/auth/register/", { ...values, email: values.email || null, password });
  if (!result.ok) return toErrorState(result, values, "Unable to create account. Please try again.");

  return { success: true, message: "Account created successfully!", redirectTo: "/login", error: "", fieldErrors: {}, values: {} };
}

// Login: on success the session cookies are set here; the client shows a toast, then navigates.
export async function loginAction(_prev, formData) {
  const values = { identifier: text(formData, "identifier") };
  const password = String(formData.get("password") ?? "");

  const fieldErrors = {};
  if (!values.identifier) fieldErrors.identifier = "Please enter your phone number or email.";
  if (!password) fieldErrors.password = "Please enter your password.";
  if (Object.keys(fieldErrors).length) return { error: "", fieldErrors, values };

  const result = await callApi("/auth/login/", { ...values, password });
  if (!result.ok) return toErrorState(result, values, "Invalid phone/email or password.");

  await startSession(result.data);
  return {
    success: true,
    message: "Login successful!",
    redirectTo: afterLoginPath(result.data),
    error: "",
    fieldErrors: {},
    values: {},
  };
}

// Where a signed-in user belongs: staff to their dashboard, everyone else to the storefront.
// A generated password still has to be replaced first (the backend flags this on the login response).
function afterLoginPath({ must_change_password, user } = {}) {
  if (must_change_password) return "/account";
  return user?.role === "admin" || user?.role === "cce" ? "/dashboard" : "/";
}

// Forgot password, step 1: the EXISTING POST /auth/password/forgot/ { identifier } (apps.accounts.views.ForgotPasswordView).
// The backend answers the same way whether or not the account exists (it never reveals that), sends a 6-digit code by
// email (an email identifier) or SMS (a phone), and ignores a repeat within its resend cooldown. So success here only
// means "request accepted", and the message says exactly that.
export async function forgotPasswordAction(identifier) {
  const value = String(identifier ?? "").trim();
  if (!value) return { ok: false, error: "Please enter your email or phone number." };
  const result = await callApi("/auth/password/forgot/", { identifier: value });
  if (!result.ok) return { ok: false, ...toErrorState(result, {}, "Unable to send a reset code. Please try again.") };
  return { ok: true, message: result.data?.detail || "If an account exists, a reset code has been sent." };
}

// Forgot password, step 2: the EXISTING POST /auth/password/reset/ { identifier, otp, new_password }. The backend checks
// the code (expiry, attempts, single use) and the password (AUTH_PASSWORD_VALIDATORS), then logs the account out
// everywhere. It doesn't sign anyone in — the user logs in with the new password.
export async function resetPasswordAction({ identifier, otp, newPassword }) {
  const result = await callApi("/auth/password/reset/", {
    identifier: String(identifier ?? "").trim(),
    otp: String(otp ?? "").trim(),
    new_password: String(newPassword ?? ""),
  });
  if (!result.ok) {
    const state = toErrorState(result, {}, "Unable to reset your password. Please try again.");
    return { ok: false, ...state, invalidCode: result.data?.error?.code === "invalid_otp" };
  }
  return { ok: true, message: "Password reset successfully." };
}

export async function logoutAction() {
  const store = await cookies();
  const refresh = store.get("refresh_token")?.value;
  // Blacklist the refresh token server-side; clear the session either way.
  if (refresh) await callApi("/auth/logout/", { refresh });
  store.delete("access_token");
  store.delete("refresh_token");
}
