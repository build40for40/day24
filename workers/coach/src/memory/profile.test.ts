import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { UserCoach } from "../coach";
import { EMPTY_PROFILE, isCoachError, type ProfilePatch, type PublicProfile } from "../contract";
import { coachFor, fakeUser, withSql } from "../testing";
import { getProfile, readLessons, remember, renderProfile, saveProfile, seedUserMd, updateAbout } from "./profile";
import { LEARNED, readFile, versionsOf, writeFile } from "./vault";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();

const saved = (result: PublicProfile | ReturnType<typeof saveProfile>): PublicProfile => {
  if (isCoachError(result)) throw new Error(result.message);
  return result;
};

describe("seedUserMd", () => {
  it("writes an empty USER.md once, as the seed", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      seedUserMd(sql, "2026-12-04T09:00:00.000Z");
      return { file: readFile(sql, "USER.md"), versions: versionsOf(sql, "USER.md"), memory: readFile(sql, "MEMORY.md") };
    });
    expect(result.file).toEqual({ kind: "user", frontmatter: {}, body: "", updated_at: expect.any(String) });
    expect(result.versions.map((v) => v.actor)).toEqual(["seed"]);
    expect(result.memory).toBeNull();
  });
});

describe("getProfile", () => {
  it("is empty and needs onboarding for a new person", async () => {
    const profile = await withSql((sql) => {
      seedUserMd(sql, T);
      return getProfile(sql);
    });
    expect(profile).toEqual({ profile: EMPTY_PROFILE, about: "", learned: [], onboarding_needed: true, updated_at: expect.any(String) });
  });

  it("ignores frontmatter fields that don't fit the contract", async () => {
    const profile = await withSql((sql) => {
      writeFile(sql, "USER.md", "user", { name: "Fake Alice", level: "wizard", days_per_week: 12, equipment: ["barbell"], secret: "x" }, "", T, "seed");
      return getProfile(sql).profile;
    });
    expect(profile).toEqual({ ...EMPTY_PROFILE, name: "Fake Alice", equipment: ["barbell"] });
  });
});

describe("saveProfile", () => {
  it("merges only the fields sent, and refuses an empty or invalid patch", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      saveProfile(sql, { name: "Fake Alice", sports: ["tennis"] }, T, "mcp");
      const second = saveProfile(sql, { level: "returning", equipment: ["barbell", "barbell", "rack"] }, T, "mcp");
      return {
        second,
        empty: saveProfile(sql, {}, T, "mcp"),
        invalid: saveProfile(sql, { days_per_week: 9 } as ProfilePatch, T, "mcp"),
        actors: versionsOf(sql, "USER.md").map((v) => v.actor),
      };
    });
    expect(saved(result.second).profile).toEqual({ ...EMPTY_PROFILE, name: "Fake Alice", sports: ["tennis"], level: "returning", equipment: ["barbell", "rack"] });
    expect(result.empty).toMatchObject({ error: "nothing_to_change" });
    expect(result.invalid).toMatchObject({ error: "invalid_input" });
    expect(result.actors).toEqual(["mcp", "mcp", "seed"]);
  });

  it("marks onboarding done the first time goals, days and minutes are all there, and keeps that date", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      const partial = saved(saveProfile(sql, { goals: ["Fake goal"], days_per_week: 4 }, T, "mcp"));
      const done = saved(saveProfile(sql, { session_minutes: 60 }, "2026-12-03T15:00:00.000Z", "mcp"));
      const later = saved(saveProfile(sql, { goals: ["Another fake goal"] }, "2026-12-10T09:00:00.000Z", "user"));
      return { partial, done, later };
    });
    expect(result.partial.onboarding_needed).toBe(true);
    expect(result.done.onboarding_needed).toBe(false);
    expect(result.done.profile.onboarded_at).toBe("2026-12-03T15:00:00.000Z");
    expect(result.later.profile.onboarded_at).toBe("2026-12-03T15:00:00.000Z");
  });

  it("never wipes their own text or the learned section", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      updateAbout(sql, "Fake Alice, used to play county tennis.", T);
      remember(sql, "Trains before work", NOW);
      return saved(saveProfile(sql, { goals: ["Fake goal"] }, T, "mcp"));
    });
    expect(result.about).toBe("Fake Alice, used to play county tennis.");
    expect(result.learned).toEqual(["Trains before work"]);
  });
});

describe("updateAbout", () => {
  it("replaces their own text, keeps what was learned and records them as the writer", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      remember(sql, "Trains before work", NOW);
      updateAbout(sql, "First fake text.", T);
      const profile = updateAbout(sql, "Second fake text.", T);
      return { profile, body: readFile(sql, "USER.md")!.body, actor: versionsOf(sql, "USER.md")[0].actor };
    });
    expect(result.body).toBe(`Second fake text.\n\n## ${LEARNED}\n\n- Trains before work (remembered 2026-12-03)\n`);
    expect(result.profile.learned).toEqual(["Trains before work"]);
    expect(result.actor).toBe("user");
  });
});

