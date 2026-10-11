import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/authContext";

/** "Signed in as …" with a Sign out button. Signing out returns to the sign-in page (RequireAuth). */
export function SignOutButton({ className = "" }: { className?: string }) {
  const { session } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!session) return null;

  const signOut = async () => {
    setBusy(true);
    setError("");
    try {
      // "local": end this browser's session only; other devices stay signed in
      const { error: failure } = await supabase.auth.signOut({ scope: "local" });
      if (failure) setError("Could not sign out. Try again.");
    } catch {
      setError("Could not sign out. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={`inline-flex flex-wrap items-center gap-2 text-sm ${className}`}>
      <span>
        <span className="sr-only">Signed in as </span>
        {session.user.email}
      </span>
      <button
        type="button"
        onClick={signOut}
        disabled={busy}
        className="rounded-md border border-current px-3 py-1 font-medium underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
      >
        {busy ? "Signing out…" : "Sign out"}
      </button>
      {error && <span role="alert">{error}</span>}
    </span>
  );
}
