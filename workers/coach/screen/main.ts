import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { TOOL_NAMES } from "@day24/instructions";
import type { ExerciseView, MuscleTargets, SetLog, WorkoutItem, WorkoutScreen, WorkoutView } from "../src/contract";

type Metric = "reps" | "load_kg" | "duration_s" | "distance_m";
interface CallResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const state = {
  screen: null as WorkoutScreen | null,
  date: "",
  busy: false,
  how: new Map<string, ExerciseView | "loading" | "failed">(),
  openHow: new Set<string>(),
};

const root = document.getElementById("root")!;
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


/** One stopwatch and one rest countdown, for people who know how to train and just don't want to leave the chat for their phone's clock. */
const clockRoot = document.getElementById("clock")!;
const watch = { running: false, startedAt: 0, elapsed: 0 };
const rest = { until: 0, total: 0, state: "idle" as "idle" | "running" | "done" };
const REST_PRESETS = [30, 60, 90, 120, 180];
const mmss = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const watchMs = () => watch.elapsed + (watch.running ? Date.now() - watch.startedAt : 0);

function renderClock(): void {
  clockRoot.innerHTML = `<div class="clocks">
    <div class="clock"><span class="clabel">Stopwatch</span><span class="ctime num" id="watch-time">${mmss(watchMs())}</span>
      <div class="cbtns"><button class="cbtn main" data-clock="watch-toggle">${watch.running ? "Stop" : watchMs() ? "Resume" : "Start"}</button>${watchMs() && !watch.running ? `<button class="cbtn" data-clock="watch-reset">Reset</button>` : ""}</div></div>
    <div class="clock"><span class="clabel">Rest</span><span class="ctime num${rest.state === "done" ? " go" : ""}" id="rest-time">${rest.state === "running" ? mmss(rest.until - Date.now() + 999) : rest.state === "done" ? "Go" : "0:00"}</span>
      <div class="cbtns">${rest.state === "running" ? `<button class="cbtn" data-clock="rest-add">+15 s</button><button class="cbtn main" data-clock="rest-stop">Stop</button>` : REST_PRESETS.map((p) => `<button class="cbtn" data-clock="rest-start" data-s="${p}">${p < 60 ? p : p / 60 + "m"}${p < 60 ? "s" : ""}</button>`).join("")}</div></div></div>`;
}

function tickClock(): void {
  const w = document.getElementById("watch-time");
  if (w) w.textContent = mmss(watchMs());
  if (rest.state === "running") {
    const left = rest.until - Date.now();
    if (left <= 0) {
      rest.state = "done";
      navigator.vibrate?.(300);
      renderClock();
      return;
    }
    const r = document.getElementById("rest-time");
    if (r) r.textContent = mmss(left + 999);
  }
}
window.setInterval(tickClock, 250);

clockRoot.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-clock]");
  if (!el) return;
  switch (el.dataset.clock) {
    case "watch-toggle":
      if (watch.running) {
        watch.elapsed += Date.now() - watch.startedAt;
        watch.running = false;
      } else {
        watch.startedAt = Date.now();
        watch.running = true;
      }
      break;
    case "watch-reset":
      watch.elapsed = 0;
      break;
    case "rest-start": {
      const s = Number(el.dataset.s);
      rest.total = s * 1000;
      rest.until = Date.now() + rest.total;
      rest.state = "running";
      break;
    }
    case "rest-add":
      rest.until += 15_000;
      break;
    case "rest-stop":
      rest.state = "idle";
      break;
  }
  renderClock();
});
renderClock();

const resultText = (result: CallResult) => (result.content ?? []).map((part) => part.text ?? "").join("\n").trim();

async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const result = (await app.callServerTool({ name, arguments: args })) as CallResult;
  if (result.isError) throw new Error(resultText(result) || "That didn't load. Try again.");
  return result;
}

function show(screen: WorkoutScreen, date = screen.date): void {
  state.screen = screen;
  state.date = date;
}

async function openDate(date: string): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    show((await call(TOOL_NAMES.showWorkout, { date })).structuredContent as unknown as WorkoutScreen);
    void tellModel();
  } catch {
    /* stay on the current week */
  } finally {
    state.busy = false;
    render();
  }
}

const workoutsOn = (date: string): WorkoutView[] => state.screen?.week?.workouts.filter((w) => w.date === date) ?? [];

