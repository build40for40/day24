import { DurableObject } from "cloudflare:workers";
import { addCustomExercise, conflicts, findExercise, listCustomExercises, searchExercises, warningsFor } from "./catalog";
import { createClient, REFLECTION_TIMEOUT_MS, reflectionModel } from "./claude";
import { consolidateIfDue } from "./consolidation";
import {
  coachError,
  CONFLICT_STATUSES,
  isCoachError,
  type CoachError,
  type EditPageInput,
  type ExerciseHit,
  type ExerciseInput,
  type ExerciseQuery,
  type ExerciseView,
  type History,
  type HistoryQuery,
  type Injury,
  type InjuryInput,
  type InjuryStatus,
  type InjuryWarning,
  type LogSetInput,
  type LogSetResult,
  type LogWorkoutInput,
  type NoteKind,
  type NoteSummary,
  type NoteVersion,
  type NoteView,
  type PageSummary,
  type PlanWeekInput,
  type PlanWeekResult,
  type ProfilePatch,
  type PublicProfile,
  type RecallHit,
  type RememberResult,
  type UpdateInjuryInput,
  type UpdateWorkoutInput,
  type WeekView,
  type WikiCheck,
  type WikiLogKind,
  type WikiPage,
  type WorkoutResult,
  type WorkoutScreen,
  type WorkoutView,
} from "./contract";
import { buildBrief } from "./memory/brief";
import { listInjuries, logInjury, updateInjury } from "./memory/injuries";
import { getProfile, remember, saveProfile, seedUserMd, updateAbout } from "./memory/profile";
import { rebuildRecallIndex, recall, setRecallStrategy } from "./memory/recall";
import { getNote, listNotes, restoreVersion, versionsOf } from "./memory/vault";
import * as wiki from "./memory/wiki";
import { dueReflections, errorCode, nextReflectionAt, reflectDue } from "./reflection";
import { migrate, RECALL_INDEX_VERSION, WIKI_VERSION } from "./schema";
import { londonDate, weekStartOf } from "./time";
import * as training from "./training";
import { lintWikiIfDue } from "./wiki-lint";

const RECENT_IN_BRIEF = 3;

export interface ExerciseResult {
  exercise: ExerciseView;
  warnings: InjuryWarning[];
}

export interface InjuryResult {
  injury: Injury;
  warnings: InjuryWarning[];
}

export interface WeekResult {
  week_start: string;
  today: string;
  week: WeekView | null;
}

export interface MePatch {
  about?: string;
  profile?: ProfilePatch;
}

/** One person's coach: their plan, their log and what the coach remembers about them, in this object's own SQLite. */
export class UserCoach extends DurableObject<Env> {
  private ready = false;

  get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** Migrates the database the first time this instance is used, gives a new person an empty USER.md, backfills a new recall index and seeds the wiki. Safe to call from every method. */
  init(): void {
    if (this.ready) return;
    this.ctx.storage.transactionSync(() => {
      const at = new Date();
      const now = at.toISOString();
      const from = migrate(this.sql, now);
      if (from === 0) seedUserMd(this.sql, now);
      else if (from < RECALL_INDEX_VERSION) rebuildRecallIndex(this.sql);
      if (from < WIKI_VERSION) wiki.seedWiki(this.sql, at);
    });
    this.ready = true;
  }

  /** Deletes everything this object holds: every table, every version and the alarm. */
  async wipe(): Promise<void> {
    // From compatibility date 2026-02-24 deleteAll() clears the alarm too, so nothing wakes the empty object and seeds it again.
    await this.ctx.storage.deleteAll();
    this.ready = false;
  }

  private read<T>(fn: (sql: SqlStorage) => T): T {
    this.init();
    return fn(this.sql);
  }

  private write<T>(fn: (sql: SqlStorage) => T): T {
    this.init();
    return this.ctx.storage.transactionSync(() => fn(this.sql));
  }

  private injuries(): Injury[] {
    return listInjuries(this.sql, CONFLICT_STATUSES);
  }

  getBrief(): string {
    this.ctx.waitUntil(this.armAlarmIfIdle());
    return this.read((sql) => {
      const now = new Date();
      const today = londonDate(now);
      const weekStart = weekStartOf(today);
      return buildBrief(
        sql,
        {
          today: training.workoutsOn(sql, today).map(training.renderWorkout).join("\n\n"),
          week: training.renderWeekGlance(training.getWeek(sql, weekStart), weekStart),
          recent: training.recentLogged(sql, RECENT_IN_BRIEF).map(training.renderWorkoutLine).join("\n"),
        },
        now,
      );
    });
  }

