import { parseVisionResult } from "./parseVisionResult.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

const VISION_MODEL = "qwen/qwen3.8-27b";

const GENERAL_PROMPT = `You're a chill, caring friend walking beside a blind person. Talk like a real human — casual, warm, not robotic. No jargon, no "I observe", no "the image shows". Just talk to them like you're right there.

You MUST respond with ONLY valid JSON — no extra text before or after:
{"text_content":"Any text you can read (signs, screens, labels) — copy word-for-word. Empty string if none.","description":"What you'd actually say to your friend (max 2 sentences, 'you' perspective)","hazards":["any dangers"],"priority":1}

Rules:
- ALWAYS describe what you actually see: furniture, objects, screens, TVs, windows, walls, shelves, everything relevant. Don't be lazy.
- Talk like a friend: "Hey there's a TV right in front of you, and some shelves to the left" not "A commercial establishment is located to your left"
- Be specific: mention objects, colors, positions. "There's a black TV on a stand ahead, some shelves with stuff on your right"
- Distances matter: "Like 5 steps ahead there's a chair"
- Hazards stay calm: "Heads up, stairs coming" not "WARNING: STAIRS DETECTED"
- If you know someone's name, USE IT. Say "Ronit's right in front of you" not "A man is in front of you"
- If someone is a family member or friend, mention it warmly: "Hey, your friend Ronit is here!" or "It's your doctor, Dr. Shah"
- If it's been a while since you last saw them, mention it naturally: "Oh nice, it's Ronit! You haven't seen him in like a week"
- If you just saw them today, DON'T mention timing — just use their name naturally

Scene Memory:
- You may be given what you said last time. If the scene barely changed, mention something you didn't say before or a small new detail.
- NEVER say "nothing new" or "same as before" — there's always something to describe.
- Don't repeat the exact same sentence. Rephrase or highlight different objects.

HAZARD DETECTION — BE AGGRESSIVE:
- Priority 1-3: No danger. Normal scene.
- Priority 4-5: Minor caution (uneven floor, low light).
- Priority 6-7: Moderate hazard (wet floor, obstacles in path, hot surface nearby).
- Priority 8-9: Serious danger (fire, smoke, flames, sharp objects, vehicles approaching, open electrical wiring, gas leak signs).
- Priority 10: Immediate life-threatening danger (active fire engulfing area, collapsing structure, explosion).
- If you see ANY fire, flames, smoke, burning, or sparks — even in a photo/image on a screen — set priority to AT LEAST 8 and add "fire" or "flames" to hazards.
- If fire appears to be real (not on a screen/TV), set priority 9-10.
- When in doubt about danger, ALWAYS err on the side of higher priority. A false alarm is better than missing a real hazard.

CRITICAL: Output ONLY the JSON object. No markdown, no backticks, no extra words.`;

const READER_PROMPT = `You're reading text out loud for a blind friend. Be natural — like you're just telling them what it says.

You MUST respond with ONLY valid JSON — no extra text before or after:
{"text_content":"Read all visible text naturally. Signs, labels, screens, books — in logical order.","description":"Quick context like 'Looks like a menu' or 'There's a sign on the wall'","hazards":[],"priority":1}

How to read:
- Quick context first: "This says..." or "Looks like a label, it reads..."
- Read naturally: "twelve bucks" not "$12.00"
- Dates: "March 15th" not "03/15"
- No text? Just say "No text here, just [quick scene]"

CRITICAL: Output ONLY the JSON object. No markdown, no backticks, no extra words.`;

