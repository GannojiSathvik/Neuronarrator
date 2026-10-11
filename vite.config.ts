import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  // node_modules is a link shared with the demo copy. Vite's dependency cache normally lives
  // inside it; keeping this copy's cache here (ignored by git via *.local) means this dev
  // server can never rewrite the cache the demo's dev server is using.
  cacheDir: "vite-cache.local",
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
