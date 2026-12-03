"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCart } from "@/component/cart/CartProvider";
import CouponBox from "@/component/cart/CouponBox";
import ProductImage from "@/component/shared/ProductImage";
import SelectField from "@/component/shared/SelectField";
import { notify } from "@/lib/notify";
import { messageFor } from "@/lib/apiError";
import formatPrice from "@/lib/formatPrice";
import { variantLabel } from "@/lib/cartItem";
import { isValidBdPhone, normalizeBdPhone } from "@/lib/phone";
import { BD_CITIES } from "@/lib/bdLocations";
import { canQuote, fetchDeliveryQuote, isDhaka, withCurrent } from "@/lib/delivery";
import useDhakaZones from "@/lib/useDhakaZones";
import { validateCheckout } from "@/lib/checkoutValidation";
import { addressToValues, initialValuesFor, rememberCheckoutAddress, useCheckoutAccount } from "@/lib/checkoutAccount";

const SHOP_ROUTE = "/shop";
const PLACE_ORDER_ERROR = "Unable to place your order. Please try again.";
const INITIAL = { fullName: "", phone: "", email: "", address: "", city: "", zone: "", note: "", saveDetails: true };

function Field({ id, label, required, optional, children }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
        {required && <span aria-hidden="true"> *</span>}
        {optional && <span className="showcase-muted font-normal"> (Optional)</span>}
      </label>
      {children}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="checkout-card rounded-2xl p-5 sm:p-6">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="product-skeleton__line mb-4 h-11 w-full animate-pulse rounded-lg" />
        ))}
      </div>
      <div className="order-summary rounded-2xl p-5 sm:p-6">
        <div className="product-skeleton__line h-32 w-full animate-pulse rounded-2xl" />
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="shop-empty flex flex-col items-center gap-3 rounded-2xl px-6 py-16 text-center">
      <p className="custom-font text-2xl">Your cart is empty</p>
      <p className="showcase-muted text-sm">Add something to your cart before checking out.</p>
      <Link href={SHOP_ROUTE} className="auth-btn auth-btn--primary mt-2 rounded-full px-8 py-3 text-sm font-medium">
        Continue Shopping
      </Link>
    </div>
  );
}

const OTHER_ADDRESS = "+ Use another address";