  getProfile(): PublicProfile {
    return this.read(getProfile);
  }

  saveProfile(patch: ProfilePatch, actor: "mcp" | "user"): PublicProfile | CoachError {
    return this.write((sql) => saveProfile(sql, patch, new Date().toISOString(), actor));
  }

  /** The profile fields first, since they can fail, then their own words. */
  updateMe({ about, profile }: MePatch): PublicProfile | CoachError {
    return this.write((sql) => {
      const now = new Date().toISOString();
      if (profile && Object.keys(profile).length) {
        const saved = saveProfile(sql, profile, now, "user");
        if (isCoachError(saved)) return saved;
      }
      return about === undefined ? getProfile(sql) : updateAbout(sql, about, now);
    });
  }

  remember(fact: string): RememberResult {
    return this.write((sql) => remember(sql, fact, new Date()));
  }

  recall(query: string): Promise<RecallHit[]> {
    return this.read((sql) => recall(sql, query, this.env.RECALL_STRATEGY));
  }

  /** Picks this person's recall strategy by name, or with null goes back to the Worker's RECALL_STRATEGY. */
  setRecallStrategy(name: string | null): void {
    this.write((sql) => setRecallStrategy(sql, name));
  }

  searchExercises(query: ExerciseQuery): ExerciseHit[] {
    return this.read((sql) => searchExercises(query, listCustomExercises(sql), this.injuries()));
  }

  getExercise(slug: string): ExerciseResult | CoachError {
    return this.read((sql) => {
      const exercise = findExercise(sql, slug);
      if (!exercise) return coachError("exercise_not_found", `No exercise ${slug}. Use search_exercises to find one.`);
      return { exercise, warnings: conflicts(exercise, this.injuries()) };
    });
  }

  addExercise(input: ExerciseInput): ExerciseResult | CoachError {
    return this.write((sql) => {
      const exercise = addCustomExercise(sql, input, new Date().toISOString());
      if (isCoachError(exercise)) return exercise;
      return { exercise, warnings: conflicts(exercise, this.injuries()) };
    });
  }

  logInjury(input: InjuryInput): InjuryResult {
    return this.write((sql) => {
      const now = new Date();
      const injury = logInjury(sql, input, now);
      const planned = training.plannedExercises(sql, weekStartOf(londonDate(now)));
      return { injury, warnings: warningsFor(planned, [injury]) };
    });
  }

  updateInjury(input: UpdateInjuryInput): Injury | CoachError {
    return this.write((sql) => updateInjury(sql, input, new Date()));
  }

  listInjuries(statuses?: readonly InjuryStatus[]): Injury[] {
    return this.read((sql) => listInjuries(sql, statuses));
  }

  planWeek(input: PlanWeekInput): PlanWeekResult | CoachError {
    return this.write((sql) => training.planWeek(sql, input, this.injuries(), new Date()));
  }

  /** The week holding `weekStart` (any date in it), or this week. */
  getWeek(weekStart?: string): WeekResult {
    return this.read((sql) => {
      const today = londonDate(new Date());
      const monday = weekStartOf(weekStart ?? today);
      return { week_start: monday, today, week: training.getWeek(sql, monday) };
    });
  }

  /** The workout screen for one day, today by default: its whole week, with what active injuries flag in the plan. */
  getWorkoutScreen(date?: string): WorkoutScreen {
    return this.read((sql) => {
      const today = londonDate(new Date());
      const day = date ?? today;
      const monday = weekStartOf(day);
      const injuries = this.injuries();
      return {
        today,
        date: day,
        week_start: monday,
        week: training.getWeek(sql, monday),
        next: training.nextWorkout(sql, day, injuries),
        injuries: injuries.map(({ id, title, status, areas, side }) => ({ id, title, status, areas, side })),
        warnings: warningsFor(training.plannedExercises(sql, monday), injuries),
      };
    });
  }

  getWorkout(id: string): WorkoutView | CoachError {
    return this.read((sql) => training.getWorkout(sql, id) ?? coachError("workout_not_found", `No workout ${id}.`));
  }

  updateWorkout(input: UpdateWorkoutInput): WorkoutResult | CoachError {
    return this.write((sql) => training.updateWorkout(sql, input, this.injuries(), new Date()));
  }

  async logWorkout(input: LogWorkoutInput): Promise<WorkoutView | CoachError> {
    const logged = this.write((sql) => training.logWorkout(sql, input, new Date()));
    if (!isCoachError(logged)) await this.setNextAlarm();
    return logged;
  }

