// Local-first plan LF3.T1 (spec NR-6, design §5.9, D60): the strategy parts sit behind one seam. The mechanism reaches
// them only through `Strategy` (`core/strategy/types.ts`), composed once in `local-first.ts`; `arms.ts` is the registry
// and `assign`. A strategy file imports nothing outside `core/strategy/` but `node:crypto` and `../types.ts` (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localFirst } from "../core/strategy/local-first.ts";
import { defaults } from "../core/settings.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STRATEGY = "core/strategy";
/** Production sources: the package's `.ts` files outside `test/` (a test reaches a part directly to unit-test it). */
const sources = (dir = ROOT): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = join(dir, d.name);
  if (d.isDirectory()) return d.name === "test" || d.name === "node_modules" ? [] : sources(p);
  return d.name.endsWith(".ts") ? [relative(ROOT, p)] : [];
});
/** Every module a file names (static, bare and dynamic imports); relative ones resolved against the file. */
const importsOf = (file: string): string[] => {
  const src = readFileSync(join(ROOT, file), "utf8");
  const specs = [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]!);
  return specs.map((s) => (s.startsWith(".") ? relative(ROOT, resolve(ROOT, dirname(file), s)) : s));
};
const PARTS = ["breaker", "child", "classify", "context", "ladder", "points", "quota", "reviewer", "sessionTier", "tierBudget", "tierOfLines", "treeCaps"];

test("NR-6 imports", () => {
  const files = sources();
  assert.ok(files.includes(`${STRATEGY}/types.ts`) && files.includes(`${STRATEGY}/local-first.ts`), "the seam's two files exist");
  const open = new Set(["types.ts", "local-first.ts", "arms.ts"].map((f) => `${STRATEGY}/${f}`));
  const bad: string[] = [];
  for (const f of files) {
    const inside = f.startsWith(`${STRATEGY}/`);
    for (const i of importsOf(f)) {
      if (!inside && i.startsWith(`${STRATEGY}/`) && !open.has(i)) bad.push(`${f} imports ${i}`);
      if (inside && !i.startsWith(`${STRATEGY}/`) && i !== "node:crypto" && i !== "core/types.ts") bad.push(`${f} imports ${i}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("NR-6 one composition: localFirst(settings) is a Strategy with every part", () => {
  const s = localFirst(defaults()) as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(s).sort(), PARTS);
  for (const p of PARTS) assert.equal(typeof s[p], "function", p);
});

test("the mechanism reads the tree caps with the session's arms (review lf56 nit: E6/E15 draw them)", () => {
  // the split's caps and the budgets line must agree once a factor draws the caps: never `treeCaps({})`
  const bad = sources().filter((f) => !f.startsWith(`${STRATEGY}/`) && /treeCaps\(\s*\{\s*\}\s*\)/.test(readFileSync(join(ROOT, f), "utf8")));
  assert.deepEqual(bad, []);
});

// LF19 (spec RET-1 f, D59): no code path keys on the legacy `isLocal(settings)`; the session's profile decides. A call of
// `componentOn(s, c)` or `activeSet(s)` without its `local` argument takes the default `local = isLocal(s)`, so it is flagged too
// (LF3 review, open decision 2). The scanned files grow with LF19.T6a–T6c.
const RET1_FILES = ["core/shell.ts", "core/policy.ts", "core/local/install.ts", "core/local/settings.ts"];
/** The calls of `name` in `src` with their top-level argument count (comments stripped; `name` not part of a longer name). */
const callsOf = (src: string, name: string): { at: number; args: number }[] => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, (c) => " ".repeat(c.length));
  const out: { at: number; args: number }[] = [];
  for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${name}\\(`, "g"))) {
    let depth = 0, commas = 0, empty = true, i = m.index! + name.length;
    for (; i < code.length; i++) {
      const ch = code[i]!;
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch) && --depth === 0) break;
      else if (ch === "," && depth === 1) commas++;
      else if (depth === 1 && !/\s/.test(ch)) empty = false;
    }
    out.push({ at: code.slice(0, m.index).split("\n").length, args: empty ? 0 : commas + 1 });
  }
  return out;
};
const legacyReads = (file: string): string[] => {
  const src = readFileSync(join(ROOT, file), "utf8");
  return [...callsOf(src, "isLocal").map((c) => `${file}:${c.at} isLocal(`),
    ...callsOf(src, "componentOn").filter((c) => c.args < 3).map((c) => `${file}:${c.at} componentOn( without local`),
    ...callsOf(src, "activeSet").filter((c) => c.args < 2).map((c) => `${file}:${c.at} activeSet( without local`)];
};

test("RET-1 no isLocal", () => {
  // the scanner itself: a call, a defaulted call, a full call, a longer name and a comment
  const probe = "isLocal(s); componentOn(s, \"hints\"); componentOn(s, c, f(a, b)); activeSet(s, true); xisLocal(s); // isLocal(s)";
  assert.deepEqual([callsOf(probe, "isLocal").length, callsOf(probe, "componentOn").map((c) => c.args), callsOf(probe, "activeSet").map((c) => c.args)], [1, [2, 3], [2]]);
  assert.deepEqual(RET1_FILES.flatMap(legacyReads), []);
  // LF19.T6c: `isLocal` is gone from core/ (no export, no read); `componentOn` and `activeSet` take `local` everywhere
  assert.deepEqual(sources().filter((f) => /(?<![\w$])isLocal(?![\w$])/.test(readFileSync(join(ROOT, f), "utf8"))), []);
  assert.deepEqual(sources().flatMap(legacyReads), []);
});
