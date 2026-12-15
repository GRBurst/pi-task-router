# Pinning a child's model: the spawn card is a hint, `set_subagent_model` lands

Status: **fixed 2026-12-15**, `main` at 5c8fe44. §5.1 is settled by reading the code, and the answer is
the placement: it names the session's start member for every card whose kind places local, and it ran
*after* the plan had pinned an explicit model — so the member was replaced, while the effort, read from
the spawn's own `thinkingLevel`, was not. Observations 4 and 5 are that one line. Two corrections to the
framing above: the task card has no `model` or `thinkingLevel` field at all (`CARD_FIELDS`), the router
reads the spawn's own parameters; and nothing dropped `qwen-fast` from a candidate list (§4's ability
hypothesis is overtaken) — the placement never consulted one. The pin now wins over the placement's
member, and §4a's unchecked `localFirst.startMember` is reported at load and kept as written. What
stands: §5.2 remains the operator's settings lever and needs no change here; `localFirst.reviewers.*`
is still unchecked outside E17, which covers `local` only while E17 is on.

An operator asked for every child of a session to run on one local model
(`llama/qwen4-fast`, xhigh). Two mechanisms exist to say that — the `model`
and `thinkingLevel` fields of a spawn task card, and `set_subagent_model` for a
child that is already running. The second one works and is proven below; the
first is read, floor-checked, and then routed around. This issue records what
the router did, in the order it was observed, and what is left to settle.

## 1. What was asked for

A `review` child of the local-first merge gate, on `llama/qwen4-fast` at xhigh.
The operator's settings define that model as the member `qwen-fast`
(`route: "local"`, `tier: "qwen"`, `efforts: ["high", "xhigh"]`,
`cost: 0`), and pin `profiles.mechanical.member` to it
(`~/.pi/agent/task-router/settings.json`, a Home Manager symlink). They set no
`localFirst` key, so `localFirst.reviewers` holds the defaults of
`core/settings.ts:101-108`:

```ts
reviewers: { haiku: "haiku", sonnet: "sonnet", opus: "opus", local: "qwen-local" },
```

## 2. What happened

1. **A spawn with no `model` was placed on a cloud model.** The first review
   child came up on `anthropic/claude-sonnet-5-5@high` while the card left the
   model unset. Nothing in the operator's settings names a reviewer member for a
   review of a standard class, and `localFirst.reviewers` defaults to the cloud
   members, so the gate followed its defaults.
2. **`set_subagent_model` reported success; the operator saw the cloud model
   and killed the child.** Retuning the running child to `llama/qwen4-fast@xhigh`
   returned "retuned 'spec-kind-review' to llama/qwen4-fast@xhigh", but the
   spawn line above still read `anthropic/claude-sonnet-5-5@high` and the child
   was killed before it reported anything. **This is resolved in favour of the
   retune** — see §2a: a later probe proves the retune reaches the child's next
   request. The cloud model the operator saw is the placement of the spawn, not
   the model the child ended up on.
3. **A spawn that names a local model on a high card is refused.** A `lookup`
   card carrying `model: "llama/qwen4-fast"` was rejected with:

   ```text
   model llama/qwen4-fast (qwen) is below the routed level (read 2, T1):
   all t0 criteria hold; minLevel=2 raises read 0; importance=normal
   ```

   So the field is read, and the router compares the model's tier with the
   level the card routes at.
