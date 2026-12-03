// Contact counters (local-first spec CON-2, design §5.5; plan LF8.T2): every contact the router has with the cloud on a node's
// behalf (a review round, a plan review, an integration review, a corrective, a hand-off, a spot-check, a fit) is counted on the
// node through one tree op `contact` (a `task-router/tree` entry: the count survives a resume, S36) and written as one `contact`
// line. The counter is a view over the tree store and the log: it holds no state of its own.
import type { ContactInput } from "../outcome.ts";
import type { ContactKind } from "../strategy/types.ts";
import type { TreeStore } from "./treestore.ts";

/** A contact as its caller knows it; the log adds the time and the main session's id. `commit`: the commit a review contact
 *  judged (CON-1), carried by the tree op into `node.reviewed`, never on the line. */
export type ContactRecord = Omit<ContactInput, "now" | "sessionId"> & { commit?: string };
export type ContactLog = { contact(i: Omit<ContactInput, "now">): void };
export type Contacts = {
  /** Counts the contact on its node and writes its line; on a node the tree does not hold, neither (the problem is returned). */
  record(c: ContactRecord): string | undefined;
  /** The node's contacts of `kind` so far (0: none, or no such node). */
  count(node: string, kind: ContactKind): number;
};

export function createContacts(tree: Pick<TreeStore, "tree" | "apply">, log: ContactLog): Contacts {
  return {
    record(c) {
      const { commit, ...line } = c;
      const problem = tree.apply({ op: "contact", node: c.node, kind: c.kind, ...(commit !== undefined && { commit }) });
      if (problem === undefined) log.contact(line);
      return problem;
    },
    count: (node, kind) => (Object.hasOwn(tree.tree().nodes, node) ? tree.tree().nodes[node]!.contacts[kind] ?? 0 : 0),
  };
}
