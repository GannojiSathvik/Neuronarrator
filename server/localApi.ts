import { perMinute, SpeechCache } from "./requestPolicy.ts";
import type { Connect, Plugin } from "vite";
import { analyzeImage } from "../supabase/functions/analyze-image/handler.ts";
import { speechToText } from "../supabase/functions/speech-to-text/handler.ts";
import { textToSpeech } from "../supabase/functions/text-to-speech/handler.ts";

const handlers = new Map([
  ["/api/analyze-image", analyzeImage],
  ["/api/speech-to-text", speechToText],
  ["/api/text-to-speech", textToSpeech],
]);

// Leave room for the 4 MiB image plus metadata, or a short audio recording.
const maxBodyBytes = 6 * 1024 * 1024;

function isLocalRequest(req: Connect.IncomingMessage) {
  const { host, origin } = req.headers;
  const remote = req.socket.remoteAddress;
  if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") return false;
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return false;
  return !origin || origin === `http://${host}` || origin === `https://${host}`;
}

export function localApi(env: Record<string, string>): Plugin {
  // Finder can scan once every 800 ms (75 frames/min) plus manual captures.
  const allowFrame = perMinute(90);
  const allowRecording = perMinute(20);
  const speech = new SpeechCache();
  const handle: Connect.NextHandleFunction = async (req, res, next) => {
    const path = req.url?.split("?")[0] ?? "";
    const handler = handlers.get(path);
    if (!handler) return next();

    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    function fail(status: number, error: string) {
      res.statusCode = status;
      res.end(JSON.stringify({ error }));
    }

    if (!isLocalRequest(req)) return fail(403, "Local requests only");
    if (req.method !== "POST") return fail(405, "POST required");
    if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
      return fail(415, "JSON required");
    }

    if ((handler === analyzeImage && !allowFrame()) || (handler === speechToText && !allowRecording())) {
      return fail(429, "Too many requests. Please wait before retrying.");
    }

    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once("close", disconnect);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBodyBytes) return fail(413, "Request too large");
        chunks.push(chunk);
      }

      if (controller.signal.aborted) return;
      const body = Buffer.concat(chunks).toString("utf8");
      const key = handler === textToSpeech ? speech.key(body) : undefined;
      if (key) {
        const cached = speech.get(key);
        if (cached) {
          res.end(cached);
          return;
        }
      }
      const request = new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body,
      });
      const response = await handler(request, (name) => env[name]);
      const payload = await response.text();
      if (controller.signal.aborted) return;
      if (key && response.ok) speech.put(key, payload);
      res.statusCode = response.status;
      res.end(payload);
    } catch {
      if (!controller.signal.aborted) fail(500, "Local API request failed");
    } finally {
      res.off("close", disconnect);
    }
  };

  return {
    name: "neuronarrator-local-api",
    configureServer(server) {
      server.middlewares.use(handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handle);
    },
  };
}
