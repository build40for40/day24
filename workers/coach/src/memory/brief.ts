import { CONFLICT_STATUSES } from "../contract";
import { addDays, londonDate, londonTime, longDay, shortDay, weekStartOf } from "../time";
import { listInjuries, renderHealedInjury, renderInjury } from "./injuries";
import { getProfile, readLessons, renderProfile } from "./profile";
import { wikiBrief } from "./wiki";

/** Today's workouts, the week at a glance and the last few logged, already rendered by training. */
export interface BriefTraining {
  today: string;
  week: string;
  recent: string;
}

export const MAX_BRIEF_CHARS = 20_000;
const MAX_HEALED = 5;
const SIGNAL_DAYS = 14;
const CUT = "\n[cut short]";
const MIN_SECTION_CHARS = 200;

interface Section {
  heading: string;
  body: string;
}

const withoutYear = (date: string) => longDay(date).replace(/ \d{4}$/, "");

function nowText(now: Date): string {
  const today = londonDate(now);
  const weekStart = weekStartOf(today);
  return `It's ${londonTime(now)} on ${longDay(today)}, UK time. This week runs ${withoutYear(weekStart)} to ${withoutYear(addDays(weekStart, 6))} (week_start ${weekStart}).`;
}

interface SessionRow extends Record<string, SqlStorageValue> {
  path: string;
  date: string;
  title: string | null;
  signals: string | null;
}

function recentSignals(sql: SqlStorage, today: string): string[] {
  const rows = sql
    .exec<SessionRow>(
      `SELECT path, json_extract(frontmatter, '$.date') AS date, json_extract(frontmatter, '$.title') AS title, json_extract(frontmatter, '$.injury_signals') AS signals
       FROM files WHERE kind = 'session' AND json_extract(frontmatter, '$.date') >= ? ORDER BY date DESC, path`,
      addDays(today, -SIGNAL_DAYS),
    )
    .toArray();
  return rows.flatMap((row) => {
    const signals: unknown = row.signals ? JSON.parse(row.signals) : [];
    if (!Array.isArray(signals)) return [];
    const where = [shortDay(row.date), row.title].filter(Boolean).join(", ");
    return signals.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((signal) => `- ${where}: ${signal.trim()}`);
  });
}

function injuriesText(sql: SqlStorage, today: string): string {
  const current = listInjuries(sql, CONFLICT_STATUSES);
  const healed = listInjuries(sql, ["healed"])
    .sort((a, b) => (b.healed_on ?? "").localeCompare(a.healed_on ?? ""))
    .slice(0, MAX_HEALED);
  const signals = recentSignals(sql, today);
  if (!current.length && !healed.length && !signals.length) return "None logged.";
  return [
    current.length ? current.map(renderInjury).join("\n\n") : "No active or recovering injuries.",
    healed.length ? `Healed:\n${healed.map(renderHealedInjury).join("\n")}` : "",
    signals.length ? `Signals from recent sessions, not logged as injuries:\n${signals.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const or = (text: string, fallback: string) => text.trim() || fallback;

const render = (sections: Section[]) => sections.map(({ heading, body }) => `### ${heading}\n\n${body}`).join("\n\n");

/** Cuts the longest sections until the whole brief fits, so a long history never pushes out what comes after it. */
function fit(sections: Section[], max: number): Section[] {
  const fitted = sections.map((section) => ({ ...section }));
  for (let overflow = render(fitted).length - max; overflow > 0; overflow = render(fitted).length - max) {
    const longest = fitted.reduce((a, b) => (b.body.length > a.body.length ? b : a));
    if (longest.body.length <= MIN_SECTION_CHARS) break;
    const keep = Math.max(MIN_SECTION_CHARS, longest.body.length - overflow - CUT.length);
    longest.body = `${longest.body.slice(0, keep)}${CUT}`;
  }
  return fitted;
}

/** Where the person is now, in the order open_coach gives it: the time, who they are, how to coach them, injuries, training, the wiki and onboarding. */
export function buildBrief(sql: SqlStorage, training: BriefTraining, now: Date): string {
  const today = londonDate(now);
  const profile = getProfile(sql);
  const lessons = readLessons(sql);
  const onboardedOn = profile.profile.onboarded_at ? londonDate(profile.profile.onboarded_at) : null;
  const sections: Section[] = [
    { heading: "Now", body: nowText(now) },
    { heading: "Profile", body: renderProfile(profile) },
    { heading: "Lessons (how to coach them)", body: lessons.length ? lessons.map((lesson) => `- ${lesson}`).join("\n") : "None yet." },
    { heading: "Injuries", body: injuriesText(sql, today) },
    { heading: "Today", body: or(training.today, "Nothing planned today.") },
    { heading: "This week", body: or(training.week, "No plan for this week yet.") },
    { heading: "Last logged", body: or(training.recent, "Nothing logged yet.") },
    { heading: "Wiki", body: wikiBrief(sql) },
    {
      heading: "Onboarding",
      body: onboardedOn ? `Done on ${onboardedOn}.` : "Needed: first launch. Follow the Onboarding section of the guide: ask only the one idol question, then build the first block and save it with execute.",
    },
  ];
  return render(fit(sections, MAX_BRIEF_CHARS));
}
