// qf (router 0.9.0): the fast local member next to deep on one server (neutral host), shared by the pool and preference tests.
export const H = "http://e.invalid:11545";
export const FAST = { model: "local/fast", tier: "qwen", route: "local", abilities: { write: 0, read: 0 }, efforts: ["high", "xhigh"],
  contextWindow: 262144, cost: 0, order: 1, slots: 1, health: H };
/** The owner's 0.8 settings (neutral host) with a fast member on deep's server, mechanical preferring it. */
export const OWNER_FAST = {
  models: { "qwen-local": { model: "local/deep", health: H }, "qwen-cloud": { model: "" }, "qwen-fast": FAST },
  queueMaxSec: 30, profiles: { mechanical: { member: "qwen-fast" } },
};
/** The plan's reason when the preference applied (MP-5). */
export const REASON = "member: kind mechanical prefers qwen-fast";
