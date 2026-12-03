// task-router: routes subagent spawns by task card (spec §5.2).
// Thin shell; all logic lives in ./core/shell.ts.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { guardSingleCopy } from "./core/runtime-guard.ts";
import { loadSettingsReport } from "./core/settings.ts";
import { install, type PiLike } from "./core/shell.ts";
import type { ServingFetch } from "./core/local/serving.ts";

export default function taskRouter(pi: ExtensionAPI): void {
  guardSingleCopy(pi, "task-router", fileURLToPath(import.meta.url), (p) => {
    const agentDir = getAgentDir();
    const { settings, problems } = loadSettingsReport(join(agentDir, "task-router", "settings.json"));
    // LOC-3 a (NR-5): the one place a real fetch is injected: llama-server's /props, read for a medium child's thinking budget
    install(p as unknown as PiLike, { agentDir, settings, problems, servingFetch: globalThis.fetch as unknown as ServingFetch });
  });
}
