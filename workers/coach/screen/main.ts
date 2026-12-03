import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { SCREEN_TOOL_NAMES, TOOL_NAMES } from "@day24/instructions";
import type { ExerciseView, SetLog, WorkoutItem, WorkoutScreen, WorkoutView } from "../src/contract";

type Metric = "reps" | "load_kg" | "duration_s" | "distance_m";
type Draft = Partial<Record<Metric, number>>;
type Sheet = { kind: "finish"; workoutId: string; asPlanned: boolean } | { kind: "skip"; workoutId: string } | { kind: "move"; workoutId: string };
interface CallResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const STEPS: Record<Metric, number> = { reps: 1, load_kg: 2.5, duration_s: 15, distance_m: 50 };
const UNITS: Record<Metric, string> = { reps: "reps", load_kg: "kg", duration_s: "sec", distance_m: "m" };
const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const state = {
  screen: null as WorkoutScreen | null,
  date: "",
  busy: false,
  drafts: new Map<string, Draft>(),
  sheet: null as Sheet | null,
  finish: { rpe: undefined as number | undefined, pain: undefined as number | undefined, minutes: "", feedback: "" },
  skipReason: "",
  moveTo: "",
  armedSet: null as string | null,
  how: new Map<string, ExerciseView | "loading" | "failed">(),
  openHow: new Set<string>(),
  rest: null as { until: number; total: number; itemId: string } | null,
  freshSet: null as string | null,
};

const root = document.getElementById("root")!;
const toastEl = document.getElementById("toast")!;
const app = new App({ name: "Coach workout screen", version: "0.1.0" }, {}, { autoResize: true });

const h = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const addDays = (date: string, days: number) => new Date(utc(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const dayLabel = (date: string) => {
  const d = utc(date);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
const decimal = (n: number) => String(Math.round(n * 10) / 10);
const seconds = (s: number) => (s < 120 ? `${s} s` : `${decimal(s / 60)} min`);
const metres = (m: number) => (m < 1000 ? `${m} m` : `${decimal(m / 1000)} km`);
const clock = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

function prescription(item: WorkoutItem): string {
  const reps = item.reps_min === null ? null : item.reps_max !== null && item.reps_max !== item.reps_min ? `${item.reps_min}-${item.reps_max}` : `${item.reps_min}`;
  const amount = [reps, item.duration_s !== null && seconds(item.duration_s), item.distance_m !== null && metres(item.distance_m)].filter(Boolean).join(", ");
  let head = amount ? (item.sets !== null ? `${item.sets} × ${amount}` : amount) : item.sets !== null ? `${item.sets} sets` : "";
  if (item.per_side && head) head += " each side";
  if (item.load_kg !== null) head = head ? `${head} at ${item.load_kg} kg` : `${item.load_kg} kg`;
  return [head, item.rest_s !== null && `rest ${seconds(item.rest_s)}`, item.rpe !== null && `RPE ${item.rpe}`, item.tempo && `tempo ${item.tempo}`].filter(Boolean).join(", ");
}

function setText(set: Pick<SetLog, Metric>): string {
  const head = set.reps !== null && set.load_kg !== null ? `${set.reps} × ${set.load_kg} kg` : set.reps !== null ? `${set.reps} reps` : set.load_kg !== null ? `${set.load_kg} kg` : "";
  return [head, set.duration_s !== null && seconds(set.duration_s), set.distance_m !== null && metres(set.distance_m)].filter(Boolean).join(", ");
}

const finished = (w: WorkoutView) => w.status === "done" && (w.rpe !== null || w.minutes !== null || w.pain !== null || w.feedback !== "");
const setsOf = (w: WorkoutView, item: WorkoutItem) => w.sets.filter((set) => set.item_id === item.id).sort((a, b) => a.set_number - b.set_number);
const plannedSets = (w: WorkoutView) => w.items.reduce((sum, item) => sum + Math.max(item.sets ?? 1, setsOf(w, item).length), 0);

function metricsOf(w: WorkoutView, item: WorkoutItem): Metric[] {
  const logged = setsOf(w, item);
  const used = (m: Metric) => item[m === "reps" ? "reps_min" : m] !== null || logged.some((set) => set[m] !== null);
  const metrics = (["reps", "load_kg", "duration_s", "distance_m"] as Metric[]).filter(used);
  return metrics.length ? metrics : ["reps"];
}

function draftFor(w: WorkoutView, item: WorkoutItem): Draft {
  const existing = state.drafts.get(item.id);
  if (existing) return existing;
  const last = setsOf(w, item).at(-1);
  const draft: Draft = {};
  for (const m of metricsOf(w, item)) {
    const planned = m === "reps" ? (item.reps_max ?? item.reps_min) : item[m];
    const value = last?.[m] ?? planned;
    if (value !== null && value !== undefined) draft[m] = value;
  }
  state.drafts.set(item.id, draft);
  return draft;
}

function toast(message: string, error = false): void {
  toastEl.textContent = message;
  toastEl.className = `toast${error ? " error" : ""}`;
  clearTimeout((toast as unknown as { timer?: number }).timer);
  (toast as unknown as { timer?: number }).timer = window.setTimeout(() => toastEl.classList.add("hidden"), error ? 6000 : 2500);
}

const resultText = (result: CallResult) => (result.content ?? []).map((part) => part.text ?? "").join("\n").trim();

async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const result = (await app.callServerTool({ name, arguments: args })) as CallResult;
  if (result.isError) throw new Error(resultText(result) || "That didn't save. Try again.");
  return result;
}

/** Runs one tap against the server and redraws from what it sends back, so the screen always shows what was saved. */
async function act(name: string, args: Record<string, unknown>, after?: (screen: WorkoutScreen) => void): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    const screen = (await call(name, args)).structuredContent as unknown as WorkoutScreen;
    state.sheet = null;
    state.armedSet = null;
    state.freshSet = null;
    show(screen, screen.date);
    after?.(screen);
    void tellModel();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  } finally {
    state.busy = false;
    render();
  }
}