describe("remember", () => {
  it("files one line under Learned with its date, and skips the same fact again whatever its case", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      const first = remember(sql, "  Plays doubles on   Sundays ", NOW);
      const again = remember(sql, "plays doubles on sundays", NOW);
      return { first, again, body: readFile(sql, "USER.md")!.body, actors: versionsOf(sql, "USER.md").map((v) => v.actor) };
    });
    expect(result.first).toEqual({ saved: true, line: "- Plays doubles on Sundays (remembered 2026-12-03)" });
    expect(result.again).toEqual({ saved: false, line: "- Plays doubles on Sundays (remembered 2026-12-03)" });
    expect(result.body).toBe("## Learned\n\n- Plays doubles on Sundays (remembered 2026-12-03)\n");
    expect(result.actors).toEqual(["mcp", "seed"]);
  });

  it("knows a fact reflection already filed, and can't forge a session link", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "USER.md", "user", {}, "## Learned\n\n- Squats 100 kg ([[sessions/2026-12-02-wk_fake000001]])\n", T, "session:wk_fake000001");
      return { known: remember(sql, "squats 100 kg", NOW), forged: remember(sql, "Fake fact [[sessions/x]]", NOW) };
    });
    expect(result.known.saved).toBe(false);
    expect(result.forged.line).toBe("- Fake fact sessions/x (remembered 2026-12-03)");
  });
});

describe("readLessons", () => {
  it("reads MEMORY.md's lessons as plain lines, or none", async () => {
    const result = await withSql((sql) => {
      const before = readLessons(sql);
      writeFile(sql, "MEMORY.md", "memory", {}, "# Memory\n\n## Lessons\n\n- Fake lesson ([[sessions/2026-12-02-wk_fake000001]])\n- Another fake lesson\n", T, "consolidation");
      return { before, after: readLessons(sql) };
    });
    expect(result).toEqual({ before: [], after: ["Fake lesson", "Another fake lesson"] });
  });
});

describe("renderProfile", () => {
  it("shows set fields, their words and the newest learned lines", () => {
    const text = renderProfile({
      profile: { ...EMPTY_PROFILE, name: "Fake Alice", goals: ["Fake goal one", "Fake goal two"], days_per_week: 4, session_minutes: 60, preferred_days: ["mon", "thu"], equipment: ["barbell", "pull_up_bar"] },
      about: "Fake text.\n",
      learned: Array.from({ length: 45 }, (_, i) => `Fake fact ${i + 1}`),
      onboarding_needed: false,
      updated_at: T,
    });
    expect(text.split("\n\n")[0]).toBe("Name: Fake Alice\nGoals: Fake goal one, Fake goal two\nDays a week: 4\nSession length: 60 min\nPreferred days: Mon, Thu\nEquipment: barbell, pull_up_bar");
    expect(text).toContain("About them, in their words:\nFake text.");
    expect(text).toContain("Learned:\n- Fake fact 6\n");
    expect(text).not.toContain("- Fake fact 5\n");
    expect(text.endsWith("- Fake fact 45")).toBe(true);
  });

  it("cuts long text short and says Nothing yet when there's nothing", () => {
    expect(renderProfile({ profile: EMPTY_PROFILE, about: "", learned: [], onboarding_needed: true, updated_at: "" })).toBe("Nothing yet.");
    expect(renderProfile({ profile: EMPTY_PROFILE, about: "x".repeat(3_000), learned: [], onboarding_needed: true, updated_at: "" })).toBe(`About them, in their words:\n${"x".repeat(2_000)}\n[cut short]`);
  });
});

describe("one person per Durable Object", () => {
  it("never shows one person's memory to another", async () => {
    const alice = fakeUser();
    const bob = fakeUser();
    await runInDurableObject(coachFor(alice), (coach: UserCoach) => {
      coach.init();
      seedUserMd(coach.sql, T);
      saveProfile(coach.sql, { name: "Fake Alice", goals: ["Fake goal"] }, T, "mcp");
      remember(coach.sql, "Fake Alice plays on Tuesdays", NOW);
    });
    const seen = await runInDurableObject(coachFor(bob), (coach: UserCoach) => {
      coach.init();
      seedUserMd(coach.sql, T);
      return { profile: getProfile(coach.sql), files: coach.sql.exec("SELECT path FROM files WHERE kind != 'wiki'").toArray().length };
    });
    expect(seen.profile).toEqual({ profile: EMPTY_PROFILE, about: "", learned: [], onboarding_needed: true, updated_at: expect.any(String) });
    expect(seen.files).toBe(1);
  });
});
