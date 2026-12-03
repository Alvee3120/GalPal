import { redirect } from "next/navigation";
import AuthShell from "@/component/auth/AuthShell";
import AuthForm from "@/component/auth/AuthForm";
import { getCurrentUser } from "@/lib/currentUser";

export const metadata = { title: "Log in | GalPal" };

// Someone already signed in has no reason to see the login form again: send them where they
// belong (staff to the dashboard, customers to the storefront). Without this, a logged-in user
// landing on /login sits on a form that would sign them in a second time.
export default async function LoginPage() {
  const user = await getCurrentUser();
  if (user) redirect(user.role === "admin" || user.role === "cce" ? "/dashboard" : "/");

  return (
    <AuthShell
      fit
      title="Good to see you again."
      text="Log in to pick up your routine, review past orders and keep shopping the products you love."
    >
      <AuthForm mode="login" />
    </AuthShell>
  );
}