function show(screen: WorkoutScreen, date = screen.date): void {
  state.screen = screen;
  state.date = date;
  state.drafts.clear();
}

async function openDate(date: string): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    show((await call(TOOL_NAMES.showWorkout, { date })).structuredContent as unknown as WorkoutScreen);
    void tellModel();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  } finally {
    state.busy = false;
    render();
  }
}

function workoutsOn(date: string): WorkoutView[] {
  return state.screen?.week?.workouts.filter((w) => w.date === date) ?? [];
}

function describeForModel(): string {
  const screen = state.screen;
  if (!screen) return "";
  const lines = [`The person has the Coach workout screen open on ${dayLabel(state.date)} (${state.date}). What they tap there is already saved, so don't log it again.`];
  const workouts = workoutsOn(state.date);
  if (!workouts.length) lines.push("Nothing is planned that day.");
  for (const w of workouts) {
    const status = finished(w) ? "finished" : w.status === "done" ? "in progress" : w.status;
    const effort = [w.rpe !== null && `RPE ${w.rpe}`, w.minutes !== null && `${w.minutes} min`, w.pain !== null && `pain ${w.pain}/10`, w.feedback && `"${w.feedback}"`].filter(Boolean).join(", ");
    const sets = w.items.length ? `, ${w.sets.length} of ${plannedSets(w)} sets logged` : "";
    lines.push(`- ${w.title} (${w.id}), ${status}${sets}${effort ? `. ${effort}` : ""}.`);
    for (const [name, sets] of Map.groupBy(w.sets, (set) => set.exercise_name)) {
      lines.push(`  ${name}: ${sets.map((set) => setText(set) + (set.pain ? ` (pain ${set.pain}/10)` : "")).join("; ")}`);
    }
  }
  return lines.join("\n");
}

async function tellModel(): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  await app.updateModelContext({ content: [{ type: "text", text: describeForModel() }] }).catch(() => {});
}

