import { describe, expect, it } from "vitest";
import { fakeInjury, withSql } from "../testing";
import { buildBrief, MAX_BRIEF_CHARS, type BriefTraining } from "./brief";
import { logInjury } from "./injuries";
import { remember, saveProfile, seedUserMd, updateAbout } from "./profile";
import { writeFile } from "./vault";
import { wikiBrief } from "./wiki";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();
const NO_TRAINING: BriefTraining = { today: "", week: "", recent: "" };

const HEADINGS = ["### Now", "### Profile", "### Lessons (how to coach them)", "### Injuries", "### Today", "### This week", "### Last logged", "### Wiki", "### Onboarding"];

const section = (brief: string, heading: string) => brief.split(`### ${heading}\n\n`)[1]?.split("\n\n### ")[0];

describe("buildBrief", () => {
  it("gives a new person the time, empty sections and asks for onboarding", async () => {
    const { brief, wiki } = await withSql((sql) => {
      seedUserMd(sql, T);
      return { brief: buildBrief(sql, NO_TRAINING, NOW), wiki: wikiBrief(sql) };
    });
    expect(wiki).toMatch(/^How it's laid out \(wiki\/SCHEMA\.md\):\n\n#### Wiki schema\n/);
    expect(wiki).toContain("What's in it (wiki/index.md):\n\n#### Wiki index\n");
    expect(brief).toBe(
      [
        "### Now\n\nIt's 14:05 on Thursday 3 December 2026, UK time. This week runs Monday 30 November to Sunday 6 December (week_start 2026-11-30).",
        "### Profile\n\nNothing yet.",
        "### Lessons (how to coach them)\n\nNone yet.",
        "### Injuries\n\nNone logged.",
        "### Today\n\nNothing planned today.",
        "### This week\n\nNo plan for this week yet.",
        "### Last logged\n\nNothing logged yet.",
        `### Wiki\n\n${wiki}`,
        "### Onboarding\n\nNeeded: first launch. Follow the Onboarding section of the guide: ask only the one idol question, then build the first block and save it with execute.",
      ].join("\n\n"),
    );
  });

  it("puts the profile, lessons, injuries and training in the spec's order", async () => {
    const brief = await withSql((sql) => {
      seedUserMd(sql, T);
      saveProfile(sql, { goals: ["Fake goal"], days_per_week: 4, session_minutes: 60 }, T, "mcp");
      updateAbout(sql, "Fake Alice, used to play county tennis.", T);
      remember(sql, "Trains before work", NOW);
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\n## Lessons\n\n- Fake lesson ([[sessions/2026-12-01-wk_fake000001]])\n", T, "session:wk_fake000001");
      logInjury(sql, fakeInjury({ title: "Fake left knee" }), NOW);
      logInjury(sql, fakeInjury({ title: "Fake wrist", areas: ["wrist_hand"], status: "recovering" }), NOW);
      logInjury(sql, fakeInjury({ title: "Fake old shoulder", areas: ["shoulder"], status: "healed", healed_on: "2025-06-01", cause: "Fake serving." }), NOW);
      return buildBrief(sql, { today: "Thu 3 Dec · wk_fake000001 · gym · Fake legs · planned", week: "Week of Mon 30 Nov 2026", recent: "Tue 1 Dec · wk_fake000002 · tennis · Fake hitting · done" }, NOW);
    });
    expect(HEADINGS.map((h) => brief.indexOf(h))).toEqual([...HEADINGS.map((h) => brief.indexOf(h))].sort((a, b) => a - b));
    expect(HEADINGS.every((h) => brief.includes(h))).toBe(true);
    expect(section(brief, "Profile")).toBe("Goals: Fake goal\nDays a week: 4\nSession length: 60 min\n\nAbout them, in their words:\nFake Alice, used to play county tennis.\n\nLearned:\n- Trains before work");
    expect(section(brief, "Lessons (how to coach them)")).toBe("- Fake lesson");
    const injuries = section(brief, "Injuries");
    expect(injuries).toContain('"Fake left knee"');
    expect(injuries).toContain('"Fake wrist"');
    expect(brief).toContain('Healed:\n- "Fake old shoulder" (shoulder), healed 2025-06-01, cause: Fake serving.');
    expect(section(brief, "Today")).toBe("Thu 3 Dec · wk_fake000001 · gym · Fake legs · planned");
    expect(section(brief, "This week")).toBe("Week of Mon 30 Nov 2026");
    expect(section(brief, "Last logged")).toBe("Tue 1 Dec · wk_fake000002 · tennis · Fake hitting · done");
    expect(section(brief, "Onboarding")).toBe("Done on 2026-12-03.");
  });

  it("lists injury signals from the last fortnight's session notes", async () => {
    const brief = await withSql((sql) => {
      seedUserMd(sql, T);
      const note = (date: string, id: string, signals: string[]) =>
        writeFile(sql, `sessions/${date}-${id}.md`, "session", { workout_id: id, date, kind: "gym", title: "Fake legs", status: "done", injury_signals: signals }, "# Fake legs\n", T, `session:${id}`);
      note("2026-12-01", "wk_fake000001", ["Fake twinge in the left knee, 3/10"]);
      note("2026-11-01", "wk_fake000002", ["Fake old ache"]);
      note("2026-12-02", "wk_fake000003", []);
      return buildBrief(sql, NO_TRAINING, NOW);
    });
    expect(section(brief, "Injuries")).toBe("No active or recovering injuries.\n\nSignals from recent sessions, not logged as injuries:\n- Tue 1 Dec, Fake legs: Fake twinge in the left knee, 3/10");
  });

  it("stays under the cap and keeps every section when the training is huge", async () => {
    const brief = await withSql((sql) => {
      seedUserMd(sql, T);
      return buildBrief(sql, { today: "x".repeat(20_000), week: "y".repeat(10_000), recent: "Fake recent" }, NOW);
    });
    expect(brief.length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    expect(HEADINGS.every((h) => brief.includes(h))).toBe(true);
    expect(brief).toContain("[cut short]");
    expect(section(brief, "Onboarding")).toMatch(/^Needed:/);
  });
});
