// Slash-command argument autocompletion: the local declarative grammar helper (spec §3, §4). Pure and synchronous
// (spec §2.3.2): a completer is a function of its argument prefix, so a host may call it on every keystroke.
export type MatchMode = "prefix" | "contains";
/** One candidate. `value` is what pi inserts, `label` and `description` what the picker shows (§2.2). */
export type CompletionOption = { value: string; label?: string; description?: string };
/** A node's list, or a provider read per completion (spec §5): a snapshot captured at `session_start`, `[]` before it. */
export type OptionSource = readonly (string | CompletionOption)[] | (() => readonly (string | CompletionOption)[]);
/** §3, the kinds evaluated here. `sequence`, `repeat` and `accepts` arrive with the first command grammar. */
export type GrammarNode =
  | { kind: "literal"; value: string; description?: string; matchMode?: MatchMode }
  | { kind: "enum"; values: OptionSource; matchMode?: MatchMode }
  | { kind: "oneOf"; branches: readonly GrammarNode[] };
/** pi's `AutocompleteItem` (pi 1.8.0 does not export it from its package root), declared here so nothing imports it. */
export type AutocompleteItem = { value: string; label: string; description?: string };

/** §4.1: the tokens behind the word being typed, that word, and the text a value must keep in front of itself. */
function tokenize(argumentPrefix: string): { committed: string[]; partial: string; prefix: string } {
  const trimmed = argumentPrefix.trim();
  if (trimmed === "") return { committed: [], partial: "", prefix: "" };
  const tokens = trimmed.split(/\s+/);
  if (/\s$/.test(argumentPrefix)) return { committed: tokens, partial: "", prefix: `${tokens.join(" ")} ` };
  const committed = tokens.slice(0, -1);
  return { committed, partial: tokens[tokens.length - 1], prefix: committed.length > 0 ? `${committed.join(" ")} ` : "" };
}

/** §4.2: a source that throws or hands back nothing offers nothing; an entry without a non-blank `value` goes. */
function options(source: OptionSource): CompletionOption[] {
  let given: unknown;
  try { given = typeof source === "function" ? source() : source; } catch { return []; }
  if (!Array.isArray(given)) return [];
  return given.flatMap((entry) => {
    const option = typeof entry === "string" ? { value: entry } : entry;
    return option !== null && typeof option === "object" && typeof option.value === "string" && option.value.trim() !== "" ? [option] : [];
  });
}

/** §4.3: case-insensitive; with nothing typed every option of this position matches, and the order is the provider's. */
const matches = (value: string, partial: string, mode: MatchMode | undefined): boolean => {
  if (partial === "") return true;
  const option = value.toLowerCase(), typed = partial.toLowerCase();
  return mode === "contains" ? option.includes(typed) : option.startsWith(typed);
};

/** §4.4: the candidates of a node at the cursor. A `literal` or an `enum` fills the one token at hand, so a committed
 *  token leaves them nothing; `oneOf` offers the union of its branches, each at the same cursor. */
function candidates(node: GrammarNode, committed: string[], partial: string): CompletionOption[] {
  switch (node.kind) {
    case "oneOf":
      return node.branches.flatMap((branch) => candidates(branch, committed, partial));
    case "literal":
      return committed.length > 0 || !matches(node.value, partial, node.matchMode)
        ? [] : [{ value: node.value, ...(node.description !== undefined ? { description: node.description } : {}) }];
    case "enum":
      return committed.length > 0 ? [] : options(node.values).filter((o) => matches(o.value, partial, node.matchMode));
  }
}

/** The completer for a grammar (§4.5): first seen wins, `value` carries the committed tokens, `label` stays concise,
 *  and a node that offers nothing answers `null` — pi shows nothing for `null` and an empty list is never right (§2.3.4). */
export function createArgumentCompleter(node: GrammarNode): (argumentPrefix: string) => AutocompleteItem[] | null {
  return (argumentPrefix: string): AutocompleteItem[] | null => {
    const { committed, partial, prefix } = tokenize(argumentPrefix);
    const seen = new Set<string>();
    const items: AutocompleteItem[] = [];
    for (const option of candidates(node, committed, partial)) {
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      items.push({
        value: `${prefix}${option.value}`, label: option.label ?? option.value,
        ...(option.description !== undefined ? { description: option.description } : {}),
      });
    }
    return items.length > 0 ? items : null;
  };
}