const WIKILINK = /\[\[([^[\]|#\n]+)((?:#[^[\]|\n]*)?(?:\|[^[\]\n]*)?)\]\]/g;

/** The vault path a link target points at: `sessions/abc` and `sessions/abc.md` are the same note. */
export function resolveLink(target: string): string | null {
  const path = target.trim().replace(/^\/+/, "");
  if (!path) return null;
  return /\.[A-Za-z0-9]+$/.test(path) ? path : `${path}.md`;
}

/** Every distinct note a body links to with `[[target]]`, `[[target|label]]` or `[[target#heading]]`, in order. */
export function parseWikilinks(body: string): string[] {
  const paths = new Set<string>();
  for (const match of body.matchAll(WIKILINK)) {
    const path = resolveLink(match[1]);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** Points every link to `from` at `to` instead, keeping any heading or label. */
export function rewriteLinks(body: string, from: string, to: string): string {
  return body.replace(WIKILINK, (link, target: string, rest: string) => (resolveLink(target) === from ? `[[${to.replace(/\.md$/, "")}${rest}]]` : link));
}

export function linkKind(path: string): string {
  if (path.startsWith("sessions/")) return "session";
  return path.startsWith("wiki/") ? "wiki" : "note";
}

export function wikilink(path: string, label?: string): string {
  const target = path.replace(/\.md$/, "");
  return label ? `[[${target}|${label}]]` : `[[${target}]]`;
}
