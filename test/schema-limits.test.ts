import { describe, expect, it } from "vitest";
import { COACH_OUTPUT_SCHEMA, parseCoachOutput } from "../src/lib/coach/schema";

// The Claude API rejects a structured-output schema past these limits with a 400, on every model, so every
// turn would fail. Limits for Claude 5.5 models:
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules#schema-complexity-limits
const MAX_UNION_PARAMS = 16;
const MAX_OPTIONAL_PARAMS = 24;
const UNSUPPORTED = ["oneOf", "not", "minimum", "maximum", "multipleOf", "maxItems", "exclusiveMinimum", "exclusiveMaximum"];

type Node = Record<string, unknown>;

function walk(node: unknown, path: string, visit: (n: Node, path: string) => void) {
  if (!node || typeof node !== "object") return;
  const n = node as Node;
  visit(n, path);
  if (n.properties) for (const [k, v] of Object.entries(n.properties as Node)) walk(v, `${path}.${k}`, visit);
  if (n.items) walk(n.items, `${path}[]`, visit);
  if (Array.isArray(n.anyOf)) n.anyOf.forEach((s) => walk(s, path, visit));
}

describe("coach output schema", () => {
  it("stays within the API's structured-output limits", () => {
    const unions: string[] = [];
    const optional: string[] = [];
    const unsupported: string[] = [];
    walk(COACH_OUTPUT_SCHEMA, "$", (n, path) => {
      if (Array.isArray(n.anyOf) || Array.isArray(n.type)) unions.push(path);
      if (n.properties) {
        const req = new Set((n.required as string[]) ?? []);
        for (const k of Object.keys(n.properties as Node)) if (!req.has(k)) optional.push(`${path}.${k}`);
        if (n.additionalProperties !== false) unsupported.push(`${path}: additionalProperties must be false`);
      }
      for (const k of UNSUPPORTED) if (k in n) unsupported.push(`${path}: ${k}`);
      if (n.anyOf && (n.type || n.properties)) unsupported.push(`${path}: anyOf beside type/properties`);
    });
    expect(unions.length, `union-typed fields: ${unions.join(", ")}`).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    expect(optional.length, `optional fields: ${optional.join(", ")}`).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    expect(unsupported).toEqual([]);
  });

  it("reads 'not set' agreement values as null", () => {
    const out = parseCoachOutput(JSON.stringify({
      messages: ["היי"],
      agreements: [{
        action: "create", id: 0, kind: "at_time", consent: "explicit", time: "12:00", days: [], date: "", meal: "none",
        silent_hours: 0, label: "חלון האכילה נפתח", purpose: "Eating window opens", fallback_text: "חלון האכילה נפתח 🙂",
        template: "agreed_reminder", template_param: "חלון האכילה נפתח", pause_days: 0,
      }],
    }));
    expect(out.agreements[0]).toMatchObject({
      id: null, kind: "at_time", time: "12:00", days: [], date: null, meal: null, silent_hours: null, pause_days: null,
      template: "agreed_reminder",
    });
  });
});
