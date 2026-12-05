import { createContext, createElement, useContext, useEffect, useState, useMemo, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

import { sendWelcomeEmail } from "@/lib/email";

const ADMIN_CACHE_KEY = "wdz_admin_role";
const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface AdminCacheEntry {
  userId: string;
  isAdmin: boolean;
  cachedAt: number;
}

function readAdminCache(userId: string): boolean | null {
  try {
    const raw = sessionStorage.getItem(ADMIN_CACHE_KEY);
    if (!raw) return null;
    const entry: AdminCacheEntry = JSON.parse(raw);
    if (entry.userId !== userId) return null;
    if (Date.now() - entry.cachedAt > ADMIN_CACHE_TTL_MS) {
      sessionStorage.removeItem(ADMIN_CACHE_KEY);
      return null;
    }
    // If cached as non-admin, always bypass cache to detect newly granted admin roles immediately
    if (!entry.isAdmin) return null;
    return entry.isAdmin;
  } catch {
    return null;
  }
}

function writeAdminCache(userId: string, isAdmin: boolean) {
  try {
    const entry: AdminCacheEntry = { userId, isAdmin, cachedAt: Date.now() };
    sessionStorage.setItem(ADMIN_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // sessionStorage unavailable (SSR, private browsing edge cases) — silently ignore
  }
}

function clearAdminCache() {
  try {
    sessionStorage.removeItem(ADMIN_CACHE_KEY);
  } catch {
    // no-op
  }
}

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const SESSION_SYNC_MIN_INTERVAL_MS = 30_000;

function useAuthState(): AuthContextValue {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    let alive = true;
    let lastSyncedAt = 0;

    const syncSession = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastSyncedAt < SESSION_SYNC_MIN_INTERVAL_MS) {
        return;
      }
      lastSyncedAt = now;
      try {
        const { data } = await supabase.auth.getSession();
        if (!alive) return;
        setSession(data.session);
        setUser(data.session?.user ?? null);
      } catch (e) {
        console.error("[useAuth] Failed to sync session:", e);
      } finally {
        if (alive) setLoading(false);
      }
    };

    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (!alive) return;
      lastSyncedAt = Date.now();
      setSession(s);
      setUser(s?.user ?? null);
      setLoading(false);

      if (event === "SIGNED_IN" && s?.user?.email) {
        const createdAt = s.user.created_at ? new Date(s.user.created_at).getTime() : 0;
        const isRecent = Date.now() - createdAt < 5 * 60 * 1000;
        const key = `welcome_sent_${s.user.id}`;
        if (isRecent && typeof window !== "undefined" && !localStorage.getItem(key)) {
          localStorage.setItem(key, "1");
          sendWelcomeEmail({
            data: {
              email: s.user.email,
              name: (s.user.user_metadata?.full_name || s.user.user_metadata?.name || "") as string,
            },
          }).catch((err) => console.error("Welcome email failed:", err));
        }
      }
    });

    syncSession(true);

    const handleFocusOrVisibility = () => {
      if (document.visibilityState === "visible") {
        syncSession(false);
      }
    };

    window.addEventListener("focus", handleFocusOrVisibility);
    document.addEventListener("visibilitychange", handleFocusOrVisibility);

    return () => {
      alive = false;
      sub.subscription.unsubscribe();
      window.removeEventListener("focus", handleFocusOrVisibility);
      document.removeEventListener("visibilitychange", handleFocusOrVisibility);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      clearAdminCache();
      return;
    }

    // Try cache first — avoids a DB round-trip on tab switches
    const cached = readAdminCache(user.id);
    if (cached !== null) {
      setIsAdmin(cached);
      return;
    }

    let cancelled = false;

    const isOwnerAdmin =
      user.email === "burmanharsh886@gmail.com" ||
      user.email === "weekdayzz01@gmail.com" ||
      user.email === "krishnasingh15kks@gmail.com";

    if (isOwnerAdmin) {
      setIsAdmin(true);
      writeAdminCache(user.id, true);
      return;
    }

    // Call SECURITY DEFINER RPC has_role for foolproof admin verification
    supabase
      .rpc("has_role", { _user_id: user.id, _role: "admin" })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (!error && data === true) {
          setIsAdmin(true);
          writeAdminCache(user.id, true);
          return;
        }

        // Direct table fallback check
        supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", user.id)
          .eq("role", "admin")
          .maybeSingle()
          .then(({ data: tableData }) => {
            if (!cancelled) {
              const result = Boolean(tableData);
              setIsAdmin(result);
              writeAdminCache(user.id, result);
            }
          });
      });

    return () => {
      cancelled = true;
    };
  }, [user]);

  return useMemo(() => ({ session, user, loading, isAdmin }), [session, user, loading, isAdmin]);
}

/** Provides a single shared auth session and admin state across the entire app. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const value = useAuthState();
  return createElement(AuthContext.Provider, { value }, children);
}

/** Reads shared auth state from AuthProvider (avoids duplicate session listeners per card). */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