function describeForModel(): string {
  if (!state.screen) return "";
  const lines = [`The person has the Coach routine open on ${dayLabel(state.date)} (${state.date}). It only shows the plan: they tell you what happened in chat, and you log it.`];
  const workouts = workoutsOn(state.date);
  if (!workouts.length) lines.push("Nothing is planned that day.");
  for (const w of workouts) lines.push(`- ${w.title} (${w.id}), ${finished(w) ? "finished" : w.status}, ${w.sets.length} of ${plannedSets(w)} sets logged.`);
  return lines.join("\n");
}

async function tellModel(): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  await app.updateModelContext({ content: [{ type: "text", text: describeForModel() }] }).catch(() => {});
}

function renderHow(slug: string): string {
  if (!state.openHow.has(slug)) return "";
  const found = state.how.get(slug);
  if (!found || found === "loading") return `<div class="how muted">Loading how to do it…</div>`;
  if (found === "failed") return `<div class="how muted">Couldn't load this one. Ask your coach in the chat.</div>`;
  const steps = found.instructions.length ? `<ol>${found.instructions.map((s) => `<li>${h(s)}</li>`).join("")}</ol>` : "";
  const cues = found.cues.length ? `<p class="cues">Cues: ${found.cues.map(h).join(". ")}</p>` : "";
  return `<div class="how">${h(found.overview)}${steps}${cues}</div>`;
}

/** What they told the coach about this exercise: load and how it felt, in their words, as plain lines. */
function renderLogged(w: WorkoutView, item: WorkoutItem): string {
  const sets = setsOf(w, item);
  if (!sets.length) return "";
  const lines = sets.map((set) => {
    const bits = [setText(set), set.rpe !== null && `RPE ${set.rpe}`, set.pain ? `pain ${set.pain}/10` : null].filter(Boolean).join(", ");
    return `<li><span class="num">${h(bits || `Set ${set.set_number}`)}</span>${set.note ? ` <em>${h(set.note)}</em>` : ""}</li>`;
  });
  return `<ul class="logged" aria-label="What you did">${lines.join("")}</ul>`;
}

function renderItem(w: WorkoutView, item: WorkoutItem, tag: string): string {
  const warnings = state.screen?.warnings.filter((warning) => warning.item_id === item.id) ?? [];
  const watch = warnings.length ? `<p class="watch">Watch it: ${h(warnings.map((warning) => warning.injury_title).join(", "))}</p>` : "";
  const note = item.note ? `<p class="note">${h(item.note)}</p>` : "";
  return `<li class="item">
    <div class="ihead">${tag ? `<span class="tag">${h(tag)}</span>` : ""}<button class="name" data-act="how" data-slug="${h(item.exercise_slug)}" aria-expanded="${state.openHow.has(item.exercise_slug)}">${h(item.exercise_name)}</button></div>
    <p class="rx num">${h(prescription(item))}</p>${note}${watch}${renderHow(item.exercise_slug)}${renderLogged(w, item)}</li>`;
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
      return `<section class="block${superset ? " superset" : ""}">${superset ? `<p class="blabel">Superset ${h(block)}, alternate sets</p>` : ""}<ol>${inner}</ol></section>`;
    })
    .join("");
}


