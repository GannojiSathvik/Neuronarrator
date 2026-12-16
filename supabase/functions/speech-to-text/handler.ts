const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

export async function speechToText(req: Request, getSecret: (name: string) => string | undefined) {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const SARVAM_API_KEY = getSecret('SARVAM_API_KEY');
    if (!SARVAM_API_KEY) {
      console.error("SARVAM_API_KEY not configured");
      return new Response(
        JSON.stringify({ error: "Sarvam API key not configured" }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Expect JSON with base64 audio
    let body: { audioBase64?: unknown; language_code?: string; mime_type?: string };
    try {
      body = await req.json() as typeof body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON body" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const { audioBase64, language_code = "en-IN", mime_type = "audio/webm" } = body;

    if (!audioBase64 || typeof audioBase64 !== "string") {
      return new Response(
        JSON.stringify({ error: "No audio data provided" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log("Decoding base64 audio, length:", audioBase64.length);

    // Decode base64 to binary
    const binaryString = atob(audioBase64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Create FormData with audio file
    const formData = new FormData();
    // Label the upload with the format the browser actually recorded (Safari records audio/mp4)
    const isMp4 = typeof mime_type === 'string' && mime_type.startsWith('audio/mp4');
    const audioBlob = new Blob([bytes], { type: isMp4 ? 'audio/mp4' : 'audio/webm' });
    formData.append('file', audioBlob, isMp4 ? 'recording.mp4' : 'recording.webm');
    formData.append('model', 'saarika:v2.5');
    formData.append('language_code', language_code);

    console.log("Calling Sarvam STT API with model: saarika:v2.5, language:", language_code);

    const response = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: {
        "api-subscription-key": SARVAM_API_KEY,
      },
      body: formData,
    });

    if (!response.ok) {
      await response.body?.cancel();
      console.error("Sarvam STT API error:", response.status);
      return new Response(
        JSON.stringify({ error: `STT API error: ${response.status}` }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const data = await response.json() as { transcript?: string; text?: string };

    // Sarvam returns { transcript: "..." } or similar
    const transcript = data.transcript || data.text || "";

    return new Response(
      JSON.stringify({ transcript }),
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