async function tellChat(text: string): Promise<void> {
  if (!app.getHostCapabilities()?.message) return;
  await app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => {});
}

function renderPlate(w: WorkoutView, set: SetLog | null, index: number, next: boolean): string {
  if (!set) return `<span class="plate${next ? " next" : ""}" aria-label="Set ${index + 1}, not done"><strong>${index + 1}</strong></span>`;
  const armed = state.armedSet === set.id;
  const [top, bottom] =
    set.reps !== null ? [String(set.reps), set.load_kg !== null ? `${set.load_kg} kg` : "reps"] : set.load_kg !== null ? [String(set.load_kg), "kg"] : set.duration_s !== null ? [seconds(set.duration_s), ""] : [set.distance_m !== null ? metres(set.distance_m) : "", ""];
  return `<button class="plate logged${set.pain ? " pained" : ""}${set.id === state.freshSet ? " fresh" : ""}" data-act="arm" data-set="${set.id}" data-workout="${w.id}" ${state.busy ? "disabled" : ""}
    aria-label="Set ${set.set_number}: ${h(setText(set))}. ${armed ? "Tap again to undo" : "Tap to undo"}">${armed ? "<strong>Undo</strong>" : `<strong class="num">${h(top)}</strong><span class="num">${h(bottom)}</span>`}</button>`;
}

function renderStepper(itemId: string, metric: Metric, value: number | undefined): string {
  return `<div class="step"><button data-act="step" data-item="${itemId}" data-metric="${metric}" data-dir="-1" aria-label="Less ${UNITS[metric]}">−</button>
    <input class="num" type="number" inputmode="decimal" min="0" step="any" data-item="${itemId}" data-metric="${metric}" value="${value ?? ""}" aria-label="${UNITS[metric]}">
    <label>${UNITS[metric]}</label><button data-act="step" data-item="${itemId}" data-metric="${metric}" data-dir="1" aria-label="More ${UNITS[metric]}">+</button></div>`;
}

function renderHow(slug: string): string {
  if (!state.openHow.has(slug)) return "";
  const found = state.how.get(slug);
  if (!found || found === "loading") return `<div class="how muted">Loading how to do it…</div>`;
  if (found === "failed") return `<div class="how muted">Couldn't load this one. Ask the coach in the chat.</div>`;
  const steps = found.instructions.length ? `<ol>${found.instructions.map((s) => `<li>${h(s)}</li>`).join("")}</ol>` : "";
  const cues = found.cues.length ? `<p class="small muted" style="margin:8px 0 0">Cues: ${found.cues.map(h).join(". ")}</p>` : "";
  return `<div class="how">${h(found.overview)}${steps}${cues}</div>`;
}

function renderItem(w: WorkoutView, item: WorkoutItem, tag: string): string {
  const logged = setsOf(w, item);
  const planned = item.sets ?? Math.max(1, logged.length);
  const canLog = w.status !== "skipped" && w.kind !== "rest" && !finished(w);
  const plates = Array.from({ length: Math.max(planned, logged.length) }, (_, i) => renderPlate(w, logged[i] ?? null, i, canLog && i === logged.length));
  const warnings = state.screen?.warnings.filter((warning) => warning.item_id === item.id) ?? [];
  const flag = warnings.length ? ` <em>Watch it: ${h(warnings.map((warning) => warning.injury_title).join(", "))}</em>` : "";
  const note = item.note ? `<p class="rx">${h(item.note)}</p>` : "";
  let logger = "";
  if (canLog) {
    const draft = draftFor(w, item);
    const steppers = metricsOf(w, item).map((m) => renderStepper(item.id, m, draft[m])).join("");
    const extra = logged.length >= planned;
    logger = `<div class="logger">${steppers}<button class="go${extra ? " quiet" : ""}" data-act="log" data-item="${item.id}" data-workout="${w.id}" ${state.busy ? "disabled" : ""}>${extra ? "Log an extra set" : `Log set ${logged.length + 1}`}</button></div>`;
  }
  if (state.rest?.itemId === item.id) {
    logger += `<div class="rest" role="timer" aria-label="Rest"><span class="clock num" id="rest-clock">${clock(state.rest.until - Date.now())}</span><span class="bar"><i id="rest-bar"></i></span><button data-act="rest-done">Skip rest</button></div>`;
  }
  return `<div class="item">
    <div class="ihead">${tag ? `<span class="tag">${h(tag)}</span>` : ""}<button class="name" data-act="how" data-slug="${h(item.exercise_slug)}" aria-expanded="${state.openHow.has(item.exercise_slug)}">${h(item.exercise_name)}</button></div>
    <p class="rx">${h(prescription(item))}${flag}</p>${note}${renderHow(item.exercise_slug)}
    <div class="plates">${plates.join("")}</div>${logger}</div>`;
}