type Region = { muscles: string[]; shape: string; mirror?: boolean };
/** A stylised body, drawn for the right side and mirrored. Regions name the muscles they light up. */
const FRONT: Region[] = [
  { muscles: ["neck"], shape: `<rect x="54" y="32" width="12" height="11" rx="4"/>`, mirror: false },
  { muscles: ["front_delts", "side_delts", "rotator_cuff"], shape: `<ellipse cx="80" cy="53" rx="10" ry="9"/>` },
  { muscles: ["chest"], shape: `<path d="M61 50 H77 Q80 62 76 76 H61 Z"/>` },
  { muscles: ["serratus"], shape: `<rect x="74" y="78" width="6" height="18" rx="3"/>` },
  { muscles: ["abs"], shape: `<rect x="61" y="78" width="11" height="40" rx="3"/>` },
  { muscles: ["obliques"], shape: `<path d="M73 80 H79 L77 116 H73 Z"/>` },
  { muscles: ["biceps"], shape: `<ellipse cx="89" cy="77" rx="6" ry="14"/>` },
  { muscles: ["forearms"], shape: `<ellipse cx="94" cy="108" rx="5" ry="15"/>` },
  { muscles: ["hip_flexors"], shape: `<ellipse cx="68" cy="125" rx="7" ry="7"/>` },
  { muscles: ["adductors"], shape: `<ellipse cx="64" cy="158" rx="5" ry="18"/>` },
  { muscles: ["quads"], shape: `<ellipse cx="75" cy="160" rx="10" ry="28"/>` },
  { muscles: ["tibialis"], shape: `<ellipse cx="72" cy="219" rx="5" ry="18"/>` },
];
const BACK: Region[] = [
  { muscles: ["neck"], shape: `<rect x="54" y="32" width="12" height="11" rx="4"/>`, mirror: false },
  { muscles: ["upper_traps"], shape: `<path d="M61 42 H72 L80 52 H61 Z"/>` },
  { muscles: ["rear_delts", "rotator_cuff"], shape: `<ellipse cx="82" cy="55" rx="9" ry="8"/>` },
  { muscles: ["mid_traps", "rhomboids"], shape: `<rect x="61" y="54" width="11" height="28" rx="3"/>` },
  { muscles: ["lats"], shape: `<path d="M73 62 H80 L77 98 H73 Z"/>` },
  { muscles: ["triceps"], shape: `<ellipse cx="89" cy="77" rx="6" ry="14"/>` },
  { muscles: ["forearms"], shape: `<ellipse cx="94" cy="108" rx="5" ry="15"/>` },
  { muscles: ["spinal_erectors"], shape: `<rect x="61" y="84" width="10" height="34" rx="3"/>` },
  { muscles: ["glute_med"], shape: `<ellipse cx="80" cy="124" rx="5" ry="6"/>` },
  { muscles: ["glutes"], shape: `<ellipse cx="70" cy="136" rx="10" ry="12"/>` },
  { muscles: ["hamstrings"], shape: `<ellipse cx="74" cy="170" rx="10" ry="26"/>` },
  { muscles: ["calves"], shape: `<ellipse cx="73" cy="220" rx="7" ry="20"/>` },
];
const levelOf = (targets: MuscleTargets, muscles: string[]) => Math.max(0, ...muscles.map((m) => targets[m as keyof MuscleTargets] ?? 0));

const HALF = `<path class="sil" d="M60 33 H66 L74 41 L90 46 Q100 52 99 70 L100 112 L93 126 L88 112 L84 92 L81 100 L81 128 Q88 152 83 178 L81 238 L75 252 L63 250 L62 226 L61 160 L60 140 Z"/>`;
const SILHOUETTE = `${HALF}<g transform="translate(120 0) scale(-1 1)">${HALF}</g>`;

function figure(label: string, regions: Region[], targets: MuscleTargets): string {
  const paint = (r: Region) => `<g class="m l${levelOf(targets, r.muscles)}">${r.shape}</g>`;
  const mirror = (r: Region) => (r.mirror === false ? paint(r) : `${paint(r)}<g transform="translate(120 0) scale(-1 1)">${paint(r)}</g>`);
  return `<figure><svg viewBox="0 0 120 262" role="img" aria-label="${label}"><circle class="head" cx="60" cy="20" r="13"/>${SILHOUETTE}${regions.map(mirror).join("")}</svg><figcaption>${label}</figcaption></figure>`;
}

const prettyMuscle = (m: string) => m.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

/** Which muscles today's session works, as a body to look at and a short list to read. */
function renderTargets(targets: MuscleTargets | undefined): string {
  const entries = Object.entries(targets ?? {}) as [string, 1 | 2][];
  if (!entries.length) return "";
  const primary = entries.filter(([, v]) => v === 2).map(([m]) => m);
  const secondary = entries.filter(([, v]) => v === 1).map(([m]) => m);
  const chips = [...primary.map((m) => `<li class="chip hot">${h(prettyMuscle(m))}</li>`), ...secondary.map((m) => `<li class="chip">${h(prettyMuscle(m))}</li>`)].join("");
  return `<section class="targets" aria-label="Muscles targeted"><p class="tlabel">Today you're working</p>
    <div class="bodies">${figure("Front", FRONT, targets!)}${figure("Back", BACK, targets!)}</div><ul class="chips">${chips}</ul></section>`;
}

