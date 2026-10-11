import { useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { AuthContext, type AuthState } from "@/lib/authContext";
import { libraryStore } from "@/lib/libraryStore";

// A tab that comes back into view reads the database again if its copy is older than this, so a
// change made on another device shows up without a reload.
const STALE_AFTER_MS = 15_000;

/**
 * Follows the Supabase Auth session (sign-in, sign-out, a session restored from this browser)
 * and keeps the in-memory library in step with it: a new user's people and notes are loaded
 * once, and sign-out empties them.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading", session: null });

  useEffect(() => {
    let active = true;
    const apply = (session: AuthState["session"]) => {
      if (active) setState({ status: session ? "signed-in" : "signed-out", session });
    };
    // Fires for the session restored at start-up and for every later sign-in, sign-out and
    // token refresh. Only state is set here; supabase-js must not be called back from inside it.
    let heard = false;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      heard = true;
      apply(session);
    });
    // A fallback in case no start-up event arrives. It must never overwrite what an event has
    // already reported: its answer can be older than a sign-in that happened meanwhile.
    supabase.auth
      .getSession()
      .then(({ data: current }) => {
        if (!heard) apply(current.session);
      })
      .catch((error) => {
        console.error("[Auth] Could not read the saved session:", error);
        if (!heard) apply(null);
      });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  // A token refresh gives a new session object for the same user: only a change of user reloads
  const userId = state.status === "loading" ? undefined : (state.session?.user.id ?? null);
  useEffect(() => {
    if (userId === undefined) return;
    void libraryStore.setUser(userId);
    if (!userId) return;
    let refreshedAt = Date.now();
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - refreshedAt < STALE_AFTER_MS) return;
      refreshedAt = Date.now();
      void libraryStore.refreshQuietly();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => document.removeEventListener("visibilitychange", refreshWhenVisible);
  }, [userId]);

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}