/** Items sharing a block label are one stage, like a superset, numbered A1, A2. Items with no label stand alone. */
function renderStages(w: WorkoutView): string {
  const stages: { block: string | null; items: WorkoutItem[] }[] = [];
  for (const item of w.items) {
    const last = stages.at(-1);
    if (item.block && last?.block === item.block) last.items.push(item);
    else stages.push({ block: item.block, items: [item] });
  }
  return stages
    .map(({ block, items }) => {
      const superset = block !== null && items.length > 1;
      const inner = items.map((item, i) => renderItem(w, item, block ? `${block}${items.length > 1 ? i + 1 : ""}` : "")).join("");
      return `<section class="block${superset ? " superset" : ""}">${superset ? `<p class="blabel">Superset ${h(block)}: alternate sets</p>` : ""}${inner}</section>`;
    })
    .join("");
}

function scale(name: "rpe" | "pain", from: number, to: number, picked: number | undefined): string {
  const buttons = [];
  for (let n = from; n <= to; n++) buttons.push(`<button data-act="pick" data-field="${name}" data-value="${n}" aria-pressed="${picked === n}">${n}</button>`);
  return `<div class="scale${to - from === 10 ? " eleven" : ""}" role="group">${buttons.join("")}</div>`;
}

/** The other days in its week, starting from today, since moving a session is mostly about putting it off. */
function moveDays(w: WorkoutView): string[] {
  const days = Array.from({ length: 7 }, (_, i) => addDays(w.week_start, i)).filter((d) => d !== w.date);
  const today = state.screen?.today ?? "";
  return [...days.filter((d) => d >= today), ...days.filter((d) => d < today)];
}

function renderSheet(w: WorkoutView): string {
  const sheet = state.sheet;
  if (!sheet || sheet.workoutId !== w.id) return "";
  const busy = state.busy ? "disabled" : "";
  if (sheet.kind === "finish") {
    const f = state.finish;
    return `<div class="sheet"><h3>${sheet.asPlanned ? "Done as planned. How did it go?" : "How did it go?"}</h3>
      <div class="field"><span>How hard was it, 1 to 10</span>${scale("rpe", 1, 10, f.rpe)}</div>
      <div class="field"><span>Any pain? 0 is none</span>${scale("pain", 0, 10, f.pain)}</div>
      <label class="field"><span>Minutes</span><input type="number" inputmode="numeric" min="1" max="600" data-field="minutes" value="${h(f.minutes)}"></label>
      <label class="field"><span>How it felt, in your words</span><textarea data-field="feedback" maxlength="1000">${h(f.feedback)}</textarea></label>
      <div class="row"><button class="go" data-act="finish" ${busy}>Finish workout</button><button class="go quiet" data-act="close">Cancel</button></div></div>`;
  }
  if (sheet.kind === "skip") {
    return `<div class="sheet"><h3>Skip ${h(w.title)}?</h3>
      <label class="field"><span>Why, if you want to say</span><textarea data-field="skip" maxlength="1000">${h(state.skipReason)}</textarea></label>
      <div class="row"><button class="go" data-act="skip" ${busy}>Skip workout</button><button class="go quiet" data-act="close">Cancel</button></div></div>`;
  }
  const days = moveDays(w);
  const target = state.moveTo || days[0];
  return `<div class="sheet"><h3>Move ${h(w.title)}</h3>
    <label class="field"><span>To</span><select data-field="move">${days.map((d) => `<option value="${d}" ${d === target ? "selected" : ""}>${dayLabel(d)}</option>`).join("")}</select></label>
    <div class="row"><button class="go" data-act="move" ${busy}>Move workout</button><button class="go quiet" data-act="close">Cancel</button></div></div>`;
}

