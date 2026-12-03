import { describe, expect, it } from "vitest";
import { withSql } from "../testing";
import {
  addLines,
  deleteFile,
  editSection,
  entryText,
  getNote,
  listNotes,
  MAX_VERSIONS_PER_NOTE,
  moveFile,
  noteTitle,
  readFile,
  rebuildLinks,
  replaceAbout,
  replaceSessionLines,
  restoreVersion,
  sectionLines,
  sessionNotePath,
  splitLearned,
  versionsOf,
  writeFile,
} from "./vault";

const T1 = "2026-12-03T10:00:00.000Z";
const T2 = "2026-12-03T11:00:00.000Z";
const T3 = "2026-12-03T12:00:00.000Z";

describe("editSection and sectionLines", () => {
  it("adds a missing section at the end and drops one that ends up empty", () => {
    expect(editSection("# Note\n\nText.", "Seen", () => ["- one"])).toBe("# Note\n\nText.\n\n## Seen\n\n- one\n");
    expect(editSection("# Note\n\n## Seen\n\n- one\n\n## Other\n\n- two\n", "Seen", () => [])).toBe("# Note\n\n## Other\n\n- two\n");
    expect(editSection("", "Learned", () => ["- a fact"])).toBe("## Learned\n\n- a fact\n");
  });

  it("rewrites only the lines under its own heading", () => {
    const before = "# Note\n\n## Seen\n\n- one\n\n## Other\n\n- two\n";
    expect(editSection(before, "Seen", (lines) => [...lines, "- three"])).toBe("# Note\n\n## Seen\n\n- one\n- three\n\n## Other\n\n- two\n");
    expect(sectionLines(before, "Other")).toEqual(["- two"]);
    expect(sectionLines(before, "Missing")).toEqual([]);
  });

  it("swaps one session's lines and only adds lines that are new", () => {
    expect(replaceSessionLines("[[sessions/a]]", ["- new ([[sessions/a]])"])(["- old ([[sessions/a]])", "- kept ([[sessions/b]])"])).toEqual(["- kept ([[sessions/b]])", "- new ([[sessions/a]])"]);
    expect(addLines(["- one", "- two"])(["- one"])).toEqual(["- one", "- two"]);
  });
});

describe("entryText", () => {
  it("strips the bullet, a session tag and a remembered tag", () => {
    expect(entryText("- Plays on Tuesdays ([[sessions/2026-12-03-wk_fake000001]])")).toBe("Plays on Tuesdays");
    expect(entryText("- Plays on Tuesdays (remembered 2026-12-03)")).toBe("Plays on Tuesdays");
    expect(entryText("- Plays on Tuesdays")).toBe("Plays on Tuesdays");
  });
});

describe("splitLearned and replaceAbout", () => {
  const body = "Fake Alice, used to row.\n\n## Learned\n\n- Likes early sessions (remembered 2026-12-01)\n- Squats 100 kg ([[sessions/2026-12-02-wk_fake000001]])\n";

  it("splits their own text from the learned lines", () => {
    expect(splitLearned(body)).toEqual({ about: "Fake Alice, used to row.\n", learned: ["Likes early sessions", "Squats 100 kg"] });
    expect(splitLearned("")).toEqual({ about: "", learned: [] });
  });

  it("replaces their text and keeps the learned section at the end, even when they send a Learned heading of their own", () => {
    expect(replaceAbout(body, "Fake Alice, plays tennis now.\n\n## Learned\n\n- Forged line")).toBe(
      "Fake Alice, plays tennis now.\n\n## Learned\n\n- Likes early sessions (remembered 2026-12-01)\n- Squats 100 kg ([[sessions/2026-12-02-wk_fake000001]])\n",
    );
    expect(replaceAbout("", "Just text.")).toBe("Just text.");
  });
});

describe("noteTitle and sessionNotePath", () => {
  it("takes the first heading, or the path", () => {
    expect(noteTitle("sessions/x.md", "# Fake session, Thursday 3 December 2026\n\nText.")).toBe("Fake session, Thursday 3 December 2026");
    expect(noteTitle("USER.md", "")).toBe("USER.md");
  });

  it("names a session note after its date and workout", () => {
    expect(sessionNotePath("2026-12-03", "wk_fake000001")).toBe("sessions/2026-12-03-wk_fake000001.md");
  });
});

