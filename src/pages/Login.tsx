import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/authContext";
import { describeAuthError, LOGIN_MESSAGES } from "@/lib/loginMessages";

type Mode = "sign-in" | "sign-up";

const field =
  "w-full rounded-lg border border-slate-400 bg-white px-3 py-3 text-base text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700";

const Login = () => {
  const { status } = useAuth();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);

  // Move focus to a new error so a screen reader user is taken to it, not left on the button
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // Signed in (just now, or already): go to the page that was asked for. Only paths inside
  // this app are followed.
  if (status === "signed-in") return <Navigate to={from && from.startsWith("/") && !from.startsWith("//") ? from : "/"} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!email.trim() || !password) {
      setError("Enter your email and your password.");
      return;
    }
    if (mode === "sign-up" && password.length < 6) {
      setError(LOGIN_MESSAGES.weakPassword);
      return;
    }
    setBusy(true);
    try {
      if (mode === "sign-in") {
        const { error: failure } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (failure) setError(describeAuthError(failure));
        // On success AuthProvider sees the new session and this page redirects (above)
      } else {
        const { data, error: failure } = await supabase.auth.signUp({ email: email.trim(), password });
        if (failure) setError(describeAuthError(failure));
        // No session back means the project requires the email to be confirmed first
        else if (!data.session) {
          setNotice(LOGIN_MESSAGES.confirmEmail);
          setMode("sign-in");
          setPassword("");
        }
      }
    } catch (failure) {
      console.error("[Auth] Sign-in request failed:", failure);
      setError(LOGIN_MESSAGES.unreachable);
    } finally {
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(mode === "sign-in" ? "sign-up" : "sign-in");
    setError("");
    setNotice("");
  };

  const title = mode === "sign-in" ? "Sign in" : "Create an account";

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <div className="flex w-full max-w-md flex-col gap-6 rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <header className="flex flex-col gap-2">
          <p className="text-sm font-semibold uppercase tracking-wide text-slate-600">NeuroNarrator</p>
          <h1 className="text-3xl font-bold">{title}</h1>
          <p className="text-slate-700">
            Your people and notes are saved to your account, so sign in to see them. Only you can read them.
          </p>
        </header>

        {status === "loading" && <p role="status">Checking your sign-in…</p>}

        <form onSubmit={submit} noValidate className="flex flex-col gap-4" aria-label={title}>
          <div className="flex flex-col gap-1">
            <label htmlFor="login-email" className="font-medium">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={field}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="login-password" className="font-medium">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
              required
              minLength={6}
              aria-describedby={mode === "sign-up" ? "login-password-hint" : undefined}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={field}
            />
            {mode === "sign-up" && (
              <p id="login-password-hint" className="text-sm text-slate-600">
                At least 6 characters.
              </p>
            )}
          </div>

          {error && (
            <p ref={errorRef} tabIndex={-1} role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">
              {error}
            </p>
          )}
          {/* Always present, so a screen reader announces text that is put into it later */}
          <p role="status" className={notice || busy ? "rounded-lg bg-blue-50 p-3 text-blue-950" : "sr-only"}>
            {busy ? (mode === "sign-in" ? "Signing in…" : "Creating your account…") : notice}
          </p>

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-blue-800 px-4 py-3 text-base font-semibold text-white hover:bg-blue-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
          >
            {title}
          </button>
        </form>

        <p className="text-slate-700">
          {mode === "sign-in" ? "New here?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={switchMode}
            className="font-semibold text-blue-800 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {mode === "sign-in" ? "Create an account" : "Sign in instead"}
          </button>
        </p>
      </div>
    </main>
  );
};

export default Login;