function renderActions(w: WorkoutView): string {
  const busy = state.busy ? "disabled" : "";
  const buttons: string[] = [];
  let summary = "";
  if (w.status === "skipped") {
    summary = `<div class="summary skipped"><strong>Skipped.</strong>${w.feedback ? ` ${h(w.feedback)}` : ""}</div>`;
    buttons.push(`<button class="go" data-act="restore" data-workout="${w.id}" ${busy}>Put it back</button>`, `<button class="go quiet" data-act="open-move" data-workout="${w.id}">Move</button>`);
  } else if (finished(w)) {
    const effort = [w.rpe !== null && `RPE ${w.rpe}`, w.minutes !== null && `${w.minutes} min`, w.pain ? `pain ${w.pain}/10` : null].filter(Boolean).join(", ");
    summary = `<div class="summary"><strong>Finished${effort ? `: ${h(effort)}` : ""}.</strong>${w.feedback ? ` “${h(w.feedback)}”` : ""}</div>`;
    buttons.push(`<button class="go quiet" data-act="open-finish" data-workout="${w.id}">Change how it went</button>`);
  } else if (w.kind === "rest") {
    summary = `<div class="summary skipped">Rest day. Recovery is training too.</div>`;
  } else if (w.status === "done") {
    buttons.push(`<button class="go" data-act="open-finish" data-workout="${w.id}">Finish workout</button>`);
  } else {
    if (w.items.length) buttons.push(`<button class="go" data-act="open-finish" data-workout="${w.id}" data-planned="1">Did it all as planned</button>`);
    else buttons.push(`<button class="go" data-act="open-finish" data-workout="${w.id}">Mark it done</button>`);
    buttons.push(`<button class="go quiet" data-act="open-skip" data-workout="${w.id}">Skip</button>`, `<button class="go quiet" data-act="open-move" data-workout="${w.id}">Move</button>`);
  }
  return `${summary}${buttons.length && !state.sheet ? `<div class="actions">${buttons.join("")}</div>` : ""}`;
}

function renderWorkout(w: WorkoutView): string {
  const status = finished(w) ? "Finished" : w.status === "done" ? "In progress" : w.status === "skipped" ? "Skipped" : null;
  const meta = [w.kind, w.est_minutes !== null && `about ${w.est_minutes} min`, w.items.length && `${w.sets.length} of ${plannedSets(w)} sets`].filter(Boolean).join(", ");
  const loose = w.sets.filter((set) => !set.item_id);
  const extra = loose.length ? `<p class="rx" style="margin-top:16px">Also logged: ${loose.map((set) => `${h(set.exercise_name)} ${h(setText(set))}`).join("; ")}</p>` : "";
  return `<article class="workout">
    <header class="whead"><h2>${h(w.title)}${status ? `<span class="status${w.status === "done" ? " done" : ""}">${status}</span>` : ""}</h2><p class="muted small">${h(meta)}</p></header>
    ${w.notes ? `<p class="notes">${h(w.notes)}</p>` : ""}
    ${renderStages(w)}${extra}${renderActions(w)}${renderSheet(w)}</article>`;
}

