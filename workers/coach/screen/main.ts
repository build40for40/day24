import { App, applyHostFonts, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { SCREEN_TOOL_NAMES, TOOL_NAMES } from "@day24/instructions";
import type { ExerciseGuide, NextWorkout, SetTarget, WorkoutItem, WorkoutScreen } from "../src/contract";

interface CallResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}
interface Timer {
  endAt: number;
  total: number;
  label: string;
}

const POLL_MS = 10_000;
const DEFAULT_REST_S = 90;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const state = {
  screen: null as WorkoutScreen | null,
  asked: undefined as string | undefined,
  live: false,
  cursor: 0,
  startedAt: null as number | null,
  loggedSets: 0,
  timer: null as Timer | null,
  confirmEnd: false,
  busy: false,
  saved: "",
};

const root = document.getElementById("root")!;
const toast = document.getElementById("toast")!;
const app = new App({ name: "Encore40 workout", version: "0.2.0" }, {}, { autoResize: true });

const h = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const addDays = (date: string, days: number) => new Date(utc(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const seconds = (s: number) => (s < 120 ? `${s} s` : clock(s));

function when(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  const d = utc(date);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

const resultText = (result: CallResult) => (result.content ?? []).map((part) => part.text ?? "").join("\n").trim();

async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const result = (await app.callServerTool({ name, arguments: args })) as CallResult;
  if (result.isError) throw new Error(resultText(result) || "That didn't save. Try again.");
  return result;
}

function say(message: string): void {
  toast.textContent = message;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 4000);
}

/** One set's amount: "5 reps × 62.5 kg", "45 s", "8-10 reps each side". */
function amount(target: SetTarget): string {
  const reps =
    target.reps_min === null ? null : target.reps_max !== null && target.reps_max !== target.reps_min ? `${target.reps_min}-${target.reps_max} reps` : `${target.reps_min} reps`;
  const parts = [reps, target.duration_s !== null && seconds(target.duration_s), target.distance_m !== null && `${target.distance_m} m`].filter(Boolean).join(", ");
  const loaded = target.load_kg !== null ? (parts ? `${parts} × ${target.load_kg} kg` : `${target.load_kg} kg`) : parts;
  return loaded && target.per_side ? `${loaded} each side` : loaded || "As your coach said";
}

const allDone = (target: SetTarget) => target.sets !== null && target.done >= target.sets;
const loggedCount = (next: NextWorkout) => next.targets.reduce((sum, target) => sum + target.done, 0);
const targetOf = (next: NextWorkout, item: WorkoutItem) => next.targets.find((target) => target.item_id === item.id)!;
const guideOf = (next: NextWorkout, item: WorkoutItem): ExerciseGuide | undefined => next.guides.find((guide) => guide.slug === item.exercise_slug);
const hasSetsLeft = (target: SetTarget) => (target.sets === null ? target.done === 0 : !allDone(target));

/** Where they are: the first exercise with sets left, alternating within a superset. Past the end once everything's logged. */
function currentIndex(next: NextWorkout): number {
  const items = next.workout.items;
  const first = items.findIndex((item) => hasSetsLeft(targetOf(next, item)));
  if (first < 0) return items.length;
  const block = items[first].block;
  if (!block) return first;
  let best = first;
  items.forEach((item, i) => {
    if (item.block === block && hasSetsLeft(targetOf(next, item)) && targetOf(next, item).done < targetOf(next, items[best]).done) best = i;
  });
  return best;
}

/** "A1", "A2" within a superset, as the plan numbers them. */
function tagOf(next: NextWorkout, index: number): string {
  const item = next.workout.items[index];
  if (!item.block) return "";
  const inBlock = next.workout.items.filter((other) => other.block === item.block);
  return inBlock.length > 1 ? `${item.block}${inBlock.indexOf(item) + 1}` : item.block;
}

function describeForModel(): string {
  const next = state.screen?.next;
  if (!next) return "The workout screen shows nothing planned. They need a plan from you.";
  const w = next.workout;
  if (!state.live) return `The workout screen shows their next workout, ${w.title} (${w.id}) on ${w.date}, with a Start button. They haven't started it on the screen.`;
  const item = w.items[state.cursor];
  if (!item) return `They're doing ${w.title} (${w.id}) on the workout screen and have reached the end. Next is End workout, then the wrap-up.`;
  const target = targetOf(next, item);
  const set = allDone(target) ? `all ${target.sets} sets logged` : `set ${target.set_number}${target.sets !== null ? ` of ${target.sets}` : ""}, target ${amount(target)}`;
  return `They're doing ${w.title} (${w.id}) on the workout screen, on exercise ${state.cursor + 1} of ${w.items.length}: ${item.exercise_name} (item ${item.id}), ${set}. When they say how a set went, log it against that item with coach.logSet.`;
}

async function tellModel(): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  await app.updateModelContext({ content: [{ type: "text", text: describeForModel() }] }).catch(() => {});
}