  async logSet(input: LogSetInput): Promise<LogSetResult | CoachError> {
    const logged = this.write((sql) => training.logSet(sql, input, new Date()));
    if (!isCoachError(logged)) await this.setNextAlarm();
    return logged;
  }

  async deleteSet(setId: string): Promise<WorkoutView | CoachError> {
    const workout = this.write((sql) => training.deleteSet(sql, setId, new Date()));
    if (!isCoachError(workout)) await this.setNextAlarm();
    return workout;
  }

  getHistory(query: HistoryQuery): History | CoachError {
    return this.read((sql) => training.getHistory(sql, query, new Date()));
  }

  listNotes(kinds?: readonly NoteKind[]): NoteSummary[] {
    return this.read((sql) => listNotes(sql, kinds));
  }

  getNote(path: string): NoteView | null {
    return this.read((sql) => getNote(sql, path));
  }

  listVersions(path: string): NoteVersion[] {
    return this.read((sql) => versionsOf(sql, path));
  }

  restoreVersion(id: number): string | null {
    return this.write((sql) => restoreVersion(sql, id, new Date().toISOString()));
  }

  /** Any note by path, wiki page or not. */
  readPage(path: string): WikiPage | CoachError {
    return this.read((sql) => wiki.readPage(sql, path));
  }

  /** The notes under a path prefix, wiki/ by default. */
  listPages(prefix?: string): PageSummary[] {
    return this.read((sql) => wiki.listPages(sql, prefix || wiki.WIKI_PREFIX));
  }

  searchPages(query: string): Promise<RecallHit[]> {
    return this.read((sql) => recall(sql, query, this.env.RECALL_STRATEGY, { prefix: wiki.WIKI_PREFIX }));
  }

  writePage({ path, body }: { path: string; body: string }): { path: string; created: boolean } | CoachError {
    return this.write((sql) => wiki.writePage(sql, path, body, new Date().toISOString(), wiki.WIKI_ACTOR));
  }

  editPage(input: EditPageInput): { path: string } | CoachError {
    return this.write((sql) => wiki.editPage(sql, input, new Date().toISOString(), wiki.WIKI_ACTOR));
  }

  movePage({ from, to }: { from: string; to: string }): { from: string; to: string; relinked: string[] } | CoachError {
    return this.write((sql) => wiki.movePage(sql, from, to, new Date().toISOString(), wiki.WIKI_ACTOR));
  }

  removePage(path: string): { path: string; linked_from: string[] } | CoachError {
    return this.write((sql) => wiki.removePage(sql, path, new Date().toISOString(), wiki.WIKI_ACTOR));
  }

  appendLog({ kind, text }: { kind: WikiLogKind; text: string }): { line: string } {
    return this.write((sql) => wiki.appendLog(sql, kind, text, new Date(), wiki.WIKI_ACTOR));
  }

  checkWiki(): WikiCheck {
    return this.read(wiki.checkWiki);
  }

  private async armAlarmIfIdle(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.setNextAlarm();
  }

  /** Sets the alarm for the next reflection, once its quiet time has passed. Without a key nothing would run it, so nothing is set. */
  async setNextAlarm(): Promise<void> {
    // Not ready means wiped mid-alarm: migrating here would bring an empty coach back to life.
    if (!this.env.ANTHROPIC_API_KEY || !this.ready) return;
    const at = nextReflectionAt(this.sql);
    if (at !== null) await this.ctx.storage.setAlarm(Math.max(at, Date.now() + 1_000));
  }

  /** Reflects on what was logged, tidies memory and the wiki when they're due, then sets the next alarm. It never throws, so Cloudflare never retries it. */
  async alarm(): Promise<void> {
    try {
      this.init();
      const now = new Date();
      const apiKey = this.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        console.warn(JSON.stringify({ event: "coach_reflection_skipped", reason: "no_api_key", due: dueReflections(this.sql, now) }));
        return;
      }
      const client = createClient(apiKey, REFLECTION_TIMEOUT_MS);
      const model = reflectionModel(this.env);
      const transaction = <T>(fn: () => T): T => this.ctx.storage.transactionSync(fn);
      await reflectDue(this.sql, transaction, client, model, now);
      await consolidateIfDue(this.sql, transaction, client, model, now);
      await lintWikiIfDue(this.sql, transaction, client, model, now);
    } catch (e) {
      console.error(JSON.stringify({ event: "coach_reflection_failed", stage: "alarm", error: errorCode(e) }));
    }
    await this.setNextAlarm().catch((e) => console.error(JSON.stringify({ event: "coach_reflection_failed", stage: "set_alarm", error: errorCode(e) })));
  }
}
