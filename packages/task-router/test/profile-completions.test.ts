// `/profile`'s picker (spec §3 single source of truth, §7): one enum over the repo's own routing profiles, so the picker and
// the command can never drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ROUTING_PROFILES } from "../core/outcome.ts";
import { PROFILE_USAGE } from "../core/profile.ts";
import { harness } from "./harness.ts";

/** What pi's picker consumes (spec §2.2). */
type Item = { value: string; label: string; description?: string };
/** fake-pi's `Command` type predates the hook, and the fake sits outside this package's contract, so the test reads the
 *  hook through its own accessor rather than widening the shared fake. */
const picker = (c: unknown) =>
  (c as { getArgumentCompletions?: (prefix: string) => Item[] | null } | undefined)?.getArgumentCompletions;

const h = harness();
const c = h.f.commands.get("profile");
assert.ok(picker(c), "pi-task-router: /profile is registered with a completer");
const complete = (prefix: string) => picker(c)!(prefix);
const values = (items: { value: string }[] | null) => items?.map((i) => i.value) ?? null;

test("§7.1 and §7.3: an empty or whitespace-only prefix offers every profile, in declaration order", () => {
  for (const p of ["", "   "]) {
    assert.deepEqual(values(complete(p)), [...ROUTING_PROFILES], `pi-task-router: "${p}" offers the profiles as declared`);
  }
});

test("§7.2: matching is case-insensitive on a prefix, and an unknown partial is null", () => {
  assert.deepEqual(values(complete("local")), ["local-first"]);
  assert.deepEqual(values(complete("LOCAL-")), ["local-first"]);
  assert.equal(complete("first"), null, "pi-task-router: prefix mode, so the tail of a profile matches nothing");
  assert.equal(complete("zzz"), null);
});

test("§4.4: a committed profile leaves the enum nothing to offer", () => {
  assert.equal(complete("cloud-first "), null);
  assert.equal(complete("local-first x"), null);
});

// Review F4: profileCommand still compares its own string literals, so nothing but a test keeps the two in step. Every
// value the picker offers is fed to the handler here; one the handler rejects would answer with its usage instead.
test("§3: every value the picker offers is accepted by the /profile handler", () => {
  const notes: string[] = [];
  const ctx = { hasUI: true, ui: { notify: (t: string) => notes.push(t) }, sessionManager: { getBranch: () => [] } };
  for (const v of values(complete("")) ?? []) {
    notes.length = 0;
    h.f.commands.get("profile")!.handler(v, ctx);
    assert.ok(!notes.includes(PROFILE_USAGE), `pi-task-router: /profile ${v} must not be answered with the usage`);
  }
});