/** Runs the rest clock from when the last set was saved, so a set logged by voice starts the rest by itself. */
function restFromLastSet(next: NextWorkout): void {
  const last = next.workout.sets.at(-1);
  if (!last) return;
  const rest = next.workout.items.find((item) => item.id === last.item_id)?.rest_s ?? DEFAULT_REST_S;
  const endAt = Date.parse(last.logged_at) + rest * 1000;
  if (endAt > Date.now()) state.timer = { endAt, total: rest, label: "Rest" };
}

function show(screen: WorkoutScreen): void {
  const before = state.screen?.next;
  const next = screen.next;
  state.screen = screen;
  if (!next || (before && before.workout.id !== next.workout.id)) {
    state.live = false;
    state.startedAt = null;
  }
  if (!next) return;
  const logged = loggedCount(next);
  if (next.in_progress && !state.live) {
    state.live = true;
    state.startedAt ??= Date.parse(next.workout.sets[0]?.logged_at ?? "") || Date.now();
    state.cursor = currentIndex(next);
  } else if (logged !== state.loggedSets && state.live) {
    if (logged > state.loggedSets) restFromLastSet(next);
    state.cursor = currentIndex(next);
  }
  state.loggedSets = logged;
}

async function refresh(): Promise<void> {
  if (state.busy) return;
  try {
    show((await call(TOOL_NAMES.showWorkout, state.asked ? { date: state.asked } : {})).structuredContent as unknown as WorkoutScreen);
    render();
    void tellModel();
  } catch {
    /* keep what's on screen */
  }
}

function renderWarnings(next: NextWorkout, item: WorkoutItem): string {
  const titles = next.warnings.filter((warning) => warning.item_id === item.id).map((warning) => warning.injury_title);
  return titles.length ? `<p class="watch">Watch it: ${h(titles.join(", "))}</p>` : "";
}

function renderUpNext(screen: WorkoutScreen, next: NextWorkout): string {
  const w = next.workout;
  const meta = [w.kind, w.est_minutes !== null && `about ${w.est_minutes} min`].filter(Boolean).join(", ");
  const rows = w.items
    .map((item, i) => {
      const target = targetOf(next, item);
      return `<li><span class="tag num">${h(tagOf(next, i))}</span><span class="what"><b>${h(item.exercise_name)}</b>
        <span class="rx num">${target.sets !== null ? `${target.sets} × ` : ""}${h(amount(target))}</span>${target.why ? `<span class="why">${h(target.why)}</span>` : ""}</span></li>`;
    })
    .join("");
  const flags = screen.injuries.length ? `<div class="flags">${screen.injuries.map((i) => `<span class="flag">Working around: ${h(i.title)}</span>`).join("")}</div>` : "";
  return `${state.saved ? `<p class="saved">${h(state.saved)}</p>` : ""}<p class="eyebrow">Up next, ${h(when(w.date, screen.today))}</p>
    <h1>${h(w.title)}</h1><p class="meta">${h(meta)}</p>
    ${w.notes ? `<p class="brief">${h(w.notes)}</p>` : ""}${flags}
    <ol class="plan">${rows}</ol>
    <button class="go" data-act="start">${w.date === screen.today ? "Start workout" : "Start it now"}</button>
    <p class="hint">Tell your coach how each set went. The screen keeps up.</p>`;
}

