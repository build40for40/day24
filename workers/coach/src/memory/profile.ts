import { coachError, EMPTY_PROFILE, profilePatch, type CoachError, type Profile, type ProfilePatch, type PublicProfile, type RememberResult } from "../contract";
import { londonDate } from "../time";
import { editSection, entryText, LEARNED, LESSONS, MEMORY_MD, readFile, replaceAbout, sectionLines, splitLearned, USER_MD, writeFile, type Frontmatter } from "./vault";

const MAX_ABOUT_CHARS = 20_000;
const MAX_BRIEF_ABOUT_CHARS = 2_000;
const MAX_BRIEF_LEARNED = 40;

const WEEKDAY_NAMES = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" } as const;

/** Writes an empty USER.md the first time a person's coach is opened. */
export function seedUserMd(sql: SqlStorage, now: string): void {
  if (!readFile(sql, USER_MD)) writeFile(sql, USER_MD, "user", {}, "", now, "seed");
}

/** The profile stored in USER.md's frontmatter, with anything missing or malformed left at its empty value. */
function profileFrom(frontmatter: Frontmatter): Profile {
  const profile: Profile = { ...EMPTY_PROFILE };
  for (const [key, field] of Object.entries(profilePatch.shape)) {
    const parsed = field.safeParse(frontmatter[key]);
    if (parsed.success && parsed.data !== undefined) Object.assign(profile, { [key]: parsed.data });
  }
  if (typeof frontmatter.onboarded_at === "string") profile.onboarded_at = frontmatter.onboarded_at;
  return profile;
}

const isOnboarded = (profile: Profile) => profile.goals.length > 0 && profile.days_per_week !== null && profile.session_minutes !== null;

export function getProfile(sql: SqlStorage): PublicProfile {
  const user = readFile(sql, USER_MD);
  const profile = profileFrom(user?.frontmatter ?? {});
  const { about, learned } = splitLearned(user?.body ?? "");
  return { profile, about: about.trimEnd(), learned, onboarding_needed: profile.onboarded_at === null, updated_at: user?.updated_at ?? "" };
}

/** Merges the fields sent into the profile, leaving the person's own text and the learned section exactly as they were. */
export function saveProfile(sql: SqlStorage, patch: ProfilePatch, now: string, actor: "mcp" | "user"): PublicProfile | CoachError {
  const parsed = profilePatch.safeParse(patch);
  if (!parsed.success) return coachError("invalid_input", parsed.error.issues.map((issue) => `${issue.path.join(".") || "profile"}: ${issue.message}`).join("; "));
  const changes = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined));
  if (!Object.keys(changes).length) return coachError("nothing_to_change", "Send at least one profile field.");
  for (const key of ["preferred_days", "equipment"] as const) if (key in changes) changes[key] = [...new Set(changes[key] as string[])];

  const user = readFile(sql, USER_MD);
  const profile: Profile = { ...profileFrom(user?.frontmatter ?? {}), ...changes };
  if (profile.onboarded_at === null && isOnboarded(profile)) profile.onboarded_at = now;
  writeFile(sql, USER_MD, "user", { ...profile }, user?.body ?? "", now, actor);
  return getProfile(sql);
}

/** Replaces the person's own text in USER.md. What was learned stays, under its heading at the end. */
export function updateAbout(sql: SqlStorage, about: string, now: string): PublicProfile {
  const user = readFile(sql, USER_MD);
  const body = replaceAbout(user?.body ?? "", about.slice(0, MAX_ABOUT_CHARS).trim());
  writeFile(sql, USER_MD, "user", user?.frontmatter ?? {}, body, now, "user");
  return getProfile(sql);
}

const tidyFact = (fact: string) =>
  fact
    .replace(/\[\[|\]\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^- /, "");

/** Files one lasting fact under ## Learned in USER.md, unless the same fact is already there. */
export function remember(sql: SqlStorage, fact: string, now: Date): RememberResult {
  const text = tidyFact(fact);
  const user = readFile(sql, USER_MD);
  const body = user?.body ?? "";
  const existing = sectionLines(body, LEARNED).find((line) => entryText(line).toLowerCase() === text.toLowerCase());
  if (existing) return { saved: false, line: existing };
  const line = `- ${text} (remembered ${londonDate(now)})`;
  const at = now.toISOString();
  writeFile(sql, USER_MD, "user", user?.frontmatter ?? {}, editSection(body, LEARNED, (lines) => [...lines, line]), at, "mcp");
  return { saved: true, line };
}

/** How to coach them, from MEMORY.md, as plain lines. */
export function readLessons(sql: SqlStorage): string[] {
  return sectionLines(readFile(sql, MEMORY_MD)?.body ?? "", LESSONS).map(entryText);
}

function fieldLines(profile: Profile): string[] {
  const list = (values: readonly string[]) => values.join(", ");
  const lines: [string, string][] = [
    ["Name", profile.name],
    ["Goals", list(profile.goals)],
    ["Sports", list(profile.sports)],
    ["Level", profile.level ?? ""],
    ["Experience", profile.experience],
    ["Days a week", profile.days_per_week?.toString() ?? ""],
    ["Session length", profile.session_minutes === null ? "" : `${profile.session_minutes} min`],
    ["Preferred days", list(profile.preferred_days.map((day) => WEEKDAY_NAMES[day]))],
    ["Equipment", list(profile.equipment)],
    ["Inspiration", profile.inspiration],
  ];
  return lines.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);
}

/** The profile as the coach reads it: set fields, their own words, then the newest learned lines. */
export function renderProfile({ profile, about, learned }: PublicProfile): string {
  const own = about.trim();
  const words = own.length > MAX_BRIEF_ABOUT_CHARS ? `${own.slice(0, MAX_BRIEF_ABOUT_CHARS)}\n[cut short]` : own;
  const parts = [
    fieldLines(profile).join("\n"),
    words ? `About them, in their words:\n${words}` : "",
    learned.length ? `Learned:\n${learned.slice(-MAX_BRIEF_LEARNED).map((line) => `- ${line}`).join("\n")}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join("\n\n") : "Nothing yet.";
}
