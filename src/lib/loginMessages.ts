// What the sign-in page says. Every message is a full sentence that makes sense read aloud.

export const LOGIN_MESSAGES = {
  confirmEmail:
    "Account created, but you are not signed in yet. Open the confirmation email we sent and follow its link, then sign in here. " +
    "If no email arrives, ask the person who runs this app to turn off “Confirm email” in the Supabase Authentication settings. " +
    "If you already had an account with this email, sign in instead.",
  wrongDetails: "That email and password do not match an account. Check them and try again, or create an account.",
  notConfirmed:
    "This email has not been confirmed yet. Open the confirmation email and follow its link, or ask the person who runs this app to turn off “Confirm email”.",
  alreadyRegistered: "An account with this email already exists. Sign in instead.",
  weakPassword: "Use a password with at least 6 characters.",
  tooMany: "Too many attempts. Wait a minute and try again.",
  unreachable: "Could not reach the sign-in service. Check your connection and try again.",
};

/** A sentence that makes sense when read aloud, from what Supabase Auth reported. */
export function describeAuthError(error: { message?: string; code?: string; status?: number }): string {
  const message = error.message ?? "";
  const code = error.code ?? "";
  if (code === "invalid_credentials" || /invalid login credentials/i.test(message)) return LOGIN_MESSAGES.wrongDetails;
  if (code === "email_not_confirmed" || /not confirmed/i.test(message)) return LOGIN_MESSAGES.notConfirmed;
  if (code === "user_already_exists" || /already registered/i.test(message)) return LOGIN_MESSAGES.alreadyRegistered;
  if (code === "weak_password" || /password should be/i.test(message)) return LOGIN_MESSAGES.weakPassword;
  if (error.status === 429 || /rate limit/i.test(message)) return LOGIN_MESSAGES.tooMany;
  if (/failed to fetch|networkerror|load failed|fetch failed/i.test(message)) return LOGIN_MESSAGES.unreachable;
  return message ? `Sign-in did not work: ${message}` : LOGIN_MESSAGES.unreachable;
}
