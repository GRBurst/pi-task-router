// Local-first plan LF10.T2 (spec LOC-8, NR-5; design §5.7 "Verification without live tests"): liveness, build, the chat template's
// thinking end tag and the slots from llama-server's `/health`, `/props`, `/slots`, through the injected `fetch` only, read once per
// path per session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServing, type ServingFetch } from "../core/local/serving.ts";

const URL0 = "http://localhost:8080";
/** llama-server's answers (its README): `/props` `build_info` "b<build>-<commit>", the model's Jinja template; `/slots` one per slot. */
const PROPS = { build_info: "b10964-b29c606", chat_template: "{%- if m.reasoning %}<think>\n{{ m.reasoning }}\n</think>\n{%- endif %}", total_slots: 1 };
const SLOTS = [{ id: 0, is_processing: false }];
type Answer = { status: number; body?: unknown } | Error;
const fake = (answers: Record<string, Answer>) => {
  const calls: string[] = [];
  const fetch: ServingFetch = async (url) => {
    calls.push(url);
    const a = answers[url.slice(URL0.length)] ?? { status: 404 };
    if (a instanceof Error) throw a;
    return { status: a.status, json: async () => (a.body === undefined ? JSON.parse("not json") : a.body) };
  };
  return { fetch, calls };
};
const UP = { "/health": { status: 200, body: { status: "ok" } }, "/props": { status: 200, body: PROPS }, "/slots": { status: 200, body: SLOTS } };

test("LOC-8 the facts from /health, /props and /slots, one fetch per path per session", async () => {
  const f = fake(UP);
  const s = createServing({ fetch: f.fetch, url: URL0 });
  assert.deepEqual(await s.facts(), { live: true, build: 10964, templateEndTag: "</think>", slots: 1 });
  assert.deepEqual(await s.facts(), { live: true, build: 10964, templateEndTag: "</think>", slots: 1 });
  assert.deepEqual(f.calls.sort(), [`${URL0}/health`, `${URL0}/props`, `${URL0}/slots`], "each path once");
  // a new session reads again, once per path
  s.reset();
  await Promise.all([s.facts(), s.facts()]);
  assert.equal(f.calls.length, 6);
});

test("LOC-8 a read that got no answer (refused, timed out) is read again at the next facts; an answer, an error status too, is kept (rv-lf12 M4)", async () => {
  let up = false;
  const calls: string[] = [];
  const fetch: ServingFetch = async (url) => {
    calls.push(url);
    if (!up) throw new Error("ECONNREFUSED");
    return { status: 200, json: async () => (url.endsWith("/props") ? PROPS : url.endsWith("/slots") ? SLOTS : {}) };
  };
  const s = createServing({ fetch, url: URL0 });
  assert.deepEqual(await s.facts(), { live: false });
  up = true;
  assert.deepEqual(await s.facts(), { live: true, build: 10964, templateEndTag: "</think>", slots: 1 }, "the server came up since: it is read again");
  assert.equal(calls.length, 6);
  await s.facts();
  assert.equal(calls.length, 6, "the answers are kept");
  const f = fake({ ...UP, "/props": { status: 503 } });
  const t = createServing({ fetch: f.fetch, url: URL0 });
  await t.facts();
  await t.facts();
  assert.equal(f.calls.filter((c) => c.endsWith("/props")).length, 1, "a server that answered an error has answered");
});

test("LOC-8 what a server does not say stays absent", async () => {
  const read = (answers: Record<string, Answer>) => createServing({ fetch: fake(answers).fetch, url: URL0 }).facts();
  // down: the health check fails; nothing else known
  assert.deepEqual(await read({ "/health": new Error("ECONNREFUSED"), "/props": new Error("ECONNREFUSED"), "/slots": new Error("ECONNREFUSED") }),
    { live: false });
  assert.deepEqual(await read({ ...UP, "/health": { status: 503, body: { error: "loading model" } } }),
    { live: false, build: 10964, templateEndTag: "</think>", slots: 1 }, "loading: not live");
  // no thinking end tag (a specialised template), a build without its number, slots off (`--no-slots`: 501)
  assert.deepEqual(await read({ ...UP, "/props": { status: 200, body: { build_info: "unknown", chat_template: "{{ messages }}" } }, "/slots": { status: 501, body: {} } }),
    { live: true });
  // malformed bodies: no JSON, wrong types
  assert.deepEqual(await read({ ...UP, "/props": { status: 200 }, "/slots": { status: 200, body: { slots: 1 } } }), { live: true });
  assert.deepEqual(await read({ ...UP, "/props": { status: 200, body: { build_info: 10964, chat_template: ["</think>"] } } }), { live: true, slots: 1 });
});

test("NR-5 no fetch without injection", async () => {
  const real = globalThis.fetch;
  let used = 0;
  globalThis.fetch = (() => { used++; throw new Error("live network"); }) as typeof fetch;
  try {
    const s = createServing({ url: URL0 });
    assert.equal(await s.facts(), "unknown");
    s.reset();
    assert.equal(await s.facts(), "unknown");
    assert.equal(used, 0, "globalThis.fetch never called");
  } finally {
    globalThis.fetch = real;
  }
});
