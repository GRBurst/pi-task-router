// Minimal glob: `**/` any leading dirs (or none), `**` anything, `*` within a segment, `?` one char.
export function globMatch(glob: string, path: string): boolean {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (glob.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
    else if (glob.startsWith("**", i)) { re += ".*"; i += 1; }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(path);
}

/** A split contract's entry that names a directory (a trailing `/`) denotes that directory and everything below it: `dir/` →
 *  `dir/**`, which compiles to `^dir/.*$`. Every other entry is returned unchanged, so applying this twice is applying it once
 *  (an entry ending in `**` never ends in `/`). Only contract entries pass through it — the write of a record, its read and the
 *  split's validation — because `globMatch` must keep its semantics for the risk, inert and policy globs and `publicApiGlobs`,
 *  which a directory entry would widen (`docs/local-mode/design-split-dir-globs.md`). A bare name stays a literal path: the
 *  router does not stat the work tree at the split, and a guess would refuse real files such as a `Makefile`. */
export const subtreeGlob = (entry: string): string => (entry.endsWith("/") ? `${entry}**` : entry);
