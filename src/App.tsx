import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { lazy, Suspense } from "react";
import NotFound from "./pages/NotFound";
import MemoryWorkspace from "./pages/MemoryWorkspace";
import Login from "./pages/Login";
import { AuthProvider } from "./components/AuthProvider";
import { RequireAuth } from "./components/RequireAuth";

const queryClient = new QueryClient();
const Index = lazy(() => import("./pages/Index"));
const DatabaseViewer = lazy(() => import("./pages/DatabaseViewer"));

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          {/* Everything below needs a signed-in user: RequireAuth sends anyone else to /login */}
          <Route path="/" element={<RequireAuth><MemoryWorkspace /></RequireAuth>} />
          <Route
            path="/vision"
            element={
              <RequireAuth>
              <Suspense
                fallback={
                  <p className="p-8" role="status">
                    Opening live vision…
                  </p>
                }
              >
                <Index />
              </Suspense>
              </RequireAuth>
            }
          />
          <Route
            path="/database"
            element={
              <RequireAuth>
              <Suspense
                fallback={
                  <p className="p-8" role="status">
                    Opening the database view…
                  </p>
                }
              >
                <DatabaseViewer />
              </Suspense>
              </RequireAuth>
            }
          />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
      </AuthProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
