import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useCart } from "@/lib/cart-store";
import { AuthUI } from "@/components/ui/auth-ui";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — Weekdayzz" },
      { name: "description", content: "Sign in to your Weekdayzz account." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const { user, isAdmin, loading } = useAuth();
  const hasCartItems = useCart((s) => s.items.length > 0);
  const navigate = useNavigate();

  useEffect(() => {
    if (loading) return;
    if (user) {
      if (isAdmin) {
        navigate({ to: "/admin" });
      } else if (hasCartItems) {
        navigate({ to: "/checkout" });
      } else {
        navigate({ to: "/account" });
      }
    }
  }, [user, isAdmin, hasCartItems, loading, navigate]);

  if (user) {
    return <div className="py-24 text-center text-muted-foreground text-sm">Directing to dashboard…</div>;
  }

  return <AuthUI />;
}
