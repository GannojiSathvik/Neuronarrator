import { createContext, useContext } from "react";
import type { Session } from "@supabase/supabase-js";

export interface AuthState {
  /** "loading" until the saved session (if any) has been read from this browser. */
  status: "loading" | "signed-in" | "signed-out";
  session: Session | null;
}

export const AuthContext = createContext<AuthState>({ status: "loading", session: null });

/** Who is signed in. Kept up to date by AuthProvider. */
export const useAuth = () => useContext(AuthContext);
