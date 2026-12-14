# pi-task-router

Routes the [pi](https://github.com/earendil-works/pi) coding agent's subagent
spawns by task card. A spawn names the ability and level it needs; the router
runs it on the cheapest member that has them (a local model, a free-cloud
model, Haiku, Sonnet, …), waits a bounded time for a busy pool, moves a child
off a failing provider, escalates a re-spawn one level, and logs spawns, moves
and verdicts to an outcome log. `/force` fixes the model for the next spawns.

Each session runs under a routing profile: `cloud-first` (the default, the
routing above) or `local-first` (a local coordinator with local children; it
needs an actor with the spawn policy API 3, or `settings.localFirst.experimental = true` for a degraded preview;
its local components are hints, an Opus overseer, worktree branches, a merge
gate and plans). The module option `programs.piTaskRouter.profile` sets the
start, `/profile` switches it in a session. It is not the card-kind `profiles.<kind>`, which
gain `localFirst.placement`.

A Home Manager module (`programs.piTaskRouter`) and a pi package. Extracted
from [pi-economics](https://github.com/GRBurst/pi-economics) at `3d0f2e1`,
with its history.

Every option, its default and its effect, the routing profiles, the local
components and the scout gate:
[`docs/task-router.md`](docs/task-router.md). The outcome log's format:
[`docs/outcome-log.md`](docs/outcome-log.md). The local-first design (not built):
[`docs/local-first/design.md`](docs/local-first/design.md).

## Use

The module sets options of [pi-setup](https://github.com/GRBurst/pi-setup)'s
module (`programs.pi`): it registers the extension in pi-setup's registry
(`programs.pi.extensions`) and routes through pi-setup's patched
pi-actor-subagents (`programs.pi.actorSubagents`). Add both flakes as inputs
and let them follow your `nixpkgs` and `home-manager`:

```nix
inputs = {
  nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";
  home-manager = {
    url = "github:nix-community/home-manager";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  pi-setup = {
    url = "github:GRBurst/pi-setup";
    inputs.nixpkgs.follows = "nixpkgs";
    inputs.home-manager.follows = "home-manager";
  };
  pi-task-router = {
    url = "github:GRBurst/pi-task-router";
    inputs.nixpkgs.follows = "nixpkgs";
    inputs.home-manager.follows = "home-manager";
    inputs.pi-setup.follows = "pi-setup";
  };
};
```

Import `inputs.pi-setup.homeModules.default` and
`inputs.pi-task-router.homeModules.default` in your Home Manager configuration
(this flake's module does not import pi-setup's), keep pi-setup's
`programs.pi.enable` on (it links the registry into `<agentDir>/extensions`)
and enable the router:

<!-- checked: checks/module-eval/fixtures/readme-example.nix -->
```nix
{
  # pi-setup's patched subagent runner: the router routes through its
  # spawn-policy API.
  programs.pi.actorSubagents.enable = true;
  programs.piTaskRouter = {
    enable = true;
    # Optional: a local model server, with a pi provider named `llama` in
    # your models.json. Without one answering on `health`, the router
    # routes on to the next member.
    settings.models."qwen-local" = {
      model = "llama/qwen3.8";
      health = "http://localhost:11545";
    };
  };
}
```

The router needs the patched actor (an assertion says so; local-first needs its
spawn policy API 3 as well, or `settings.localFirst.experimental = true`). It follows pi-setup's agent directory,
`programs.pi.agentDir` (`.pi/agent` by default): the settings file is
`<agentDir>/task-router/settings.json`, the outcome log
`<agentDir>/task-router/outcomes/YYYY-MM.jsonl`. pi-economics'
`programs.piEconomics.agentDir` is not forwarded to it: keep the two equal.

### Migrating from local mode

The legacy local mode is retired; its components serve local-first sessions.
Breaking: `localMode.enable` now selects `profile = "local-first"` and needs the actor's API 3 (or `settings.localFirst.experimental = true`); `mode: "local"` is deprecated.
The module writes `settings.profile` instead of `settings.mode`; an actor
below API 3 fails its assertion, and so does a `settings.profile` other than
`local-first` beside `localMode.enable`. In the settings file the key `mode`
(`"local"` and `"default"` alike) is read as `profile` (`"local"` →
`local-first`) and reports `mode is deprecated; use profile`: replace it with
`profile`. A former local-mode session now runs as a full local-first session:

- at each start the router sets the main model to `localFirst.startMember`
  (default `qwen-local`) at `xhigh`, unless pi got `--model` or `--models` or
  restores a resumed session's model: a Claude main is switched to the local
  model;
- cards are placed local or cloud by their kind
  (`profiles.<kind>.localFirst.placement`);
- the main gets the coordinator section instead of `## Local mode`, and
  `start_branch` needs an `estimate` (each branch is a node of the work tree);
- the merge gate refuses no size, the Opus session budget does not apply, a
  steer review runs only as an experiment arm (E11), and a rejected branch goes
  through its review rounds and the ladder instead of the gate fixer;
- the status line reads `local-first` (no `local (main: …)`).

The details: `docs/task-router.md` (Routing profiles, Local components).

## Without Nix

The repository is also a pi package with one extension, the router:

```sh
pi install git:github.com/GRBurst/pi-task-router@v0.10.0
```

Its settings are `~/.pi/agent/task-router/settings.json` (keys and defaults:
`packages/task-router/core/settings.ts`); without the file the defaults hold.

Card kinds name skills this package does not ship (`code-reviewer`,
`tdd-implementation-planner`, `systematic-debugging`, `spec-creator`): the
router inlines the skill into the child's brief and refuses the spawn with
`unknown skill "<name>"` until pi finds it. A card's own `skills` field is
resolved the same way.

### Prerequisites

| Package | Used by | Without it |
|---|---|---|
| pi-actor-subagents | required by `task-router` (spawn-policy API) | the router warns once and routes nothing (no `task_verdict`, no task cards, no nudge; its effort guard stays on). The router's local-first needs the actor's request hooks (`spawnPolicyApi` 3, the request-hooks patch): below it a local-first session stays cloud-first with one notice, unless `localFirst.experimental` (then a degraded preview: one notice, spawns placed, no child gating, budgets, breakers from results or `contextFiles`; without the actor's spawn API, the third patch, it also warns once, refuses every merge and offers no plans). Patched build via pi-setup's Nix module (`programs.pi.actorSubagents`); upstream support pending. |

### Together with the Nix module or pi-economics

When two copies of the router are loaded, the first one pi starts runs and the
other stays inert. This holds for the package next to the Nix module, for the
package in two scopes, and for the router a pi-economics 0.1.x package or Nix
input still carries (both claim the same component); a copy that pi loads and
then leaves out (a user-scope package that a project entry replaces) takes no
part. The inert copy says so once at start
(`pi-task-router: task-router is loaded twice`, or the `pi-economics:` text of
an older copy). Keep one: `pi remove <source>`, or switch it off in Nix.

## Requirements

Home Manager on Linux (the checks run on `x86_64-linux`) and the pi coding
agent: the package checks install and start it under pi 1.6 offline
(`checks/pi-package`), the extension declares `>=1.0.0`. Nothing is installed
globally: the module links the extension into `<agentDir>/extensions` through
pi-setup's registry.

## Development

`AGENTS.md` has the commands: one capped `nix build` per check, never
`nix flake check` without a memory cap, Alejandra for formatting. Every change
starts with a failing check.

Comments cite the design records and the milestone plans (`spec §n`, decisions
`D…`, tasks `T…`, `M…`, `L…`, plans by name). They were written while the
router was part of pi-economics and of the author's system configuration; the
plans are kept there, except the local-mode plans in `docs/local-mode/`. The
citations are provenance, not required reading.

## Licence

MIT, see [`LICENSE`](LICENSE).
