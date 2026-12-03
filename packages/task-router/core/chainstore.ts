// The task chains of an E0 v2 session (local-first spec §2.2, MEAS-8, D109): each spawn of an E0 v2 session appends one
// `task-router/chain` entry `{v: 1, taskId, root, e0b?}` once its E0b level is known; session_start restores the branch's last entry
// per task id (the profile and tree store pattern), so a retry after a reload or a resume keeps its chain's unit and level.
import { E0B_LEVELS } from "./e0.ts";
import type { E0bLevel } from "./e0.ts";

export const CHAIN_TYPE = "task-router/chain";
/** `root`: the chain's first attempt (`attemptOf` followed back); `e0b`: the chain's E0b level once a spawn of it applied one. */
export type ChainEntry = { v: 1; taskId: string; root: string; e0b?: E0bLevel };
export type ChainStore = {
  get(taskId: string): ChainEntry | undefined;
  /** Keeps `e` and appends it as one entry. */
  put(e: ChainEntry): void;
  /** Replaces the store with the branch's well-formed entries, the last one per task id; foreign and malformed entries are ignored. */
  restore(branch: readonly unknown[]): void;
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const entryOf = (e: unknown): ChainEntry | undefined => {
  if (!isObj(e) || e.customType !== CHAIN_TYPE || !isObj(e.data)) return undefined;
  const d = e.data;
  if (d.v !== 1 || typeof d.taskId !== "string" || !d.taskId || typeof d.root !== "string" || !d.root) return undefined;
  if (d.e0b !== undefined && !E0B_LEVELS.includes(d.e0b as E0bLevel)) return undefined;
  return { v: 1, taskId: d.taskId, root: d.root, ...(d.e0b !== undefined ? { e0b: d.e0b as E0bLevel } : {}) };
};

export function createChainStore(append: (customType: string, data: unknown) => void): ChainStore {
  let chains = new Map<string, ChainEntry>();
  return {
    get: (taskId) => chains.get(taskId),
    put(e) {
      chains.set(e.taskId, e);
      append(CHAIN_TYPE, { ...e });
    },
    restore(branch) {
      chains = new Map();
      for (const e of branch.map(entryOf)) if (e) chains.set(e.taskId, e);
    },
  };
}

/** The chain's root: an `attemptOf` the store knows gives its root; one it does not know (a pre-LF20 attempt, another session's task)
 *  roots the chain there; no `attemptOf`: the task itself. */
export const rootOf = (taskId: string, attemptOf: string | undefined, chains: ChainStore): string =>
  attemptOf !== undefined ? chains.get(attemptOf)?.root ?? attemptOf : taskId;
/** D94: E0b's unit, `mainSid:root`; `mainSid` is the `sid` captured at session_start (M8). Agent names hold no `:`, so a unit is never
 *  a session id (E0's unit). */
export const e0Unit = (mainSid: string, taskId: string, attemptOf: string | undefined, chains: ChainStore): string =>
  `${mainSid}:${rootOf(taskId, attemptOf, chains)}`;
/** A spawn's entry: its root, and the chain's level: the previous attempt's, else the one this spawn applied (D109). */
export const chainEntry = (chains: ChainStore, taskId: string, attemptOf: string | undefined, applied?: E0bLevel): ChainEntry => {
  const e0b = (attemptOf !== undefined ? chains.get(attemptOf)?.e0b : undefined) ?? applied;
  return { v: 1, taskId, root: rootOf(taskId, attemptOf, chains), ...(e0b ? { e0b } : {}) };
};