// Labels for the saved-address picker; a duplicate label gets a number so each option stays distinct.
function addressOptions(addresses) {
  const seen = new Map();
  return addresses.map((a) => {
    const base = `${a.label ? `${a.label} - ` : ""}${a.address_line}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { address: a, label: count > 1 ? `${base} (${count})` : base };
  });
}

// The /checkout page. Guest vs logged-in is decided here:
//   guest      -> empty form + "Save details to track orders" (on by default; makes the email required)
//   logged in  -> the form is prefilled from the customer's saved details (existing /account/profile + default
//                 address), with no save checkbox and no account-creation text; every field stays editable.
export default function CheckoutContent() {
  const { items, loading } = useCart();
  const account = useCheckoutAccount();

  if (loading || account.status === "loading") return <Skeleton />;
  if (items.length === 0) return <EmptyState />;
  return <CheckoutForm account={account.status === "authed" ? account : null} />;
}

// Contact + delivery form (left) and the order summary built from the SAME cart state as the drawer and the cart page
// (useCart) (right; below the form on mobile). The delivery charge comes only from the backend's quote; what is
// sent to the server is the form's city + zone, never an amount, and never a saved address the customer didn't pick.
function CheckoutForm({ account }) {
  const router = useRouter();
  const { items, itemCount, subtotal, discount, promotionDiscount, promotions, coupon, couponBusy, applyCoupon, removeCoupon, currencySymbol, refreshCart } = useCart();
  const loggedIn = account !== null;
  const [values, setValues] = useState(() => (loggedIn ? initialValuesFor(account.profile, account.addresses) : INITIAL));
  const options = loggedIn ? addressOptions(account.addresses) : [];
  const [savedChoice, setSavedChoice] = useState(() => {
    const preferred = options.find((o) => o.address.is_default) ?? options[0];
    return preferred ? preferred.label : "";
  });
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false); // blocks a double-click before React re-renders the disabled button
  const emailLocked = loggedIn && Boolean(account.profile.email); // the account's own email is not a new-account field

  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }));

  // Abandoned-checkout capture (Module 14): once a name and a valid phone are typed, tell the backend (debounced) so
  // Admin can follow up if no order follows. Fire-and-forget; it never affects the checkout itself.
  const lastLead = useRef("");
  useEffect(() => {
    const name = values.fullName.trim();
    if (!name || !isValidBdPhone(values.phone)) return undefined;
    const lead = { name, phone: normalizeBdPhone(values.phone), email: values.email.trim(), district: values.city };
    const key = JSON.stringify(lead);
    if (key === lastLead.current) return undefined;
    const timer = setTimeout(() => {
      lastLead.current = key;
      fetch("/api/checkout/lead", { method: "POST", headers: { "Content-Type": "application/json" }, body: key }).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [values.fullName, values.phone, values.email, values.city]);

  // Leaving Dhaka clears the zone (it is hidden and must not linger); entering Dhaka starts with no zone chosen.
  function changeCity(city) {
    setValues((v) => ({ ...v, city, zone: "" }));
  }

  // Picking a saved address fills the address fields as a starting point (still editable); "use another address" clears them.
  function chooseSaved(label) {
    setSavedChoice(label);
    const picked = options.find((o) => o.label === label);
    setValues((v) =>
      picked ? { ...v, ...addressToValues(picked.address, account.profile) } : { ...v, address: "", city: "", zone: "" },
    );
  }

  // The delivery charge is the backend's (the Admin-configured zone charge, with the cart's free-delivery rules), fetched
  // whenever the city/zone or the cart's totals change. Checkout recomputes it on the server again, so this is display only.
  const [quote, setQuote] = useState({ key: "", data: null });
  const dhakaZones = useDhakaZones();
  const quoteKey = canQuote(values.city, values.zone) ? `${values.city}|${isDhaka(values.city) ? values.zone : ""}|${subtotal}|${discount}` : "";
  useEffect(() => {
    if (!quoteKey) return;
    let cancelled = false;
    fetchDeliveryQuote(values.city, values.zone).then((data) => {
      if (!cancelled) setQuote({ key: quoteKey, data });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);
  const quoteLoading = Boolean(quoteKey) && quote.key !== quoteKey; // a quote for this address hasn't come back yet
  const deliveryCharge = quoteKey && quote.key === quoteKey && quote.data ? Number(quote.data.charge) : null;
  const orderTotal = Number(subtotal) - Number(promotionDiscount) - Number(discount) + (deliveryCharge ?? 0);
  const hasDiscount = Number(discount) > 0;
  const hasPromotion = Number(promotionDiscount) > 0;
  const availableCount = items.filter((item) => item.is_available !== false).length;
  const hasUnavailable = availableCount < items.length;
  const dhaka = isDhaka(values.city);

  async function handleSubmit(e) {
    e.preventDefault();
    if (submittingRef.current) return;

    // A logged-in customer already has the account, so "save details" never applies (and never forces an email).
    const problem = validateCheckout({ ...values, saveDetails: loggedIn ? false : values.saveDetails }, { itemCount, availableCount });
    if (problem) {
      notify.error(problem);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Field names match the backend's real CheckoutSerializer/AddressInputMixin exactly.
          name: values.fullName.trim(),
          phone: normalizeBdPhone(values.phone),
          ...(values.email.trim() ? { email: values.email.trim() } : {}),
          district: values.city,
          area: dhaka ? values.zone : "",
          address_line: values.address.trim(),
          ...(values.note.trim() ? { note: values.note.trim() } : {}),
          // Only a guest chooses this; a logged-in customer is identified by their session, not by anything sent here.
          ...(loggedIn ? {} : { save_details: values.saveDetails }),
        }),
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // A throttle is not a bad order: say so plainly (and how long), instead of "unable to place your order"
        // which sends the shopper back to re-enter everything for a request that never reached the order service.
        const retryAfter = data?.error?.details?.retry_after;
        if (res.status === 429) {
          const wait = Number(retryAfter) > 0 ? ` Try again in about ${Math.max(1, Math.ceil(Number(retryAfter) / 60))} minute(s).` : " Please try again shortly.";
          notify.error(`Too many checkout attempts.${wait}`);
          return;
        }
        notify.error(messageFor({ status: res.status, details: data?.error?.details }, PLACE_ORDER_ERROR));
        return;
      }
      // The order exists from here on, so nothing below may report it as a failure: saving the address and
      // refreshing the cart are best effort, and navigation is what actually completes the checkout.
      notify.success("Order placed successfully!");
      if (loggedIn) await rememberCheckoutAddress(values, account.addresses);
      try {
        await refreshCart();
      } catch {
        // the cart lives in the backend; a refresh failure only means the badge is briefly stale
      }
      const orderNumber = data?.order?.number;
      router.push(`/order-confirmation${orderNumber ? `?number=${encodeURIComponent(orderNumber)}` : ""}`);
    } catch {
      notify.error(PLACE_ORDER_ERROR);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start">
      <form id="checkout-form" onSubmit={handleSubmit} noValidate className="checkout-card rounded-2xl p-5 sm:p-6">
        <h2 className="custom-font text-xl">Contact &amp; Delivery Information</h2>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field id="checkout-name" label="Full Name" required>
            <input id="checkout-name" name="name" type="text" autoComplete="name" placeholder="Enter your full name" value={values.fullName} onChange={set("fullName")} className="checkout-input rounded-lg px-3 py-2.5 text-sm" />
          </Field>
          <Field id="checkout-phone" label="Phone Number" required>
            <input id="checkout-phone" name="tel" type="tel" inputMode="tel" autoComplete="tel" placeholder="Enter your phone number" value={values.phone} onChange={set("phone")} className="checkout-input rounded-lg px-3 py-2.5 text-sm" />
          </Field>
          <div className="sm:col-span-2">
            <Field id="checkout-email" label="Email" required={!loggedIn && values.saveDetails} optional={!loggedIn ? !values.saveDetails : !emailLocked}>
              <input
                id="checkout-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Enter your email address"
                value={values.email}
                onChange={set("email")}
                readOnly={emailLocked}
                className="checkout-input rounded-lg px-3 py-2.5 text-sm read-only:cursor-default read-only:opacity-70"
              />
            </Field>
          </div>
          {options.length > 0 && (
            <div className="sm:col-span-2">
              <Field id="checkout-saved-address" label="Saved Address">
                <SelectField id="checkout-saved-address" value={savedChoice} onChange={chooseSaved} options={[...options.map((o) => o.label), OTHER_ADDRESS]} placeholder="Choose a saved address" />
              </Field>
            </div>
          )}
          <div className="sm:col-span-2">
            <Field id="checkout-address" label="Address" required>
              <input id="checkout-address" name="street-address" type="text" autoComplete="street-address" placeholder="Enter your full delivery address" value={values.address} onChange={set("address")} className="checkout-input rounded-lg px-3 py-2.5 text-sm" />
            </Field>
          </div>
          <Field id="checkout-city" label="City" required>
            <SelectField id="checkout-city" name="city" value={values.city} onChange={changeCity} options={BD_CITIES} placeholder="Select City" />
          </Field>
          {dhaka && (
            <Field id="checkout-zone" label="Zone" required>
              <SelectField id="checkout-zone" name="zone" value={values.zone} onChange={(zone) => setValues((v) => ({ ...v, zone }))} options={withCurrent(dhakaZones, values.zone)} placeholder="Select Zone" />
            </Field>
          )}
          <div className="sm:col-span-2">
            <Field id="checkout-note" label="Order Note" optional>
              <textarea id="checkout-note" name="note" rows={3} placeholder="Add a note about your order (optional)" value={values.note} onChange={set("note")} className="checkout-input resize-y rounded-lg px-3 py-2.5 text-sm" />
            </Field>
          </div>
        </div>

        {!loggedIn && (
          <label htmlFor="checkout-save" className="mt-6 flex cursor-pointer items-start gap-3">
            <input
              id="checkout-save"
              type="checkbox"
              checked={values.saveDetails}
              onChange={(e) => setValues((v) => ({ ...v, saveDetails: e.target.checked }))}
              className="shop-checkbox mt-1 h-4 w-4 shrink-0"
            />
            <span>
              <span className="block text-sm font-medium">Save details to track orders</span>
              <span className="showcase-muted block text-xs">We&apos;ll create an account using your email to make your next order faster.</span>
            </span>
          </label>
        )}
      </form>

      <aside className="order-summary rounded-2xl p-5 sm:p-6 lg:sticky lg:top-24">
        <h2 className="custom-font text-xl">Order Summary</h2>

        <ul className="checkout-lines mt-4 flex flex-col">
          {items.map((item) => {
            const unavailable = item.is_available === false;
            return (
              <li key={item.id} className={`flex items-start gap-3 py-3 ${unavailable ? "opacity-60" : ""}`}>
                <div className="cart-thumb relative h-16 w-16 shrink-0 overflow-hidden">
                  <ProductImage src={item.product.feature_image} alt="" tight />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm font-medium leading-snug">{item.product.name}</p>
                  {item.variant && <p className="showcase-muted mt-0.5 text-xs">{variantLabel(item.variant)}</p>}
                  {unavailable ? (
                    <p className="auth-error mt-0.5 text-xs font-medium">
                      {item.available_quantity === 0 ? "Out of Stock" : `Only ${item.available_quantity} available`} — not included in this order
                    </p>
                  ) : (
                    <p className="showcase-muted mt-0.5 text-xs">
                      {item.quantity} × {formatPrice(item.unit_price, currencySymbol)}
                    </p>
                  )}
                  {!unavailable && item.free_quantity > 0 && (
                    <p className="mt-0.5 text-xs font-medium" style={{ color: "var(--color-success)" }}>
                      {item.free_quantity} free
                    </p>
                  )}
                  {!unavailable && Number(item.promotion_discount) > 0 && item.free_quantity === 0 && (
                    <p className="mt-0.5 text-xs font-medium" style={{ color: "var(--color-success)" }}>
                      -{formatPrice(item.promotion_discount, currencySymbol)} offer
                    </p>
                  )}
                </div>
                <p className="shrink-0 text-sm font-medium">{unavailable ? "—" : formatPrice(item.line_total, currencySymbol)}</p>
              </li>
            );
          })}
        </ul>

        {hasUnavailable && (
          <p className="auth-error mt-2 text-xs">
            Some items in your cart are out of stock and won&apos;t be included in this order. They&apos;ll stay in your cart.
          </p>
        )}

        <div className="mt-4">
          <CouponBox id="checkout-coupon" coupon={coupon} busy={couponBusy} onApply={applyCoupon} onRemove={removeCoupon} />
        </div>

        <dl className="mt-3 flex flex-col gap-2 border-t pt-4 text-sm">
          <div className="flex items-center justify-between">
            <dt>Subtotal</dt>
            <dd className="font-medium">{formatPrice(subtotal, currencySymbol)}</dd>
          </div>
          {hasPromotion &&
            (promotions.length > 0 ? (
              promotions.map((promo) => (
                <div key={promo.id} className="flex items-center justify-between gap-3">
                  <dt className="min-w-0 truncate" title={promo.label || promo.name}>{promo.label || promo.name}</dt>
                  <dd className="shrink-0 font-medium">-{formatPrice(promo.discount, currencySymbol)}</dd>
                </div>
              ))
            ) : (
              <div className="flex items-center justify-between">
                <dt>Promotion</dt>
                <dd className="font-medium">-{formatPrice(promotionDiscount, currencySymbol)}</dd>
              </div>
            ))}
          {hasDiscount && (
            <div className="flex items-center justify-between">
              <dt>Discount</dt>
              <dd className="font-medium">-{formatPrice(discount, currencySymbol)}</dd>
            </div>
          )}
          <div className="flex items-center justify-between">
            <dt>Delivery Charge</dt>
            <dd className="font-medium" data-testid="delivery-charge">
              {deliveryCharge !== null ? (
                deliveryCharge === 0 ? "Free" : formatPrice(deliveryCharge, currencySymbol)
              ) : quoteKey ? (
                <span className="showcase-muted font-normal">{quoteLoading ? "Calculating..." : "Unavailable"}</span>
              ) : (
                <span className="showcase-muted font-normal">{dhaka ? "Select zone" : "Select city"}</span>
              )}
            </dd>
          </div>
        </dl>

        <div className="mt-4 flex items-baseline justify-between border-t pt-4">
          <span className="text-base font-semibold">Total</span>
          <span className="text-xl font-semibold" data-testid="order-total">
            {formatPrice(orderTotal, currencySymbol)}
          </span>
        </div>

        {availableCount === 0 && <p className="auth-error mt-4 text-sm">All items in your cart are currently out of stock.</p>}

        <button
          type="submit"
          form="checkout-form"
          disabled={submitting || availableCount === 0}
          className="auth-btn auth-btn--primary mt-5 block w-full rounded-full py-3 text-center text-sm font-medium"
        >
          {submitting ? "Placing Order..." : "Place Order"}
        </button>
      </aside>
    </div>
  );
}
