import type { SetLog, SetTarget, WorkoutItem } from "./contract";

const STEP_KG = 2.5;
const EASY_RPE = 6;
const HARD_RPE = 9;
const EASY_LAST_TIME_RPE = 7;
const SORE = 4;

const roundLoad = (kg: number) => Math.max(0, Math.round(kg / STEP_KG) * STEP_KG);
const topReps = (item: WorkoutItem) => item.reps_max ?? item.reps_min;
const hitReps = (item: WorkoutItem, set: SetLog) => item.reps_min === null || set.reps === null || set.reps >= topReps(item)!;
const missedReps = (item: WorkoutItem, set: SetLog) => item.reps_min !== null && set.reps !== null && set.reps < item.reps_min;

/**
 * The next set of a planned exercise. `today` is what's logged against it in this workout, `lastTime` its sets in the previous
 * session. Load moves in 2.5 kg steps: up after an easy set, down after missed reps or pain, held after a hard one.
 */
export function targetFor(item: WorkoutItem, today: SetLog[], lastTime: SetLog[]): SetTarget {
  const target: SetTarget = {
    item_id: item.id,
    done: today.length,
    sets: item.sets,
    set_number: today.length + 1,
    reps_min: item.reps_min,
    reps_max: item.reps_max,
    per_side: item.per_side,
    load_kg: item.load_kg,
    duration_s: item.duration_s,
    distance_m: item.distance_m,
    rest_s: item.rest_s,
    why: null,
  };
  const last = today.at(-1);
  if (last) return afterSet(item, target, last);
  return lastTime.length ? afterLastTime(item, target, lastTime) : target;
}

function afterSet(item: WorkoutItem, target: SetTarget, last: SetLog): SetTarget {
  const load = last.load_kg ?? item.load_kg;
  const at = (kg: number | null, why: string): SetTarget => ({ ...target, load_kg: kg, why });
  if (last.pain !== null && last.pain >= SORE) {
    return at(load === null ? null : roundLoad(load * 0.9), `Pain ${last.pain}/10 last set, so ease off. Stop if it gets worse.`);
  }
  if (load === null) return target;
  if (missedReps(item, last)) return at(roundLoad(load * 0.95), `${last.reps} of ${item.reps_min} reps last set, so a little lighter.`);
  if (last.rpe !== null && last.rpe >= HARD_RPE) return at(load, `Last set was hard (RPE ${last.rpe}), so the same weight.`);
  if (last.rpe !== null && last.rpe <= EASY_RPE && hitReps(item, last)) return at(load + STEP_KG, `Last set felt easy (RPE ${last.rpe}), so ${STEP_KG} kg more.`);
  return load === item.load_kg ? target : at(load, "Same weight as your last set.");
}

function afterLastTime(item: WorkoutItem, target: SetTarget, lastTime: SetLog[]): SetTarget {
  const sore = lastTime.find((set) => set.pain !== null && set.pain >= SORE);
  if (sore) {
    return { ...target, load_kg: item.load_kg === null ? null : roundLoad(item.load_kg * 0.9), why: `It hurt last time (pain ${sore.pain}/10), so start lighter.` };
  }
  if (item.load_kg === null) return target;
  const easy = lastTime.every(
    (set) => set.load_kg !== null && set.load_kg >= item.load_kg! && hitReps(item, set) && (set.rpe === null || set.rpe <= EASY_LAST_TIME_RPE),
  );
  return easy && lastTime.some((set) => set.rpe !== null)
    ? { ...target, load_kg: item.load_kg + STEP_KG, why: `Last time was easy at ${item.load_kg} kg, so ${STEP_KG} kg more.` }
    : target;
}

const seconds = (s: number) => (s < 120 ? `${s} s` : `${Math.round(s / 6) / 10} min`);

/** "set 2 of 3: 5 × 62.5 kg", or "all 3 sets done". */
export function formatTarget(target: SetTarget): string {
  if (target.sets !== null && target.done >= target.sets) return target.sets === 1 ? "done" : `all ${target.sets} sets done`;
  const reps = target.reps_min === null ? null : target.reps_max !== null && target.reps_max !== target.reps_min ? `${target.reps_min}-${target.reps_max}` : `${target.reps_min}`;
  const amount = [reps, target.duration_s !== null && seconds(target.duration_s), target.distance_m !== null && `${target.distance_m} m`].filter(Boolean).join(", ");
  let head = target.load_kg !== null ? (amount ? `${amount} × ${target.load_kg} kg` : `${target.load_kg} kg`) : amount;
  if (target.per_side && head) head += " per side";
  const set = target.sets !== null ? `set ${target.set_number} of ${target.sets}` : `set ${target.set_number}`;
  return head ? `${set}: ${head}` : set;
}
