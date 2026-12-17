import { functions } from "@/services/functions";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { z } from "zod";

const visionResponseSchema = z.object({
  text_content: z.string().max(10_000).default(""),
  description: z.string().trim().min(1).max(5000),
  hazards: z.array(z.string().max(200)).max(20).default([]),
  priority: z.number().int().min(1).max(10),
  found: z.boolean().optional(),
});

export interface VisionResponse {
  text_content: string;
  description: string;
  hazards: string[];
  priority: number;
  // Finder mode specific
  found?: boolean;
}

export type VisionMode = "general" | "reader" | "currency" | "finder";

export interface KnownFaceInfo {
  name: string;
  relation: string;
  daysSinceLastSeen?: number;
  isLongAbsence?: boolean;
}

export async function analyzeImage(
  base64Image: string,
  mode: VisionMode = "general",
  knownFaces: KnownFaceInfo[] = [],
  previousDescription: string = "",
  targetItem: string = "",
  signal?: AbortSignal,
): Promise<VisionResponse> {
  const { data, error } = await functions.invoke("analyze-image", {
    body: {
      imageBase64: base64Image,
      mode,
      knownFaces,
      previousDescription,
      targetItem,
    },
    // Finish before the 15s watchdog; a hung request otherwise locks the camera capture guard.
    timeout: 12_000,
    signal,
  });

  if (signal?.aborted) throw new DOMException("Vision request cancelled", "AbortError");
  if (error) {
    console.error("Edge function error:", error);
    // Non-2xx responses come back as FunctionsHttpError with data=null; the function's
    // JSON {error} message (e.g. the 503 "models unavailable" text) is on error.context.
    if (error instanceof FunctionsHttpError) {
      const body = await error.context.json().catch(() => null);
      if (body?.error) throw new Error(body.error);
    }
    throw new Error(error.message || "Analysis failed");
  }

  if (data?.error) {
    throw new Error(data.error);
  }

  const parsed = visionResponseSchema.safeParse(data);
  if (
    !parsed.success ||
    (mode === "finder" && parsed.data.found === undefined)
  ) {
    throw new Error(
      "The vision service returned an invalid response. Please try again.",
    );
  }
  return parsed.data as VisionResponse;
}
