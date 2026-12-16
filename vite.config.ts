import { defineConfig, loadEnv } from "vite";
import { localApi } from "./server/localApi";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

export default defineConfig(({ mode }) => {
  const local = mode === "device";
  const env = local ? loadEnv(mode, process.cwd(), ["GROQ_", "SARVAM_", "LOVABLE_"]) : {};
  return {
    server: {
      host: local ? "localhost" : "::",
      port: 8080,
      hmr: { overlay: false },
    },
    define: {
      "import.meta.env.MISSING_LOCAL_VISION": local && !env.GROQ_API_KEY?.trim(),
      "import.meta.env.MISSING_LOCAL_SPEECH": local && !env.SARVAM_API_KEY?.trim(),
    },
    plugins: [
      react(),
      mode === "development" && componentTagger(),
      local && localApi(env),
    ],
    resolve: {
      alias: {
        ...(local && {
          "@/services/functions": path.resolve(__dirname, "./src/services/localFunctions.ts"),
        }),
        "@": path.resolve(__dirname, "./src"),
      },
    },
  };
});
