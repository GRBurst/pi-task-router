# The task-card vocabulary of docs/task-router.md: the card schema the prompt
# shows (core/prompt.ts) and the routing code implements must be written down,
# so docs and code cannot drift apart unnoticed (as the `readme` case does for
# the install example). The inventories mirror core/card.ts (T0_KEYS,
# T2_VALUES) and core/settings.ts (BUILTIN_PROFILES); they only grow.
#
# The second case pins the `/force reviewer` override (issue
# docs/local-mode/issue-reviewer-model-follows-session.md §3 b): the command's
# own lines in docs/task-router.md and the `target` field of the outcome log's
# `force` row (docs/outcome-log.md), both read from the source paths.
{
  lib,
  expect,
}: let
  inherit (expect) eq holds;
  t0Keys = ["bounded" "specified" "verifiable" "lowRisk" "small" "linear"];
  t2Values = [
    "open-design"
    "interface-change"
    "security"
    "concurrency"
    "migration-destructive"
    "repo-wide"
    "unknown-root-cause"
  ];
  kinds = ["scout" "mechanical" "implement" "debug-design" "review" "plan" "spec" "lookup"];
  problems = text: let
    ls = lib.splitString "\n" text;
    bullet = k: lib.any (l: lib.hasPrefix "- `${k}`" l) ls;
    mentioned = s: lib.any (l: lib.length (lib.splitString s l) > 1) ls;
  in
    lib.optionals (lib.all (l: l != "## Task cards") ls) ["no '## Task cards' section"]
    ++ lib.optionals (lib.all (l: l != "## Legend") ls) ["no '## Legend' section"]
    ++ map (k: "t0 key `${k}` is no bullet") (lib.filter (k: !bullet k) t0Keys)
    ++ map (v: "t2 trigger `${v}` is not mentioned") (lib.filter (v: !mentioned "`${v}`") t2Values)
    ++ map (k: "kind `${k}` is not mentioned") (lib.filter (k: !mentioned "`${k}`") kinds);
  # The `/force reviewer` override: the two command lines, verbatim, in
  # docs/task-router.md, and `target` on the outcome log's `force` row.
  reviewerProblems = tr: ol: let
    tl = lib.splitString "\n" tr;
    exact = s: lib.any (l: l == s) tl;
    forceRows = lib.filter (l: lib.hasPrefix "| `force` |" l) (lib.splitString "\n" ol);
  in
    lib.optionals (!exact "    /force reviewer <member> [effort] [next[:N] | session]") ["task-router.md has no '/force reviewer' command line"]
    ++ lib.optionals (!exact "    /force reviewer off") ["task-router.md has no '/force reviewer off' line"]
    # No `force` row at all fails too: every row must hold `target`.
    ++ lib.optionals (lib.all (r: builtins.replaceStrings ["`target`"] [""] r == r) forceRows) ["the outcome log's `force` row does not name `target`"];
in {
  docs-task-cards =
    eq "task cards documented" (problems (builtins.readFile ../../../docs/task-router.md)) []
    # The negative case: a doc without the sections reports problems.
    ++ holds "the control reports problems on a doc without them" (problems "# nothing\n" != []);
  docs-force-reviewer =
    eq "pi-task-router: /force reviewer documented"
    (reviewerProblems (builtins.readFile ../../../docs/task-router.md) (builtins.readFile ../../../docs/outcome-log.md))
    []
    # The negative case: docs without the lines report problems.
    ++ holds "the control reports problems on docs without them" (reviewerProblems "# nothing\n" "# nothing\n" != []);
}