function renderWorkout(w: WorkoutView): string {
  const status = finished(w) ? "Done" : w.status === "done" ? "In progress" : w.status === "skipped" ? "Skipped" : null;
  const meta = [w.kind, w.est_minutes !== null && `about ${w.est_minutes} min`].filter(Boolean).join(" · ");
  const loose = w.sets.filter((set) => !set.item_id);
  const extra = loose.length ? `<p class="note">Also: ${loose.map((set) => `${h(set.exercise_name)} ${h(setText(set))}${set.note ? `, ${h(set.note)}` : ""}`).join("; ")}</p>` : "";
  const effort = [w.rpe !== null && `RPE ${w.rpe}`, w.minutes !== null && `${w.minutes} min`, w.pain ? `pain ${w.pain}/10` : null].filter(Boolean).join(", ");
  const wrap = finished(w) || w.status === "skipped" ? `<div class="wrap"><strong>${w.status === "skipped" ? "Skipped" : "How it went"}${effort ? `: ${h(effort)}` : ""}.</strong>${w.feedback ? ` ${h(w.feedback)}` : ""}</div>` : "";
  const rest = w.kind === "rest" ? `<p class="note">Rest day. Recovery is training too.</p>` : "";
  return `<article class="workout">
    <header class="whead"><h2>${h(w.title)}</h2>${status ? `<span class="status${finished(w) ? " done" : ""}">${status}</span>` : ""}<p class="meta">${h(meta)}</p></header>
    ${w.notes ? `<p class="brief">${h(w.notes)}</p>` : ""}${rest}${renderTargets(state.screen?.targets?.[w.id])}${renderStages(w)}${extra}${wrap}</article>`;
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
    body = `<div class="empty"><h2>No plan for this week</h2><p>Your coach plans one week at a time. Ask in the chat.</p></div>`;
  } else if (!workouts.length) {
    body = `<div class="empty"><h2>Nothing on ${dayLabel(state.date)}</h2><p>${state.date === screen.today ? "A day off. Pick another day to see what's coming." : "Pick another day to see its session."}</p></div>`;
  } else {
    body = workouts.map(renderWorkout).join("");
  }
  const focus = screen.week?.focus ? `<p class="focus">${h(screen.week.focus)}</p>` : "";
  root.innerHTML = `<header class="brand"><span class="mark">XL</span><span class="word">Encore40</span>${canFull ? `<button class="icon" data-act="full" aria-label="${full ? "Back to the chat" : "Full screen"}">${full ? "⤡" : "⤢"}</button>` : ""}</header>
    <div class="top"><button class="icon" data-act="week" data-dir="-1" aria-label="Previous week" ${state.busy ? "disabled" : ""}>‹</button>
    <h1>${h(program ?? week)}${program ? `<small>${week}</small>` : ""}</h1>
    <button class="icon" data-act="week" data-dir="1" aria-label="Next week" ${state.busy ? "disabled" : ""}>›</button></div>
    ${focus}${renderWeekStrip(screen)}${flags}${body}<p class="hint">Tell your coach how it went in the chat, like "bench felt easy at 15 kg" or "failed at 7". They log it and adjust.</p>`;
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

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || !state.screen) return;
  const { act: action, date = "", slug = "" } = el.dataset;
  switch (action) {
    case "day":
      state.date = date;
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
  }
});

function applyContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

let refreshed = false;
app.ontoolresult = (result) => {
  const screen = result.structuredContent as unknown as WorkoutScreen | undefined;
  if (result.isError || !screen?.week_start) {
    root.innerHTML = `<div class="empty"><h2>Couldn't open the routine</h2><p>${h(resultText(result as CallResult) || "Ask your coach to try again.")}</p></div>`;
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
  if (!state.screen) root.innerHTML = `<div class="empty"><h2>Cancelled</h2><p>Ask your coach to show your routine again.</p></div>`;
};
app.onhostcontextchanged = (ctx) => {
  applyContext(ctx as McpUiHostContext);
  render();
};

app.connect().then(
  () => applyContext(app.getHostContext()),
  () => {
    root.innerHTML = `<div class="empty"><h2>This screen needs the chat</h2><p>Open it from Claude or ChatGPT with the Encore40 connector.</p></div>`;
  },
);
