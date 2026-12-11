// Local mode L1.T4 (design §2.2 item 1, LD1, AC-R2): in local mode the main session's effort is no importance source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EFFORTS } from "../core/members.ts";
import type { Card } from "../core/types.ts";
import { accepted, card, harness } from "./harness.ts";
import { OWNER_FAST, REASON } from "./fast.ts";

/** A caller at xhigh (the fake caller is typed at its own "high"). */
const XHIGH = { thinkingLevel: "xhigh" } as never;
const spawnLine = (h: ReturnType<typeof harness>, name: string) => {
  h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
  return h.lines().find((l) => l.event === "spawn" && l.taskId === name)!;
};

test("AC-R2: local mode, a caller at xhigh, a write-0 card without importance → normal, one leg on qwen-local", async () => {
  const h = harness({ settings: { mode: "local" } });
  const r = accepted(await h.a.spawn({ name: "c1", task: card() }, XHIGH)) as any;
  assert.equal(r.meta.importance, "normal");
  assert.equal(r.model, "llama/qwen3.8");
  assert.ok(!r.briefAppend.includes("Review required"), r.briefAppend);
  const l = spawnLine(h, "c1");
  assert.equal(l.importance, "normal");
  assert.ok(!("reviewTier" in l), JSON.stringify(l));
});

test("AC-R2 default mode stays high", async () => {
  const h = harness();
  const r = accepted(await h.a.spawn({ name: "c1", task: card() }, XHIGH)) as any;
  assert.equal(r.meta.importance, "high");
  assert.equal(r.model, "llama/qwen3.8");
  assert.ok(r.briefAppend.includes("Review required"));
  assert.equal(spawnLine(h, "c1").reviewTier, "T1");
});

test("local mode: for every caller effort the importance equals the importance without one; the other sources still count", async () => {
  const importance = async (task: Card, c: Record<string, unknown>) =>
    ((accepted(await harness({ settings: { mode: "local", pathRules: [{ glob: "src/auth/**", level: "critical" }] } }).a.spawn({ name: "c1", task }, c))) as any).meta.importance;
  const cases: [Card, Record<string, unknown>, string][] = [
    [card(), {}, "normal"],
    [card({ importance: "high" }), {}, "high"],
    [card(), { policyMeta: { importance: "high" } }, "high"],
    [card({ files: ["src/auth/a.ts"] }), {}, "critical"],
  ];
  for (const [task, extra, want] of cases) {
    const base = await importance(task, { ...extra, thinkingLevel: undefined });
    assert.equal(base, want, JSON.stringify([task, extra]));
    for (const e of EFFORTS) assert.equal(await importance(task, { ...extra, thinkingLevel: e }), base, `${e} ${JSON.stringify([task.importance, task.files, extra])}`);
  }
});

// qf MP-4, P-lf (router 0.9.0): a local-first session ignores `profiles.<kind>.member`: a locally placed kind runs on the start member
// and a cloud-placed one is planned without the preference (no `preferred`, the fast member not first, no reason); both equal the
// same spawn without the setting.
test("P-lf: a local-first session plans, places and logs a mechanical card the same with and without profiles.mechanical.member", async () => {
  for (const placement of ["local", "cloud"] as const) {
    const run = async (member: boolean) => {
      const settings = { ...OWNER_FAST, mode: "local", profiles: { mechanical: { ...(member && { member: "qwen-fast" }), localFirst: { placement } } } };
      const h = harness({ settings: settings as never });
      assert.equal(h.router.settings.profiles.mechanical?.member, member ? "qwen-fast" : undefined, "the setting is valid");
      const r = accepted(await h.a.spawn({ name: "c1", task: card({ kind: "mechanical" }) }, XHIGH)) as any;
      return { model: r.model, effort: r.thinkingLevel, line: spawnLine(h, "c1") };
    };
    const on = await run(true), off = await run(false);
    assert.ok(!on.line.reasons.includes(REASON), `${placement}: ${JSON.stringify(on.line.reasons)}`);
    assert.ok(!("preferred" in on.line), placement);
    assert.deepEqual(on, off, placement);
    assert.equal(on.model, "local/deep", placement); // the start member, or deep first among the cost-0 members
  }
});
