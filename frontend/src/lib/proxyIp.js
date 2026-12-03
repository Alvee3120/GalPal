// Headers that tell the backend which visitor a proxied request is really for.
//
// Every storefront call reaches Django from this Next.js server, so the backend's per-IP throttles would count
// the entire site as one client and start refusing real customers. The visitor's address travels in a header,
// signed by a shared secret so it can't be spoofed: the backend believes it only when the secret matches.
//
// Returns nothing when no secret is configured — the backend then falls back to the socket address, which is the
// correct behaviour for a direct (unproxied) caller.
export function proxyIpHeaders(request) {
  const secret = process.env.PROXY_SHARED_SECRET;
  if (!secret) return {};

  // "X-Forwarded-For" is set by whatever reverse proxy sits in front (nginx): first entry is the real client.
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0].trim() || request.headers.get("x-real-ip") || "";
  if (!ip) return {};

  return { "X-Galpal-Proxy-IP": ip, "X-Galpal-Proxy-Secret": secret };
}
