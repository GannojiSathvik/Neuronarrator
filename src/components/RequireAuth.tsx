import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/lib/authContext";

/**
 * Shows a page only to a signed-in user. Anyone else is sent to the sign-in page, which brings
 * them back to the page they asked for afterwards.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading")
    return (
      <p className="p-8" role="status">
        Checking your sign-in…
      </p>
    );
  if (status === "signed-out")
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  return <>{children}</>;
}
