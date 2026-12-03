// Options shared by every session cookie (access/refresh) and the guest cart cookie.
//
// `secure` must match the scheme the site is actually served over. Browsers silently discard a Secure
// cookie that arrives over plain HTTP, which fails in a confusing way: the backend accepts the login,
// but the browser drops the token, so the dashboard guard sees "no session" and bounces straight back
// to /login. The guest cart breaks the same way, since its cookie never sticks either.
//
// Secure is on in production by default. A deployment still served over HTTP sets COOKIE_SECURE=false.
const secure =
  process.env.COOKIE_SECURE != null
    ? process.env.COOKIE_SECURE === "true"
    : process.env.NODE_ENV === "production";

export const COOKIE_BASE = { httpOnly: true, sameSite: "lax", secure, path: "/" };