function renderWeekStrip(screen: WorkoutScreen): string {
  return `<nav class="days" aria-label="Days this week">${Array.from({ length: 7 }, (_, i) => {
    const date = addDays(screen.week_start, i);
    const pips = workoutsOn(date)
      .slice(0, 3)
      .map((w) => `<i class="pip ${w.status}"></i>`)
      .join("");
    return `<button class="day${date === screen.today ? " today" : ""}" data-act="day" data-date="${date}" aria-pressed="${date === state.date}" aria-label="${dayLabel(date)}">
      <small>${DAY_LETTERS[i]}</small><b class="num">${utc(date).getUTCDate()}</b><span class="pips">${pips}</span></button>`;
  }).join("")}</nav>`;
}

function render(): void {
  const screen = state.screen;
  if (!screen) return;
  const ctx = app.getHostContext();
  const canFull = ctx?.availableDisplayModes?.includes("fullscreen");
  const full = ctx?.displayMode === "fullscreen";
  const program = screen.week?.program?.title;
  const week = `Week of ${dayLabel(screen.week_start)}`;
  const flags = screen.injuries.length ? `<div class="flags">${screen.injuries.map((i) => `<span class="flag">Working around: ${h(i.title)}</span>`).join("")}</div>` : "";
  const workouts = workoutsOn(state.date);
  let body: string;
  if (!screen.week || !screen.week.workouts.length) {
    const thisWeek = screen.week_start <= screen.today && screen.today <= addDays(screen.week_start, 6);
    body = `<div class="empty"><h2>No plan for this week</h2><p class="muted">Your coach plans one week at a time.</p>${thisWeek ? `<button class="go" data-act="ask-plan">Ask the coach to plan it</button>` : ""}</div>`;
  } else if (!workouts.length) {
    body = `<div class="empty"><h2>Nothing on ${dayLabel(state.date)}</h2><p class="muted">${state.date === screen.today ? "A day off. Pick another day to see what's coming." : "Pick another day to see its session."}</p></div>`;
  } else {
    body = workouts.map(renderWorkout).join("");
  }
  const focus = screen.week?.focus ? `<p class="muted small focus">${h(screen.week.focus)}</p>` : "";
  root.innerHTML = `<div class="top"><button class="icon" data-act="week" data-dir="-1" aria-label="Previous week" ${state.busy ? "disabled" : ""}>‹</button>
    <h1>${h(program ?? week)}${program ? `<small class="muted">${week}</small>` : ""}</h1>
    <button class="icon" data-act="week" data-dir="1" aria-label="Next week" ${state.busy ? "disabled" : ""}>›</button>
    ${canFull ? `<button class="icon" data-act="full" aria-label="${full ? "Back to the chat" : "Full screen"}">${full ? "⤡" : "⤢"}</button>` : ""}</div>
    ${focus}${renderWeekStrip(screen)}${flags}${body}`;
  state.freshSet = null;
  tickRest();
}

let restTimer = 0;
function tickRest(): void {
  window.clearInterval(restTimer);
  if (!state.rest) return;
  const update = () => {
    if (!state.rest) return;
    const left = state.rest.until - Date.now();
    const clockEl = document.getElementById("rest-clock");
    const bar = document.getElementById("rest-bar");
    if (clockEl) clockEl.textContent = clock(left);
    if (bar) bar.style.transform = `scaleX(${Math.max(0, left / state.rest.total)})`;
    if (left <= 0) {
      state.rest = null;
      navigator.vibrate?.(300);
      toast("Rest's up. Next set.");
      render();
    }
  };
  update();
  restTimer = window.setInterval(update, 250);
}

function findWorkout(id: string): WorkoutView | undefined {
  return state.screen?.week?.workouts.find((w) => w.id === id);
}

function itemById(id: string): [WorkoutView, WorkoutItem] | undefined {
  for (const w of state.screen?.week?.workouts ?? []) {
    const item = w.items.find((candidate) => candidate.id === id);
    if (item) return [w, item];
  }
}

async function loadHow(slug: string): Promise<void> {
  state.how.set(slug, "loading");
  render();
  try {
    const result = await call(TOOL_NAMES.getExercise, { slug });
    state.how.set(slug, (result.structuredContent as { exercise: ExerciseView }).exercise);
  } catch {
    state.how.set(slug, "failed");
  }
  render();
}