function renderTimer(target: SetTarget | null): string {
  if (state.timer) {
    const left = Math.max(0, Math.ceil((state.timer.endAt - Date.now()) / 1000));
    const up = left === 0;
    return `<div class="timer${up ? " up" : ""}" role="timer"><span class="clock num" id="clock">${up ? `${h(state.timer.label)}'s up` : clock(left)}</span>
      <span class="bar"><i id="bar" style="transform:scaleX(${Math.min(1, left / state.timer.total)})"></i></span>
      <button data-act="stop">${up ? "OK" : "Stop"}</button></div>`;
  }
  const rest = target?.rest_s ?? DEFAULT_REST_S;
  const work = target && target.duration_s !== null && target.reps_min === null ? target.duration_s : null;
  return `<div class="timers">${work !== null ? `<button class="chip" data-act="timer" data-s="${work}" data-label="Time">Start ${seconds(work)}</button>` : ""}
    <button class="chip" data-act="timer" data-s="${rest}" data-label="Rest">Rest ${clock(rest)}</button></div>`;
}

function renderExercise(next: NextWorkout, index: number): string {
  const item = next.workout.items[index];
  const target = targetOf(next, item);
  const guide = guideOf(next, item);
  const finished = allDone(target);
  const dots =
    target.sets !== null
      ? `<span class="dots" aria-hidden="true">${Array.from({ length: Math.max(target.sets, target.done) }, (_, i) => `<i class="${i < target.done ? "done" : i === target.done ? "now" : ""}"></i>`).join("")}</span>`
      : "";
  const tag = tagOf(next, index);
  const cues = guide?.cues.slice(0, 2) ?? [];
  return `<p class="eyebrow">${tag ? `<span class="tag num">${h(tag)}</span> ` : ""}Exercise ${index + 1} of ${next.workout.items.length}</p>
    <h1>${h(item.exercise_name)}</h1>
    ${guide?.overview ? `<p class="about">${h(guide.overview)}</p>` : ""}
    ${cues.length ? `<ul class="cues">${cues.map((cue) => `<li>${h(cue)}</li>`).join("")}</ul>` : ""}
    <section class="target${finished ? " finished" : ""}" aria-live="polite">
      <div class="setline"><span>${finished ? `All ${target.sets} sets logged` : `Set ${target.set_number}${target.sets !== null ? ` of ${target.sets}` : ""}`}</span>${dots}</div>
      ${finished ? "" : `<p class="amount num">${h(amount(target))}</p>`}
      ${target.why && !finished ? `<p class="why">${h(target.why)}</p>` : ""}
    </section>
    ${item.note ? `<p class="note">${h(item.note)}</p>` : ""}${renderWarnings(next, item)}
    ${finished ? (state.timer ? renderTimer(null) : "") : renderTimer(target)}`;
}

function renderEnd(next: NextWorkout): string {
  const logged = loggedCount(next);
  const sets = logged ? `${logged} set${logged === 1 ? "" : "s"} logged.` : "Nothing logged yet. Tell your coach what you did, or end it and they'll ask.";
  return `<p class="eyebrow">${h(next.workout.title)}</p><h1>That's the lot</h1>
    <p class="about">${sets} End the workout and your coach will ask how it went.</p>${state.timer ? renderTimer(null) : ""}`;
}

function renderLive(next: NextWorkout): string {
  const items = next.workout.items;
  const progress = items.map((item, i) => `<i class="${allDone(targetOf(next, item)) ? "done" : ""}${i === state.cursor ? " now" : ""}"></i>`).join("");
  const body = state.cursor < items.length ? renderExercise(next, state.cursor) : renderEnd(next);
  return `<div class="progress" aria-hidden="true">${progress}</div>${body}
    <nav class="steps"><button class="step" data-act="prev" ${state.cursor === 0 ? "disabled" : ""}>‹ Previous</button>
    <button class="step" data-act="next" ${state.cursor >= items.length ? "disabled" : ""}>Next ›</button></nav>
    <button class="end${state.confirmEnd ? " sure" : ""}" data-act="end" ${state.busy ? "disabled" : ""}>${state.busy ? "Saving…" : state.confirmEnd ? "Tap again to end" : "End workout"}</button>
    <p class="hint">Say how the set went in the chat, like "5 at 60, felt easy".</p>`;
}

function render(): void {
  const screen = state.screen;
  if (!screen) return;
  const ctx = app.getHostContext();
  const beside = ctx?.displayMode === "fullscreen" || ctx?.displayMode === "pip";
  const toggle = ctx?.availableDisplayModes?.includes("fullscreen")
    ? `<button class="icon" data-act="full" aria-label="${beside ? "Back into the chat" : "Keep beside the chat"}" title="${beside ? "Back into the chat" : "Keep beside the chat"}">${beside ? "⤡" : "⤢"}</button>`
    : "";
  const next = screen.next;
  const body = !next
    ? `<div class="empty"><h1>Nothing planned</h1><p>Ask your coach to plan your week, and your next workout shows up here.</p></div>`
    : state.live
      ? renderLive(next)
      : renderUpNext(screen, next);
  root.innerHTML = `<header class="brand"><span class="mark">XL</span><span class="word">Encore40</span>${toggle}</header>${body}`;
}

function tick(): void {
  if (!state.timer) return;
  const left = Math.max(0, Math.ceil((state.timer.endAt - Date.now()) / 1000));
  const el = document.getElementById("clock");
  if (!el) return;
  if (left === 0) {
    if (!el.closest(".up")) {
      navigator.vibrate?.([200, 100, 200]);
      render();
    }
    return;
  }
  el.textContent = clock(left);
  const bar = document.getElementById("bar");
  if (bar) bar.style.transform = `scaleX(${Math.min(1, left / state.timer.total)})`;
}
setInterval(tick, 250);

/** Starting is a tap, which hosts need before they move a view: ChatGPT floats it, Claude puts it in the side panel. */
function moveBeside(): void {
  const ctx = app.getHostContext();
  const modes = ctx?.availableDisplayModes ?? [];
  if (ctx?.displayMode !== "inline") return;
  const mode = modes.includes("pip") ? "pip" : modes.includes("fullscreen") ? "fullscreen" : null;
  if (mode) void app.requestDisplayMode({ mode }).then(render, () => {});
}

async function endWorkout(next: NextWorkout): Promise<void> {
  state.busy = true;
  state.confirmEnd = false;
  render();
  const minutes = Math.min(600, Math.max(1, Math.round((Date.now() - (state.startedAt ?? Date.now())) / 60_000)));
  try {
    const result = await call(SCREEN_TOOL_NAMES.finishWorkout, { workout_id: next.workout.id, minutes });
    state.live = false;
    state.timer = null;
    state.startedAt = null;
    state.saved = `${next.workout.title} saved, ${minutes} min.`;
    show(result.structuredContent as unknown as WorkoutScreen);
    void tellModel();
    void app.sendMessage({ role: "user", content: [{ type: "text", text: `I've finished ${next.workout.title}.` }] }).catch(() => {});
  } catch (error) {
    say(error instanceof Error ? error.message : "That didn't save. Try again.");
  } finally {
    state.busy = false;
    render();
  }
}

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
  const next = state.screen?.next;
  if (!el) return;
  if (el.dataset.act === "full") {
    const mode = app.getHostContext()?.displayMode;
    void app.requestDisplayMode({ mode: mode === "inline" ? "fullscreen" : "inline" }).then(render, () => {});
    return;
  }
  if (!next) return;
  if (el.dataset.act !== "end") state.confirmEnd = false;
  switch (el.dataset.act) {
    case "start":
      state.live = true;
      state.saved = "";
      state.startedAt = Date.now();
      state.cursor = currentIndex(next);
      moveBeside();
      break;
    case "prev":
      state.cursor = Math.max(0, state.cursor - 1);
      break;
    case "next":
      state.cursor = Math.min(next.workout.items.length, state.cursor + 1);
      break;
    case "timer": {
      const total = Number(el.dataset.s);
      state.timer = { endAt: Date.now() + total * 1000, total, label: el.dataset.label ?? "Rest" };
      break;
    }
    case "stop":
      state.timer = null;
      break;
    case "end":
      if (state.confirmEnd) return void endWorkout(next);
      state.confirmEnd = true;
      setTimeout(() => {
        if (!state.confirmEnd) return;
        state.confirmEnd = false;
        render();
      }, 4000);
      break;
  }
  render();
  void tellModel();
});

