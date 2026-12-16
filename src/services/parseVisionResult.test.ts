import { expect, it } from "vitest";
import { parseVisionResult } from "../../supabase/functions/analyze-image/parseVisionResult";

it.each([
  '{"found":true}',
  'Unable to analyze the scene',
  '{"description":"Keys on desk"}',
  '{"description":"Keys on desk","found":"unknown"}',
  '{"description":"Keys on desk","found":trueish',
  '{"description":"Keys on desk",',
])("rejects an unreliable Finder answer %s", (content) => {
  expect(parseVisionResult(content, "finder")).toBeNull();
});

it.each([
  [true, true],
  [false, false],
  ["true", true],
  ["false", false],
])("normalizes an explicit Finder answer %j", (found, expected) => {
  const content = JSON.stringify({ description: "Desk", found });
  expect(parseVisionResult(content, "finder")?.found).toBe(expected);
});

it("keeps plain text fallback for general narration", () => {
  expect(parseVisionResult("A desk.", "general")?.description).toBe("A desk.");
});

it("rejects truncated JSON instead of downgrading a priority 9 warning", () => {
  const content = JSON.stringify({ description: "Smoke ahead", hazards: ["smoke"], priority: 9 });
  expect(parseVisionResult(content, "general")?.priority).toBe(9);
  expect(parseVisionResult(content.slice(0, -1), "general")).toBeNull();
});