function openFinish(w: WorkoutView, asPlanned: boolean): void {
  state.sheet = { kind: "finish", workoutId: w.id, asPlanned };
  state.finish = { rpe: w.rpe ?? undefined, pain: w.pain ?? undefined, minutes: w.minutes?.toString() ?? w.est_minutes?.toString() ?? "", feedback: w.feedback };
}

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || !state.screen) return;
  const { act: action, workout = "", item = "", set = "", date = "", slug = "" } = el.dataset;
  const w = findWorkout(workout);
  switch (action) {
    case "day":
      state.date = date;
      state.sheet = null;
      render();
      void tellModel();
      return;
    case "week":
      void openDate(addDays(state.screen.week_start, 7 * Number(el.dataset.dir)));
      return;
    case "full":
      void app.requestDisplayMode({ mode: app.getHostContext()?.displayMode === "fullscreen" ? "inline" : "fullscreen" }).then(render, () => {});
      return;
    case "how":
      if (state.openHow.delete(slug)) render();
      else {
        state.openHow.add(slug);
        if (state.how.get(slug) && state.how.get(slug) !== "failed") render();
        else void loadHow(slug);
      }
      return;
    case "step": {
      const metric = el.dataset.metric as Metric;
      const found = itemById(item);
      if (!found) return;
      const draft = draftFor(...found);
      draft[metric] = Math.max(0, Math.round(((draft[metric] ?? 0) + STEPS[metric] * Number(el.dataset.dir)) * 10) / 10);
      render();
      return;
    }
    case "log": {
      const found = itemById(item);
      if (!found) return;
      const draft = draftFor(...found);
      const values = Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined && Number.isFinite(value)));
      if (!Object.keys(values).length) return toast("Add reps, load, time or distance first.", true);
      const restFor = found[1].rest_s;
      void act(SCREEN_TOOL_NAMES.logSet, { item_id: item, ...values }, (screen) => {
        state.freshSet = screen.week?.workouts.flatMap((w) => w.sets).filter((set) => set.item_id === item).at(-1)?.id ?? null;
        state.rest = restFor ? { until: Date.now() + restFor * 1000, total: restFor * 1000, itemId: item } : null;
      });
      return;
    }
    case "arm":
      if (state.armedSet === set) void act(SCREEN_TOOL_NAMES.undoSet, { set_id: set });
      else {
        state.armedSet = set;
        render();
        window.setTimeout(() => {
          if (state.armedSet === set) {
            state.armedSet = null;
            render();
          }
        }, 3000);
      }
      return;
    case "open-finish":
      if (w) openFinish(w, el.dataset.planned === "1");
      render();
      return;
    case "open-skip":
      state.sheet = { kind: "skip", workoutId: workout };
      state.skipReason = "";
      render();
      return;
    case "open-move":
      state.sheet = { kind: "move", workoutId: workout };
      state.moveTo = "";
      render();
      return;
    case "close":
      state.sheet = null;
      render();
      return;
    case "pick": {
      const field = el.dataset.field as "rpe" | "pain";
      const value = Number(el.dataset.value);
      state.finish[field] = state.finish[field] === value ? undefined : value;
      render();
      return;
    }
    case "finish": {
      const sheet = state.sheet;
      if (sheet?.kind !== "finish") return;
      const target = findWorkout(sheet.workoutId)!;
      const f = state.finish;
      const minutes = Number.parseInt(f.minutes, 10);
      const args = {
        workout_id: sheet.workoutId,
        ...(sheet.asPlanned ? { as_planned: true } : {}),
        ...(f.rpe !== undefined ? { rpe: f.rpe } : {}),
        ...(f.pain !== undefined ? { pain: f.pain } : {}),
        ...(minutes > 0 ? { minutes } : {}),
        ...(f.feedback.trim() ? { feedback: f.feedback.trim() } : {}),
      };
      const wasFinished = finished(target);
      void act(SCREEN_TOOL_NAMES.finishWorkout, args, (screen) => {
        state.rest = null;
        const done = screen.week?.workouts.find((x) => x.id === sheet.workoutId);
        if (!done) return;
        toast(wasFinished ? "Saved." : "Workout logged. Nice work.");
        const effort = [args.rpe !== undefined && `RPE ${args.rpe}`, args.minutes && `${args.minutes} min`, args.pain ? `pain ${args.pain}/10` : null].filter(Boolean).join(", ");
        const words = args.feedback ? ` ${args.feedback}` : "";
        void tellChat(`${wasFinished ? "I've updated how" : "Just finished"} ${done.title}${wasFinished ? " went" : ""}: ${done.sets.length} sets${effort ? `, ${effort}` : ""}.${words}`);
      });
      return;
    }
    case "skip": {
      const reason = state.skipReason.trim();
      const title = w?.title ?? findWorkout(state.sheet?.workoutId ?? "")?.title ?? "it";
      const id = state.sheet?.workoutId ?? "";
      void act(SCREEN_TOOL_NAMES.skipWorkout, { workout_id: id, ...(reason ? { reason } : {}) }, () => {
        void tellChat(`I'm skipping ${title}.${reason ? ` ${reason}` : ""}`);
      });
      return;
    }
    case "restore":
      void act(SCREEN_TOOL_NAMES.restoreWorkout, { workout_id: workout });
      return;
    case "move": {
      const sheet = state.sheet;
      if (sheet?.kind !== "move") return;
      const target = findWorkout(sheet.workoutId)!;
      const to = state.moveTo || moveDays(target)[0];
      void act(SCREEN_TOOL_NAMES.moveWorkout, { workout_id: sheet.workoutId, date: to }, () => toast(`Moved to ${dayLabel(to)}.`));
      return;
    }
    case "rest-done":
      state.rest = null;
      render();
      return;
    case "ask-plan":
      void tellChat("Plan this week for me.");
      return;
  }
});

