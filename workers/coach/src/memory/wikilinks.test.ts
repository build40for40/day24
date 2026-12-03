import { describe, expect, it } from "vitest";
import { linkKind, parseWikilinks, resolveLink, rewriteLinks, wikilink } from "./wikilinks";

describe("parseWikilinks", () => {
  it("finds plain, labelled and heading links, once each, in order", () => {
    const body = ["Did [[sessions/2026-12-03-wk_fake000001]] and [[USER|their profile]].", "See [[sessions/2026-12-03-wk_fake000001#Lessons]] and [[MEMORY.md]]."].join("\n");
    expect(parseWikilinks(body)).toEqual(["sessions/2026-12-03-wk_fake000001.md", "USER.md", "MEMORY.md"]);
  });

  it("ignores empty and broken links", () => {
    expect(parseWikilinks("[[]] [[#Heading]] [[ ]] [[half [single] [[two\nlines]] plain text")).toEqual([]);
  });
});

describe("rewriteLinks", () => {
  it("points every link to one note at another, keeping headings and labels and leaving other links alone", () => {
    const body = "[[wiki/a]], [[wiki/a.md|A]], [[wiki/a#Toss]], [[wiki/ab]] and [[wiki/b]].";
    expect(rewriteLinks(body, "wiki/a.md", "wiki/tennis/a.md")).toBe("[[wiki/tennis/a]], [[wiki/tennis/a|A]], [[wiki/tennis/a#Toss]], [[wiki/ab]] and [[wiki/b]].");
  });
});

describe("resolveLink, linkKind and wikilink", () => {
  it("adds .md unless the target already has an extension", () => {
    expect(resolveLink(" /sessions/abc ")).toBe("sessions/abc.md");
    expect(resolveLink("sessions/abc.md")).toBe("sessions/abc.md");
    expect(resolveLink("  ")).toBeNull();
  });

  it("calls a link to a session note a session, to a wiki page a wiki link, and anything else a note", () => {
    expect(linkKind("sessions/2026-12-03-wk_fake000001.md")).toBe("session");
    expect(linkKind("wiki/tennis/serve.md")).toBe("wiki");
    expect(linkKind("USER.md")).toBe("note");
    expect(linkKind("MEMORY.md")).toBe("note");
  });

  it("writes links without the extension", () => {
    expect(wikilink("sessions/abc.md")).toBe("[[sessions/abc]]");
    expect(wikilink("sessions/abc.md", "that session")).toBe("[[sessions/abc|that session]]");
  });
});
