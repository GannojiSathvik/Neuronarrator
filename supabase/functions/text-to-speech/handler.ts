import { buildSpeechRequest } from "./request.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

// Simple in-memory rate limiter: max 1 request per 2 seconds per client
const lastRequestTime = new Map<string, number>();
const RATE_LIMIT_MS = 2000;

export async function textToSpeech(req: Request, getSecret: (name: string) => string | undefined) {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // Rate limit by authorization header (per-client)
    const clientKey = req.headers.get('authorization') || 'anonymous';
    const now = Date.now();
    const lastTime = lastRequestTime.get(clientKey) || 0;

    if (now - lastTime < RATE_LIMIT_MS) {
      console.log("Rate limited client, returning cached silence");
      return new Response(
        JSON.stringify({ error: "Rate limited - please wait before next request", rateLimited: true }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    lastRequestTime.set(clientKey, now);

    // Clean old entries periodically
    if (lastRequestTime.size > 100) {
      for (const [key, time] of lastRequestTime) {
        if (now - time > 60000) lastRequestTime.delete(key);
      }
    }

    const SARVAM_API_KEY = getSecret('SARVAM_API_KEY');
    if (!SARVAM_API_KEY) {
      console.error("SARVAM_API_KEY not configured");
      return new Response(
        JSON.stringify({ error: "Sarvam API key not configured" }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let body: { text?: unknown; speaker?: string };
    try {
      body = await req.json() as typeof body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON body" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const { text, speaker = "anushka" } = body;

    if (typeof text !== "string" || !text.trim()) {
      return new Response(
        JSON.stringify({ error: "No text provided" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Truncate text to 500 chars max to keep response fast
    const truncatedText = text.slice(0, 500);

    console.log("Calling Sarvam TTS API with speaker:", speaker, "text length:", truncatedText.length);

    // 8-second timeout to avoid 504 gateway timeouts stalling the loop
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    let response: Response;
    try {
      response = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: {
          "api-subscription-key": SARVAM_API_KEY,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify(buildSpeechRequest(truncatedText, speaker)),
      });
    } catch (fetchErr) {
      clearTimeout(timeout);
      const isTimeout = fetchErr instanceof DOMException && fetchErr.name === "AbortError";
      console.error(isTimeout ? "Sarvam TTS timed out after 8s" : "Sarvam TTS fetch error");
      return new Response(
        JSON.stringify({ 
          error: isTimeout ? "TTS request timed out" : "TTS request failed", 
          useBrowserFallback: true 
        }),
        { status: 504, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    clearTimeout(timeout);

    if (!response.ok) {
      await response.body?.cancel();
      console.error("Sarvam TTS API error:", response.status);
      return new Response(
        JSON.stringify({ error: `TTS API error: ${response.status}` }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const data = await response.json() as { audios?: string[] };
    console.log("Sarvam TTS response received");

    const audioBase64 = data.audios?.[0];

    if (!audioBase64) {
      console.error("No audio in Sarvam response");
      return new Response(
        JSON.stringify({ error: "No audio returned from TTS API" }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ audioBase64 }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch {
    const errorMessage = "Internal server error";
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
}