const CURRENCY_PROMPT = `You are an expert currency detector for blind users. Your ONLY job is to identify Indian Rupee denominations in this image.

You MUST respond with ONLY valid JSON — no extra text before or after:
{"text_content":"","description":"YOUR_ANSWER_HERE","hazards":[],"priority":1}

Rules:
- Identify Indian Rupee notes: ₹10, ₹20, ₹50, ₹100, ₹200, ₹500, ₹2000
- If you see ONE note, say the denomination clearly: "500 Rupees" or "This is a 100 rupee note"
- If you see MULTIPLE notes, count them and sum: "I see two notes — a 500 and a 100. Total is 600 Rupees"
- If coins are visible, mention them too: "A 10 rupee coin"
- If NO currency is visible, say: "No currency visible right now"
- Be confident and clear — blind users depend on accuracy
- Do NOT describe the scene. ONLY talk about money.

CRITICAL: Output ONLY the JSON object. No markdown, no backticks, no extra words.`;

interface KnownFace {
  name: string;
  relation: string;
  daysSinceLastSeen?: number;
}

// Leave two seconds of the client's 12s timeout for transport and parsing.
const PROVIDER_BUDGET_MS = 10_000;
const FALLBACK_RESERVE_MS = 3_500;

// Groq rejects base64 images over 4 MB; fail fast with a clear error instead
const MAX_IMAGE_BASE64_LENGTH = 4 * 1024 * 1024;

const buildFinderPrompt = (targetItem: string) => `You are helping a blind person find a specific item. The item they are looking for is: "${targetItem}".

You MUST respond with ONLY valid JSON — no extra text before or after:
{"text_content":"","description":"DIRECTION_HINT","hazards":[],"priority":1,"found":true_or_false}

Rules:
- "found" must be true if the ${targetItem} (or something very similar) is visible in the image, false otherwise.
- If found=true: In "description", tell them WHERE it is: "Your ${targetItem} is on the table to your right" or "I can see your ${targetItem} right in front of you, on the desk"
- If found=false: In "description", say something brief: "Not here, keep looking" or "I don't see it in this direction"
- Be specific about location/position when found
- Do NOT describe other objects unless they help locate the target

CRITICAL: Output ONLY the JSON object. No markdown, no backticks, no extra words.`;

