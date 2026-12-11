// qf (router 0.9.0) P-E0b (spec §3, review M2): a kind's preferred member changes only the planned local member of an E0 v2 spawn,
// never its experiment: on paths A (drawn as-used), C (a root drawn cloud-only) and S (a later spawn of a chain drawn cloud-only) the
// spawn line's `arms`, `triggered`, `localUp` and the chain level are the same with and without `profiles.mechanical.member`;
// `planned` may move from qwen-local to qwen-fast. The condition: the preferred member and the one it displaces have the same
// up-state (one `health` URL, no `dailyCap` or `blocks` on either). A `dailyCap` on fast breaks it (the second test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { assign } from "../core/strategy/arms.ts";
import type { Card } from "../core/types.ts";
import { T0_ALL, card, harness, provideSkills } from "./harness.ts";
import { seeded } from "./rand.ts";
import { OWNER_FAST } from "./fast.ts";

type Entry = { type: string; data: unknown };
type Line = Record<string, any>;
const SKILLS = ["tdd-implementation-planner", "systematic-debugging", "code-reviewer"];
const WITHOUT = { ...OWNER_FAST, profiles: {} };
const FAST_CAPPED = (o: typeof OWNER_FAST | typeof WITHOUT) => ({ ...o, models: { ...o.models, "qwen-fast": { ...o.models["qwen-fast"], dailyCap: 0 } } });

/** An E0 v2 main session `id` at share `s` over `settings`, its skills provided (as lf-e0v2.test.ts's `v2`). */
function session(id: string, s: number, settings: object, health: number) {
  const h = harness({ settings: { ...settings, experiments: { cloudOnlyShare: s } } as never, routerVersion: "0.5.0", health: { health, slots: 200 } });
  const branch = () => h.f.entries.map((e: Entry) => ({ type: "custom", customType: e.type, data: e.data }));
  h.f.fire("session_start", { reason: "startup" }, { hasUI: true, ui: { notify: () => undefined, setStatus: () => undefined },
    model: { provider: "anthropic", id: "claude-opus-5-5" }, sessionManager: { getSessionId: () => id, getBranch: branch } });
  provideSkills(h, SKILLS);
  return h;
}
/** Mechanical and implement cards (t0 misses, triggers, files vary); every third re-spawns the one before (path S on a cloud-only chain). */
const cards = (n: number, seed: number): Card[] => {
  const rnd = seeded(seed);
  return Array.from({ length: n }, (_, i) => card({
    kind: rnd(3) ? "mechanical" : "implement", t0: Object.fromEntries(Object.keys(T0_ALL).map((k) => [k, rnd(8) > 0])) as Card["t0"],
    t2: rnd(6) ? [] : ["security"], files: Array.from({ length: 1 + rnd(3) }, (_, j) => `src/f${i}-${j}.ts`),
    ...(i % 3 === 2 && { attemptOf: `p${i - 1}` }),
  }));
};
/** The spawn sequence `cs` in one session: each spawn's line (its spawn line, else its refuse line). */
async function run(id: string, settings: object, health: number, cs: Card[]) {
  const h = session(id, 0.5, settings, health), lines: (Line | undefined)[] = [];
  for (const [i, c] of cs.entries()) {
    const name = `p${i}`, r = (await h.a.spawn({ name, task: c })) as Record<string, unknown>;
    if (!("reject" in r)) h.a.emit({ type: "spawn", name, by: "main", parent: "main", childSessionId: `s-${name}`, ts: 1 });
    lines.push(h.lines().find((l: Line) => (l.event === "spawn" || l.event === "refuse") && l.taskId === name));
    h.clock.t += 61_000; // the slot's reservation ends; nothing is listed
  }
  return { lines, x: h.router.arms.snapshot()! };
}
const levelOf = (l: Line | undefined) => ((l?.arms ?? []) as string[]).find((a) => a.startsWith("E0b="))?.slice(4);
const INV = ["event", "arms", "triggered", "localUp"];
const pick = (l: Line | undefined) => Object.fromEntries(INV.filter((k) => l && k in l).map((k) => [k, l![k]]));

test("P-E0b: paths A, C, S carry the same arms, triggered, localUp and chain level with and without mechanical's preference", async () => {
  const cs = cards(240, 4242), seen = { A: 0, C: 0, S: 0, moved: 0 };
  for (const health of [200, 0]) {
    const id = `s-e0b-${health}`, pref = await run(id, OWNER_FAST, health, cs), none = await run(id, WITHOUT, health, cs);
    const cloud = new Set<number>(); // the chains drawn cloud-only (path S for their re-spawns)
    for (const [i, c] of cs.entries()) {
      const p = pref.lines[i], n = none.lines[i], tag = `health ${health}, p${i} (${c.kind})`;
      assert.ok(p && n, `${tag}: both logged`);
      assert.deepEqual(pick(p), pick(n), `${tag}: the arm and the counterfactual`);
      assert.equal(levelOf(p), levelOf(n), `${tag}: the chain level`);
      // the unit's draw is the session's, not the settings' (the chain root of a re-spawn is the spawn it re-spawns)
      const root = c.attemptOf !== undefined ? `p${i - 1}` : `p${i}`;
      if (c.attemptOf === undefined) assert.equal(assign(pref.x, "E0b", `${id}:${root}`), assign(none.x, "E0b", `${id}:${root}`), tag);
      if (p.planned !== n.planned) {
        assert.deepEqual([n.planned, p.planned, c.kind], ["qwen-local", "qwen-fast", "mechanical"], `${tag}: only planned moves, to the preferred member`);
        seen.moved++;
      }
      const level = levelOf(p);
      if (level === "cloud-only") {
        if (c.attemptOf !== undefined && cloud.has(i - 1)) seen.S++;
        else seen.C++;
        cloud.add(i);
      } else if (level === "as-used") seen.A++;
    }
  }
  assert.ok(seen.A > 20 && seen.C > 20 && seen.S > 10 && seen.moved > 50, JSON.stringify(seen));
});

// The condition of P-E0b, documented by its violation: a `dailyCap` on fast alone gives the preferred member another up-state than
// deep, so a mechanical root planned on fast is not triggered where the same root planned on deep was (roots only: a re-spawn
// escalates from where its predecessor ran, which the cap moves too).
test("P-E0b condition: a dailyCap on the preferred member (fast capped, deep up) changes a root's triggered and localUp", async () => {
  const cs = cards(60, 4343).map(({ attemptOf: _, ...c }) => c), pref = await run("s-e0b-cap", FAST_CAPPED(OWNER_FAST), 200, cs);
  const none = await run("s-e0b-cap", FAST_CAPPED(WITHOUT), 200, cs);
  const differ = cs.flatMap((_, i) => (JSON.stringify(pick(pref.lines[i])) === JSON.stringify(pick(none.lines[i])) ? [] : [i]));
  assert.ok(differ.length > 5, `spawns whose arm or counterfactual differ: ${differ.length}`);
  for (const i of differ) {
    const p = pref.lines[i]!, n = none.lines[i]!;
    assert.deepEqual([p.planned, p.localUp, p.triggered], ["qwen-fast", false, false], `p${i}: planned on the capped fast member`);
    assert.deepEqual([n.planned, n.localUp, n.triggered], ["qwen-local", true, true], `p${i}: planned on deep, up`);
  }
});
