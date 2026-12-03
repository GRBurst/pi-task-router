# Local-first plan LF7.T3 (spec HM-1 b, XR-2, D88): local-first needs the actor's spawn policy API 3; the
# module asserts it, except under settings.localFirst.experimental (the degraded preview). The locked
# pi-setup's actor is at API 3; an actor at 2 is its package with passthru.spawnPolicyApi = 2.
{
  hm,
  pi-setup,
  expect,
}: let
  inherit (expect) eq failed;
  actor = api: {
    enable = true;
    package = pi-setup.packages.x86_64-linux.actor-subagents.overrideAttrs (o: {passthru = (o.passthru or {}) // {spawnPolicyApi = api;};});
  };
  eval = tr: actorSubagents:
    hm.eval {
      programs.pi = {inherit actorSubagents;};
      programs.piTaskRouter = {enable = true;} // tr;
    };
  msg = "pi-task-router: profile local-first needs programs.pi.actorSubagents with passthru.spawnPolicyApi >= 3 (or settings.localFirst.experimental = true)";
in {
  task-router-local-first-needs-api-3 =
    eq "settings.profile, API 2" (failed "pi-task-router:" (eval {settings.profile = "local-first";} (actor 2))) [msg]
    ++ eq "the profile option, API 2" (failed "pi-task-router:" (eval {profile = "local-first";} (actor 2))) [msg]
    ++ eq "experimental, API 2: the degraded preview" (failed "" (eval {
      settings = {
        profile = "local-first";
        localFirst.experimental = true;
      };
    } (actor 2))) []
    ++ eq "the locked actor (API 3)" (failed "" (eval {settings.profile = "local-first";} {enable = true;})) []
    ++ eq "cloud-first, API 2" (failed "" (eval {settings.profile = "cloud-first";} (actor 2))) [];
}