setInterval(() => {
  if (state.live && document.visibilityState === "visible") void refresh();
}, POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.screen) void refresh();
});

let gotResult = false;
app.ontoolresult = (result) => {
  gotResult = true;
  const screen = result.structuredContent as unknown as WorkoutScreen | undefined;
  if (result.isError || !screen?.week_start) {
    root.innerHTML = `<div class="empty"><h1>Couldn't open your workout</h1><p>${h(resultText(result as CallResult) || "Ask your coach to try again.")}</p></div>`;
    return;
  }
  state.asked = screen.date === screen.today ? undefined : screen.date;
  show(screen);
  render();
  void tellModel();
  // An old message replays the result it was sent with, so fetch again to show what's saved now.
  void refresh();
};
app.ontoolcancelled = () => {
  if (!state.screen) root.innerHTML = `<div class="empty"><h1>Cancelled</h1><p>Ask your coach to show your workout again.</p></div>`;
};
app.onhostcontextchanged = (ctx) => {
  const fonts = (ctx as McpUiHostContext).styles?.css?.fonts;
  if (fonts) applyHostFonts(fonts);
  render();
};

app.connect().then(
  () => {
    const fonts = app.getHostContext()?.styles?.css?.fonts;
    if (fonts) applyHostFonts(fonts);
    // Opened from a pin or the side panel there may be no tool result to draw, so it loads its own.
    setTimeout(() => {
      if (!gotResult) void refresh();
    }, 1500);
  },
  () => {
    root.innerHTML = `<div class="empty"><h1>This screen needs the chat</h1><p>Open it from Claude or ChatGPT with the Encore40 connector.</p></div>`;
  },
);