4. **A spawn that names a local model on a low card is accepted, and then
   routed elsewhere.** The same card on kind `mechanical` (routed level 0) was
   accepted with `model: "llama/qwen4-fast"`, `thinkingLevel: "xhigh"`, and the
   child came up on `llama/qwen4-deep@xhigh` — the member `qwen-local`, not
   `qwen-fast`, and not the model the card named. The thinking level stuck; the
   model did not. The prompt promises the opposite of what happened here
   (`core/prompt.ts:47`, to the orchestrator: "an explicit model waits for its
   own slot and is never replaced by another"); §5 asks which of the two is
   meant.
5. **The member spelling and the profile pin do not help either.** A `mechanical`
   card with `model: "qwen-fast"` (the member name) also came up on
   `llama/qwen4-deep@xhigh`, and so did one with no `model` at all — even though
   the settings pin `profiles.mechanical.member` to `qwen-fast`:

   ```json
   {"models": {
      "qwen-fast": {"model": "llama/qwen4-fast", "tier": "qwen", "route": "local",
                     "abilities": {"read": 0, "write": 0}, "efforts": ["high", "xhigh"],
                     "health": "http://<lan-host>:11545", "slots": 1, "order": 1, "cost": 0,
                     "contextWindow": 262144},
      "qwen-local": {"model": "llama/qwen4-deep", "health": "http://<lan-host>:11545"}},
    "profiles": {"mechanical": {"member": "qwen-fast"}}, …}
   ```

   Three spellings — none, the provider model, the member name — all resolved to
   the same member. The last child confirms it from inside: its session file
   holds exactly one `model_change`, `llama`/`qwen4-deep`, and its assistant
   entries carry the same model. The router reads this file (the default member of
   `core/settings.ts:38-52` is `llama/qwen3.8`, not `qwen4-deep`, so `qwen-local`
   can only come from here), so the placement is not a failure to read it.

Read together: the card's field is a hint the router resolves against its own
members within the tier the card allows. It is neither a hard floor (3) nor a
pin (4). The thinking level stuck in both attempts; the model did not.

## 2a. `set_subagent_model` does reach the child

A probe child spawned without a model (routed to `llama/qwen4-deep@xhigh`),
retuned to `llama/qwen4-fast@xhigh` while its first request was in flight, and
then asked to read its own session file, reported:

```text
L2  model_change          18:33:00.229Z  provider llama, modelId qwen4-deep
L8  model_change          18:33:37.081Z  provider llama, modelId qwen4-fast   <- last
assistant messages .model: qwen4-deep (18:34:19), qwen4-fast (18:34:27), qwen4-fast (18:34:29)
PI_MODEL=qwen4-fast  PI_PROVIDER=llama  PI_REASONING_LEVEL=xhigh
```

So the retune is written to the session, the in-flight request keeps the old
model, and every request after it is served by the new one. A child can be
steered; it just cannot be steered by the card that spawns it.

## 3. Why this matters here

The merge gate's reviewer is exactly the child an operator wants to steer, and
the gate is where a local-first session spends its cloud budget. The reviewer
member the gate picks is `localFirst.reviewers`
(`core/local/overseer.ts:199`, `reviewerMember(s, r) = s.localFirst.reviewers[r
=== "qwen" ? "local" : r]`, with the drop order Opus → Sonnet → Haiku at
`:145-149`); the class a review falls in decides which of those keys is read
(`docs/task-router.md`, "Classes and reviewers (local-first)"). The policy file
`.pi/task-router-policy.json` carries only globs and `componentDepth` — no
reviewer key — so settings are the only lever.

## 4. What is not established

- **Which path placed the child.** The tools and the policy are this
  repository's: `start_branch` (`core/local/branchtool.ts:151`),
  `request_merge` (`core/local/merge.ts:976`), and the spawn policy that places
  a child and records the member and model it chose (`core/policy.ts:222`) and
  rejects an explicit model that has no candidate (`:232`); the explicit model's
  floor is `core/explicit.ts:19`. `spawn_subagent` and `set_subagent_model` are
  the actor's, and the router's slot accounting knows about a child the latter
  moved (`core/policy.ts:138`). What is not established is which path chose the
  member in observations 4 and 5: the card named a model, the spawn was
  accepted, and the child ran elsewhere.
- **Why `qwen-fast` is never chosen.** Observation 5 kept the requested
  provider (`llama`) and the requested thinking level, so this is member
  selection, not a discard. The obvious candidate is ability: `qwen-fast` is
  declared with `abilities: {"read": 0, "write": 0}`, and a `mechanical` card
  carries `tools: "all"` (`core/settings.ts:22`), so the member may fail the
  card's ability and lose the candidate list (`contextFit`, D6). `qwen-local`
  declares no abilities at all and inherits the default member's. Nothing here
  proves it; the candidate list is built in `core/policy.ts`, and no record says
  which rule dropped `qwen-fast`.

## 4a. Where `qwen4-deep` comes from, and the lever

`localFirst.startMember` defaults to `"qwen-local"` (`core/settings.ts:101-108`),
and in the operator's settings that member's model is `llama/qwen4-deep`. Every
local child of this session started there, whatever the card asked for. The
reviewer the gate reads is a different key: `localFirst.reviewers`, whose `local`
entry is also `"qwen-local"` by default and is consulted only when the review's
class is `qwen` (E17), which is off unless `experiments.factors` says otherwise.
So a gate review today goes to Opus or Sonnet, not to a local member.

The session files settle what ran. The review child spawned on
`claude-sonnet-5-5` and, after a retune, wrote 36 of its 37 assistant messages
on `qwen4-fast` — the review on this branch is qwen4-fast's. Children of an
earlier session ran 43 messages on `qwen4-deep` after a retune from Opus, so the
member does serve real work; no review by it is on record, and nothing here says
one would be any good.

To put `qwen-fast` in both places, the settings need:

```json
"localFirst": { "startMember": "qwen-fast", "reviewers": { "local": "qwen-fast" } }
```

Those keys name *members* — entries of `settings.models` — not provider model
ids, and nothing checks that: a settings file carrying
`"startMember": "llama/qwen4-fast"` loads with `problems: []` and is kept, so it
would silently name a member that does not exist (`settings.models[member]` is
undefined, the child has no model to run on). The member names track roles, not
models: `qwen-fast` is `llama/qwen4-fast`, `qwen-local` is `llama/qwen4-deep`.

Applied on 2026-12-14 by replacing the store symlink at
`~/.pi/agent/task-router/settings.json` with a real file (the original kept as
`settings.json.hm-orig`); the package's own loader accepts it with no problems.
Two limits: the router loads settings once per session
(`packages/task-router/index.ts:14`), so a session started before the change
keeps the old ones — a probe spawned after it still came up on `qwen4-deep`;
and the next `home-manager switch` restores the symlink, so the change belongs
in the system configuration too.

## 5. What would settle it

1. What `core/prompt.ts:47` promises — "an explicit model waits for its own
   slot and is never replaced by another" — against observation 4, where an
   explicit model was replaced by another. Either the sentence is about the slot
   reservation only, or the placement drops the card's model; the code that
   decides is `core/policy.ts`'s.
2. The operator's `localFirst.reviewers` pointing at a local member
   (`local: "qwen-fast"`, and the class keys they want local), which is the
   documented lever and needs no change in behaviour.

Until 1 is settled, the working recipe for an operator who wants a specific
model on a specific child is: spawn without a model, then `set_subagent_model`
immediately, and read the child's session file to confirm — the retune lands on
the child's next request, not the one in flight. For the merge gate's reviewer,
who is spawned by the gate and cannot be retuned by hand, the settings are the
only lever.
