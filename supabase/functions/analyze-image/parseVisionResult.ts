interface VisionResult {
  text_content: string;
  description: string;
  hazards: string[];
  priority: number;
  found?: boolean;
}

export function parseVisionResult(content: string, mode: string): VisionResult | null {
  // Strip Llama model artifacts that corrupt JSON. Only remove the leaked role header
  // ("<|start_header_id|>assistant<|end_header_id|>") and special tokens — not the plain
  // word "assistant", which can legitimately appear in a description or read-aloud text.
  content = content
    .replace(/<\|start_header_id\|>\s*assistant\s*<\|end_header_id\|>/g, "")
    .replace(/<\|[^|]*\|>/g, "");

  // Parse JSON from response with multiple fallback strategies
  let result: VisionResult = { text_content: "", description: "", hazards: [], priority: 5 };
  let parsed = false;

  try {
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const jsonStr = jsonMatch[0]
        // Intentionally strip raw control characters that break JSON.parse
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, " ")
        .replace(/,\s*}/g, "}")
        .replace(/,\s*]/g, "]");

      const p = JSON.parse(jsonStr);
      result = {
        text_content: p.text_content || "",
        description: p.description || "",
        hazards: Array.isArray(p.hazards) ? p.hazards : [],
        priority: Math.min(10, Math.max(1, Number(p.priority) || 5)),
      };

      if (mode === "finder") {
        if (typeof p.description !== "string" || !p.description.trim()) return null;
        if (p.found === true || p.found === "true") {
          result.found = true;
        } else if (p.found === false || p.found === "false") {
          result.found = false;
        } else {
          return null;
        }
      }

      parsed = true;
    }
  } catch {
    return null;
  }

  // Treat broken structured output as a failed request. Guessing a default
  // priority from the description alone can silence a hazard warning.
  if (!parsed && (mode === "finder" || /[{}]/.test(content))) return null;

  // Fallback: extract description via regex if JSON parse failed
  if (!parsed || !result.description) {
    const descMatch = content.match(/"description"\s*:\s*"([^"]+)"/);
    if (descMatch) {
      result.description = descMatch[1];
    } else {
      result.description = content
        .replace(/[{}":[\]]/g, "")
        .replace(/text_content|description|hazards|priority|found/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200) || "I'm having trouble seeing right now, one sec.";
    }
  }

  return result;
}