describe("writeFile and versions", () => {
  it("keeps a version with who wrote it for every change, and none when nothing changed", async () => {
    const versions = await withSql((sql) => {
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n", T1, "seed");
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n", T2, "mcp");
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\n## Lessons\n\n- Fake lesson\n", T2, "session:wk_fake000001");
      return versionsOf(sql, "MEMORY.md");
    });
    expect(versions.map(({ operation, actor, at }) => ({ operation, actor, at }))).toEqual([
      { operation: "modified", actor: "session:wk_fake000001", at: T2 },
      { operation: "created", actor: "seed", at: T1 },
    ]);
  });

  it("reads back the kind, frontmatter, body and when it changed", async () => {
    const file = await withSql((sql) => {
      writeFile(sql, "USER.md", "user", { name: "Fake Alice" }, "Text.\n", T1, "user");
      return readFile(sql, "USER.md");
    });
    expect(file).toEqual({ kind: "user", frontmatter: { name: "Fake Alice" }, body: "Text.\n", updated_at: T1 });
    expect(await withSql((sql) => readFile(sql, "nope.md"))).toBeNull();
  });

  it("keeps only the newest versions of a note", async () => {
    const count = await withSql((sql) => {
      for (let i = 0; i < MAX_VERSIONS_PER_NOTE + 5; i++) writeFile(sql, "MEMORY.md", "memory", {}, `# Memory ${i}\n`, T1, "mcp");
      return versionsOf(sql, "MEMORY.md").length;
    });
    expect(count).toBe(MAX_VERSIONS_PER_NOTE);
  });

  it("restores an old version as a new one, and keeps a deleted note's content", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\nFirst.\n", T1, "seed");
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\nSecond.\n", T2, "mcp");
      const first = versionsOf(sql, "MEMORY.md").at(-1)!.id;
      const restored = restoreVersion(sql, first, T3);
      const body = readFile(sql, "MEMORY.md")!.body;
      deleteFile(sql, "MEMORY.md", T3, "user");
      return { restored, body, gone: readFile(sql, "MEMORY.md"), versions: versionsOf(sql, "MEMORY.md"), missing: restoreVersion(sql, 999_999, T3) };
    });
    expect(result.restored).toBe("MEMORY.md");
    expect(result.body).toBe("# Memory\n\nFirst.\n");
    expect(result.gone).toBeNull();
    expect(result.versions.map((v) => v.operation)).toEqual(["deleted", "modified", "modified", "created"]);
    expect(result.versions[1].actor).toMatch(/^restore:\d+$/);
    expect(result.missing).toBeNull();
  });

  it("keeps each note's recall document in step with writes, restores and deletes", async () => {
    const result = await withSql((sql) => {
      const indexed = () => sql.exec<{ key: string; text: string }>("SELECT key, text FROM recall_index WHERE source = 'note' AND key = 'MEMORY.md'").toArray();
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\nFirst.\n", T1, "seed");
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\nSecond.\n", T2, "mcp");
      const written = indexed();
      restoreVersion(sql, versionsOf(sql, "MEMORY.md").at(-1)!.id, T3);
      const restored = indexed();
      deleteFile(sql, "MEMORY.md", T3, "user");
      return { written, restored, deleted: indexed() };
    });
    expect(result).toEqual({ written: [{ key: "MEMORY.md", text: "# Memory\n\nSecond.\n" }], restored: [{ key: "MEMORY.md", text: "# Memory\n\nFirst.\n" }], deleted: [] });
  });
});

describe("moveFile", () => {
  it("moves a note with its history and search document, and won't move onto a note that exists", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "wiki/fake-a.md", "wiki", {}, "# Fake A\n", T1, "wiki");
      writeFile(sql, "wiki/fake-a.md", "wiki", {}, "# Fake A again\n", T2, "wiki");
      writeFile(sql, "wiki/fake-c.md", "wiki", {}, "# Fake C\n", T1, "wiki");
      const moved = moveFile(sql, "wiki/fake-a.md", "wiki/fake-b.md", T3, "wiki");
      const keys = sql.exec<{ key: string }>("SELECT key FROM recall_index WHERE key LIKE 'wiki/fake-%' ORDER BY key").toArray().map((row) => row.key);
      return { moved, onto: moveFile(sql, "wiki/fake-b.md", "wiki/fake-c.md", T3, "wiki"), missing: moveFile(sql, "wiki/fake-a.md", "wiki/fake-d.md", T3, "wiki"), file: readFile(sql, "wiki/fake-b.md"), versions: versionsOf(sql, "wiki/fake-b.md").map((v) => v.at), keys };
    });
    expect(result).toMatchObject({ moved: true, onto: false, missing: false, file: { kind: "wiki", body: "# Fake A again\n", updated_at: T3 }, versions: [T3, T2, T1], keys: ["wiki/fake-b.md", "wiki/fake-c.md"] });
  });
});

describe("listNotes, getNote and rebuildLinks", () => {
  it("lists notes newest first, by kind, and shows what links to each", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "USER.md", "user", {}, "## Learned\n\n- Squats 100 kg ([[sessions/2026-12-02-wk_fake000001]])\n", T1, "seed");
      writeFile(sql, "sessions/2026-12-02-wk_fake000001.md", "session", { workout_id: "wk_fake000001" }, "# Fake legs, Wednesday 2 December 2026\n\nWent well.\n", T2, "session:wk_fake000001");
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\n## Lessons\n\n- Fake lesson ([[sessions/2026-12-02-wk_fake000001]])\n", T3, "session:wk_fake000001");
      rebuildLinks(sql);
      return {
        all: listNotes(sql, ["user", "memory", "session"]),
        sessions: listNotes(sql, ["session"]),
        note: getNote(sql, "sessions/2026-12-02-wk_fake000001.md"),
        links: sql.exec("SELECT src, dst, kind FROM links WHERE src NOT LIKE 'wiki/%' ORDER BY src").toArray(),
      };
    });
    expect(result.all.map((n) => n.path)).toEqual(["MEMORY.md", "sessions/2026-12-02-wk_fake000001.md", "USER.md"]);
    expect(result.sessions).toEqual([{ path: "sessions/2026-12-02-wk_fake000001.md", kind: "session", title: "Fake legs, Wednesday 2 December 2026", updated_at: T2 }]);
    expect(result.note?.linked_from).toEqual(["MEMORY.md", "USER.md"]);
    expect(result.note?.frontmatter).toEqual({ workout_id: "wk_fake000001" });
    expect(result.links).toEqual([
      { src: "MEMORY.md", dst: "sessions/2026-12-02-wk_fake000001.md", kind: "session" },
      { src: "USER.md", dst: "sessions/2026-12-02-wk_fake000001.md", kind: "session" },
    ]);
  });
});