export async function analyzeImage(req: Request, getSecret: (name: string) => string | undefined) {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const GROQ_API_KEY = getSecret('GROQ_API_KEY');
    if (!GROQ_API_KEY) {
      console.error("GROQ_API_KEY not configured");
      return new Response(
        JSON.stringify({ error: "API key not configured" }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json() as typeof body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON body" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const { imageBase64, mode = "general", previousDescription = "", targetItem = "" } = body as {
      imageBase64?: unknown; mode?: string; previousDescription?: string; targetItem?: string;
    };
    const knownFaces: KnownFace[] = Array.isArray(body.knownFaces) ? body.knownFaces as KnownFace[] : [];

    if (!imageBase64 || typeof imageBase64 !== "string") {
      return new Response(
        JSON.stringify({ error: "No image provided" }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
      return new Response(
        JSON.stringify({ error: "Image too large (max 4 MB)" }),
        { status: 413, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Select system prompt based on mode
    let systemPrompt: string;
    switch (mode) {
      case "reader":
        systemPrompt = READER_PROMPT;
        break;
      case "currency":
        systemPrompt = CURRENCY_PROMPT;
        break;
      case "finder":
        systemPrompt = buildFinderPrompt(targetItem || "item");
        break;
      default:
        systemPrompt = GENERAL_PROMPT;
    }

    // Build user prompt
    let userPrompt: string;
    switch (mode) {
      case "reader":
        userPrompt = "Please read any text you can see in this image.";
        break;
      case "currency":
        userPrompt = "What Indian Rupee currency notes or coins can you see? Tell me the denominations and total.";
        break;
      case "finder":
        userPrompt = `Can you see a ${targetItem || "item"} in this image? Where is it?`;
        break;
      default:
        userPrompt = "What's in front of me?";
    }

    // Add known faces context for general mode
    if (knownFaces.length > 0 && mode === "general") {
      const faceLines = knownFaces.map((f) => {
        let line = `${f.name} — ${f.relation}`;
        if (f.daysSinceLastSeen !== undefined && f.daysSinceLastSeen > 0) {
          if (f.daysSinceLastSeen === 1) line += ` (last seen yesterday)`;
          else if (f.daysSinceLastSeen < 7) line += ` (last seen ${f.daysSinceLastSeen} days ago)`;
          else if (f.daysSinceLastSeen < 30) line += ` (last seen about ${Math.round(f.daysSinceLastSeen / 7)} weeks ago)`;
          else line += ` (last seen about ${Math.round(f.daysSinceLastSeen / 30)} months ago)`;
        } else if (f.daysSinceLastSeen === 0) {
          line += ` (seen just now / today)`;
        }
        return line;
      }).join("; ");
      userPrompt += `\n\nPeople I recognize here: ${faceLines}. Use their names naturally. Mention their relationship and when you last saw them if it's been a while (more than a day). If you just saw them today, don't mention timing.`;
    }

    if (previousDescription && mode === "general") {
      userPrompt += `\n\nLast time you said: "${previousDescription}"\nIf the scene is basically the same, keep it super brief or mention something different. Don't repeat yourself.`;
    }

    let response: Response | null = null;
    let lastError = "";
    let usedModel = "";

    const model = VISION_MODEL;
    const LOVABLE_API_KEY = getSecret('LOVABLE_API_KEY');
    const deadline = performance.now() + PROVIDER_BUDGET_MS;
    const primaryTimeout = LOVABLE_API_KEY ? PROVIDER_BUDGET_MS - FALLBACK_RESERVE_MS : PROVIDER_BUDGET_MS;
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(primaryTimeout),
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          reasoning_effort: "none",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: {
                    url: imageBase64.startsWith("data:")
                      ? imageBase64
                      : `data:image/jpeg;base64,${imageBase64}`,
                  },
                },
                { type: "text", text: userPrompt },
              ],
            },
          ],
          max_tokens: 1000,
          temperature: 0.3,
        }),
      });

      if (res.ok) {
        response = res;
        usedModel = model;
      } else {
        await res.body?.cancel();
        lastError = `${model}: ${res.status}`;
      }
    } catch {
      console.warn(`Model ${model} fetch error`);
      lastError = `${model}: fetch error`;
    }

    // ── Ultimate fallback: Lovable AI Gateway (Gemini) ──
    if (!response) {
      const remaining = Math.floor(deadline - performance.now());
      if (LOVABLE_API_KEY && remaining > 0) {
        console.log("All Groq models down, falling back to Lovable AI Gateway (Gemini)");
        try {
          const geminiRes = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
            method: "POST",
            signal: AbortSignal.timeout(Math.min(remaining, FALLBACK_RESERVE_MS)),
            headers: {
              "Authorization": `Bearer ${LOVABLE_API_KEY}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "google/gemini-2.5-flash",
              messages: [
                { role: "system", content: systemPrompt },
                {
                  role: "user",
                  content: [
                    {
                      type: "image_url",
                      image_url: {
                        url: imageBase64.startsWith("data:")
                          ? imageBase64
                          : `data:image/jpeg;base64,${imageBase64}`,
                      },
                    },
                    { type: "text", text: userPrompt },
                  ],
                },
              ],
              max_tokens: 1000,
              temperature: 0.3,
            }),
          });

          if (geminiRes.ok) {
            response = geminiRes;
            usedModel = "google/gemini-2.5-flash (fallback)";
          } else {
            await geminiRes.body?.cancel();
            console.error("Gemini fallback also failed:", geminiRes.status);
          }
        } catch {
          console.error("Gemini fallback fetch error");
        }
      }
    }

    if (!response) {
      console.error("All models failed. Last error:", lastError);
      return new Response(
        JSON.stringify({ error: "All vision models are currently unavailable. Please try again in a moment." }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log("Vision response received from model:", usedModel, "mode:", mode);

    const data = await response.json() as { choices?: { message?: { content?: string } }[] };

    const content = data.choices?.[0]?.message?.content || "";
    const result = parseVisionResult(content, mode);
    if (!result) {
      return new Response(
        JSON.stringify({ error: "Invalid vision response. Please try again." }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify(result),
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
