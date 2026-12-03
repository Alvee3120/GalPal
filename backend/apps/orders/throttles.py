"""Per-IP throttles for the anonymous order endpoints: checkout, order tracking, and account creation at checkout."""
from django.conf import settings
from rest_framework.throttling import SimpleRateThrottle

# The Next.js server proxies these endpoints, so every request arrives from 127.0.0.1 and a per-IP throttle would
# otherwise treat the whole site as a single client. The proxy sends the visitor's address plus this shared secret;
# the address is only believed when the secret matches, so a visitor can't spoof it by sending the header directly.
FORWARDED_IP_HEADER = "HTTP_X_GALPAL_PROXY_IP"
FORWARDED_SECRET_HEADER = "HTTP_X_GALPAL_PROXY_SECRET"


def client_ip(request):
    """
    The visitor's address as forwarded by our own proxy, else the connection's socket address.

    Without a configured secret (or with a wrong one) the header is ignored entirely: the safe default for any
    caller that is not our proxy.
    """
    secret = getattr(settings, "PROXY_SHARED_SECRET", "")
    if secret and request.META.get(FORWARDED_SECRET_HEADER) == secret:
        forwarded = request.META.get(FORWARDED_IP_HEADER, "").strip()
        if forwarded:
            return forwarded
    return request.META.get("REMOTE_ADDR") or None


class _IPThrottle(SimpleRateThrottle):
    setting_name = ""

    def get_rate(self):  # read at request time so it can be tuned (and overridden in tests) via settings
        return getattr(settings, self.setting_name)

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": client_ip(request)}


class CheckoutThrottle(_IPThrottle):
    scope = "checkout"
    setting_name = "CHECKOUT_THROTTLE_RATE"


class TrackOrderThrottle(_IPThrottle):
    scope = "order-track"
    setting_name = "ORDER_TRACK_THROTTLE_RATE"


class GuestAccountThrottle(_IPThrottle):
    """
    Checkout with `save_details=true` creates an account and emails its password, so it's limited much more tightly
    than checkout itself (spam accounts, email bombing). Only those requests count.
    """

    scope = "guest-account"
    setting_name = "GUEST_ACCOUNT_THROTTLE_RATE"

    def allow_request(self, request, view):
        try:
            wants_account = str(request.data.get("save_details", "")).lower() in ("true", "1", "on", "yes")
        except Exception:  # noqa: BLE001
            wants_account = False
        if not wants_account or (request.user and request.user.is_authenticated):
            return True
        return super().allow_request(request, view)
