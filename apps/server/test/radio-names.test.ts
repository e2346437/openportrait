import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Radios with the same name form one group for the whole document, so two groups with the same
// literal name on screen together (for example the gallery Settings tab and the Sharing options
// dialog) un-check each other and the chosen option never shows. Give shared option lists a
// useId()-based name instead of a literal.
const WEB_SRC = path.resolve(__dirname, "../../web/src");
// Literal names reused across files that are never on screen together (separate settings pages).
const SEPARATE_PAGES = new Set(["mode"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("radio group names", () => {
  it("does not reuse a literal radio name in more than one file", () => {
    const seen = new Map<string, Set<string>>();
    for (const f of files(WEB_SRC)) {
      for (const m of readFileSync(f, "utf8").matchAll(/type="radio"\s+name="([^"]+)"/g)) {
        (seen.get(m[1]!) ?? seen.set(m[1]!, new Set()).get(m[1]!)!).add(path.relative(WEB_SRC, f));
      }
    }
    const clashes = [...seen].filter(([name, set]) => set.size > 1 && !SEPARATE_PAGES.has(name)).map(([name, set]) => `${name}: ${[...set].join(", ")}`);
    expect(clashes).toEqual([]);
  });
});