root.addEventListener("input", (event) => {
  const el = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const { item, metric, field } = el.dataset;
  if (item && metric) {
    const found = itemById(item);
    if (!found) return;
    const value = Number.parseFloat(el.value);
    draftFor(...found)[metric as Metric] = Number.isFinite(value) ? value : undefined;
  } else if (field === "minutes" || field === "feedback") state.finish[field] = el.value;
  else if (field === "skip") state.skipReason = el.value;
  else if (field === "move") state.moveTo = el.value;
});

function applyContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

let refreshed = false;
app.ontoolresult = (result) => {
  const screen = result.structuredContent as unknown as WorkoutScreen | undefined;
  if (result.isError || !screen?.week_start) {
    root.innerHTML = `<div class="empty"><h2>Couldn't open the workout</h2><p class="muted">${h(resultText(result as CallResult) || "Ask the coach to try again.")}</p></div>`;
    return;
  }
  show(screen);
  render();
  void tellModel();
  // An old message replays the result it was sent with, so fetch the day again to show what's saved now.
  if (!refreshed) {
    refreshed = true;
    void call(TOOL_NAMES.showWorkout, { date: screen.date })
      .then((fresh) => {
        if (state.busy) return;
        show(fresh.structuredContent as unknown as WorkoutScreen, state.date);
        render();
      })
      .catch(() => {});
  }
};
app.ontoolcancelled = () => {
  if (!state.screen) root.innerHTML = `<div class="empty"><h2>Cancelled</h2><p class="muted">Ask the coach to show your workout again.</p></div>`;
};
app.onhostcontextchanged = (ctx) => {
  applyContext(ctx as McpUiHostContext);
  render();
};

app.connect().then(
  () => applyContext(app.getHostContext()),
  () => {
    root.innerHTML = `<div class="empty"><h2>This screen needs the chat</h2><p class="muted">Open it from Claude or ChatGPT with the Coach connector.</p></div>`;
  },
);
