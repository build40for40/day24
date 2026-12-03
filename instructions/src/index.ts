/**
 * The one source of truth for how ChatGPT and Claude are told to use the coach.
 * Every surface (MCP tool descriptions, the `coach.*` API that `execute` scripts call, the server's `instructions`,
 * what `open_coach` returns, the Claude skill and the custom-instruction lines) is built from the text below.
 *
 * Tool names and descriptions are deliberately short and stable: users report Claude's
 * "Always allow" resetting whenever a description changes. Tune the coaching in `OPEN_COACH_GUIDE`,
 * which the server returns at runtime, before touching a description.
 */

export const CONNECTOR_NAME = "Coach";

export const TOOL_NAMES = {
  open: "open_coach",
  recall: "recall",
  searchExercises: "search_exercises",
  getExercise: "get_exercise",
  getWeek: "get_week",
  showWorkout: "show_workout",
  getHistory: "get_history",
  execute: "execute",
} as const;

/** Tools only the workout screen can call, one per tap. The model never sees them. */
export const SCREEN_TOOL_NAMES = {
  logSet: "screen_log_set",
  undoSet: "screen_undo_set",
  finishWorkout: "screen_finish_workout",
  skipWorkout: "screen_skip_workout",
  restoreWorkout: "screen_restore_workout",
  moveWorkout: "screen_move_workout",
} as const;

/** The methods an `execute` script calls as `coach.<name>(input)`. Every write goes through here. */
export const API_NAMES = {
  saveProfile: "saveProfile",
  remember: "remember",
  recall: "recall",
  searchExercises: "searchExercises",
  getExercise: "getExercise",
  addExercise: "addExercise",
  logInjury: "logInjury",
  updateInjury: "updateInjury",
  planWeek: "planWeek",
  getWeek: "getWeek",
  updateWorkout: "updateWorkout",
  logWorkout: "logWorkout",
  logSet: "logSet",
  getHistory: "getHistory",
} as const;

export type ApiName = (typeof API_NAMES)[keyof typeof API_NAMES];

export const NEVER_STORE =
  "card or bank numbers, passwords, PINs, security or one-time codes, API keys, or passport, driving licence or National Insurance numbers";

const NEVER_STORE_SHORT = "card or bank numbers, passwords, codes or ID numbers";

export interface CoachTool {
  name: string;
  title: string;
  description: string;
  inputs: Record<string, string>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

export interface CoachMethod {
  name: ApiName;
  description: string;
  /** What the call resolves to, in a short TypeScript-ish sketch. */
  returns: string;
  inputs: Record<string, string>;
}

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tap = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const script = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const WEEK_START = "Any day in the week, as YYYY-MM-DD. It is moved to that week's Monday. Leave out for this week.";
const ITEMS =
  "The exercises in order. Each has an exercise_slug exactly as search_exercises returned it, plus whatever of block (a shared label makes a superset), sets, reps (a number or '8-12'), per_side, load_kg, duration_s, distance_m, rest_s, rpe, tempo and note matters.";
const SET_FIELDS = {
  reps: "Reps done. 0 is allowed for a failed attempt.",
  load_kg: "The weight used in kilograms. For bodyweight moves, the weight added.",
  duration_s: "How long the set lasted, in seconds.",
  distance_m: "How far, in metres.",
  rpe: "How hard it felt, 1 to 10.",
  pain: "Pain during the set, 0 to 10. Leave out if there was none.",
  note: "A short note about the set, in their words.",
};
const INJURY_FIELDS = {
  title: "A short name, like 'Left knee' or 'Tennis elbow'.",
  areas: "The body areas involved, from the allowed list. Up to 4.",
  side: "left, right, both or none.",
  status: "active while it hurts, recovering while it's mending, healed when it's over.",
  severity: "mild, moderate or severe.",
  cause: "What caused it, in a sentence, like 'Landed badly on a drop shot'.",
  started_on: "When it began, as YYYY-MM-DD. A rough date is fine for an old one.",
  healed_on: "When it cleared, as YYYY-MM-DD.",
  avoid_patterns: "Movement patterns to keep out of the plan while it lasts, like squat or serve.",
  avoid_exercises: "Exercise slugs to keep out of the plan while it lasts.",
  rehab: "What rehab they've been given or are doing, in a sentence or two.",
  notes: "Anything else worth knowing, like what sets it off.",
};

export const OPEN_COACH_TOOL: CoachTool = {
  name: TOOL_NAMES.open,
  title: "Open the coach",
  description:
    "Opens the person's coach: how to coach them, their profile, injuries, today and this week. Call it first in every conversation, before replying.",
  inputs: {},
  annotations: read,
};

export const SAVE_PROFILE_METHOD: CoachMethod = {
  name: API_NAMES.saveProfile,
  description:
    "Saves what you learned in onboarding: goals, sports, level, days and minutes, equipment and who inspires them. Send only what changed.",
  returns: "{ profile, about, learned, onboarding_needed }",
  inputs: {
    name: "What they like to be called.",
    goals: "Up to 5 goals, each a short phrase, like 'Get my serve back' or 'Run a 10k'.",
    sports: "Up to 6 sports they play or train for, like tennis.",
    level: "returning if they used to train seriously and are getting back to it, otherwise intermediate or advanced.",
    experience: "Their training background in a few sentences, in their words.",
    days_per_week: "How many days a week they can train, 1 to 7.",
    session_minutes: "How long a session can be, in minutes.",
    preferred_days: "The weekdays that suit them best, as mon to sun.",
    equipment: "Everything they have access to, from the allowed list.",
    inspiration: "A coach or athlete they like, and why, in a short phrase.",
  },
};

export const REMEMBER_METHOD: CoachMethod = {
  name: API_NAMES.remember,
  description:
    "Saves one lasting fact about the person, like a schedule, a preference or a past result. Not for injuries (coach.logInjury) or workouts (coach.logWorkout).",
  returns: "{ saved: boolean }, false when it was already known",
  inputs: { fact: "One lasting fact in a short sentence, like 'Plays league tennis on Tuesday nights'." },
};

export const RECALL_TOOL: CoachTool = {
  name: TOOL_NAMES.recall,
  title: "Search their memory",
  description: "Searches everything remembered: notes, past sessions, injuries and workout feedback. Use a few plain words.",
  inputs: { query: "A few plain words to search for, like 'shoulder pain overhead'." },
  annotations: read,
};

export const SEARCH_EXERCISES_TOOL: CoachTool = {
  name: TOOL_NAMES.searchExercises,
  title: "Find exercises",
  description:
    "Searches the exercise library and their own exercises by words and filters, flagging anything an injury rules out.",
  inputs: {
    query: "A few plain words, like 'romanian deadlift' or 'serve drill'. Leave out to browse by filter only.",
    modality: "strength, power, conditioning, cardio, mobility, rehab or tennis.",
    movement_pattern: "One movement pattern, like squat, hinge or serve.",
    muscle: "One muscle it trains.",
    area: "One body area it loads. Use it with rehab to find work for an injured area.",
    equipment: "What they have. Only exercises that need nothing else (bodyweight is always fine) come back.",
    limit: "How many to return, 1 to 25. The default is 10.",
  },
  annotations: read,
};

export const GET_EXERCISE_TOOL: CoachTool = {
  name: TOOL_NAMES.getExercise,
  title: "Get an exercise",
  description: "One exercise in full: how to do it, cues, substitutes and any injury warnings.",
  inputs: { slug: "The exercise's slug, exactly as search_exercises returned it." },
  annotations: read,
};

export const ADD_EXERCISE_METHOD: CoachMethod = {
  name: API_NAMES.addExercise,
  description: "Adds an exercise the library doesn't have, so it can go in a plan and be logged. Search first.",
  returns: "{ exercise: { slug, name, ... }, warnings }",
  inputs: {
    name: "The exercise's name, like 'Single-leg box squat'.",
    modality: "strength, power, conditioning, cardio, mobility, rehab or tennis.",
    movement_pattern: "The one movement pattern that fits best.",
    equipment: "Everything it needs, 1 to 5 items. bodyweight when it needs nothing.",
    load_kind: "external if it needs a weight, bodyweight if any load is added on top of body weight, none if there's no load.",
    default_metrics: "What a set records, in order: reps, load, duration, distance.",
    body_areas_stressed: "Body areas it loads meaningfully. Injuries rule exercises out through this, so be honest.",
    primary_muscles: "Up to 4 main muscles.",
    secondary_muscles: "Up to 6 helping muscles.",
    aliases: "Other names people call it, so search finds it.",
    difficulty: "beginner, intermediate or advanced.",
    overview: "One or two sentences on what it is and why.",
    instructions: "Up to 8 short steps.",
    cues: "Up to 5 short coaching cues.",
    substitutes: "Up to 5 slugs of similar exercises that already exist.",
    trains: "For tennis drills only: the skills it trains.",
  },
};

export const LOG_INJURY_METHOD: CoachMethod = {
  name: API_NAMES.logInjury,
  description: "Records an injury, past or present, with what to avoid, and flags anything in this week's plan it conflicts with.",
  returns: "{ injury: { id, title, status, ... }, warnings }",
  inputs: INJURY_FIELDS,
};

export const UPDATE_INJURY_METHOD: CoachMethod = {
  name: API_NAMES.updateInjury,
  description: "Changes an injury as it gets better or worse: status, severity, what to avoid, rehab notes.",
  returns: "the injury: { id, title, status, ... }",
  inputs: { injury_id: "The injury's id, like in_ab12cd34ef, from open_coach or coach.logInjury.", ...INJURY_FIELDS },
};

export const PLAN_WEEK_METHOD: CoachMethod = {
  name: API_NAMES.planWeek,
  description: "Writes one week of workouts, replacing that week's still-planned workouts and keeping done ones. Returns injury warnings.",
  returns:
    "{ week: { week_start, focus, program, workouts: [{ id, date, kind, title, status, items: [{ id, exercise_slug, exercise_name, sets, reps_min, reps_max, load_kg }] }] }, warnings, replaced, kept }",
  inputs: {
    program_title:
      "The name of their current program, like 'Back to tennis'. Needed the first time. A new title ends the old program and starts a new one.",
    program_goal: "What the program is for, in a sentence.",
    week_start: WEEK_START,
    focus: "What this week is about, in a sentence.",
    workouts:
      "Every workout in the week. Each has a date (YYYY-MM-DD, inside the week), kind (gym, tennis, mobility, rehab, conditioning, rest or other), title, optional est_minutes and notes, and its items. An empty list clears the week's plan.",
  },
};

export const GET_WEEK_TOOL: CoachTool = {
  name: TOOL_NAMES.getWeek,
  title: "Show a week",
  description: "Shows this week's plan, or another week's, with every workout and what was logged.",
  inputs: { week_start: WEEK_START },
  annotations: read,
};

export const SHOW_WORKOUT_TOOL: CoachTool = {
  name: TOOL_NAMES.showWorkout,
  title: "Show the workout screen",
  description:
    "Shows today's workout, or another day's, as a screen they tap through: the week, every block and set, ticking sets off, finishing or skipping.",
  inputs: { date: "The day to open on, as YYYY-MM-DD. Leave out for today." },
  annotations: read,
};

export const UPDATE_WORKOUT_METHOD: CoachMethod = {
  name: API_NAMES.updateWorkout,
  description: "Moves, edits, skips or swaps exercises in one planned workout. Returns injury warnings.",
  returns: "{ workout: { id, date, title, status, items, sets }, warnings }",
  inputs: {
    workout_id: "The workout's id, like wk_ab12cd34ef.",
    date: "The new day, as YYYY-MM-DD. It must stay in the same week.",
    kind: "gym, tennis, mobility, rehab, conditioning, rest or other.",
    title: "The new title.",
    est_minutes: "How long it should take, in minutes.",
    notes: "Notes for the workout. Replaces the old ones.",
    status: "planned to put it back, skipped when they're skipping it.",
    items: `${ITEMS} Replaces every existing item, so don't send it together with swaps.`,
    swaps:
      "Swap single exercises and keep the prescription. Each has the item_id, the new exercise_slug and a short reason. Don't send it together with items.",
  },
};

export const LOG_WORKOUT_METHOD: CoachMethod = {
  name: API_NAMES.logWorkout,
  description:
    "Records how a workout went: done or skipped, effort, time, pain, feedback and optionally its sets. Also logs a workout that wasn't planned.",
  returns: "the workout: { id, date, title, status, items, sets }",
  inputs: {
    workout_id: "The planned workout's id. Leave out to log one that wasn't planned, and send kind and title instead.",
    date: "The day it happened, as YYYY-MM-DD, for one that wasn't planned. Leave out for today. It can't be in the future.",
    kind: "gym, tennis, mobility, rehab, conditioning, rest or other. Needed with no workout_id.",
    title: "What to call it, like 'Hitting with Sam'. Needed with no workout_id.",
    status: "done, or skipped when they didn't do it. The default is done.",
    rpe: "How hard the whole session felt, 1 to 10.",
    minutes: "How long it took, in minutes.",
    pain: "The worst pain during it, 0 to 10. Leave out if there was none.",
    feedback: "How it felt, in their words.",
    as_planned: "true when it went exactly as planned: every prescribed set is logged. Don't send it with sets.",
    sets: "The sets they actually did. Each has an item_id or an exercise_slug, plus reps, load_kg, duration_s, distance_m, rpe, pain and note as they apply. Replaces any sets already logged.",
  },
};

export const LOG_SET_METHOD: CoachMethod = {
  name: API_NAMES.logSet,
  description: "Records one set as they go: reps, load, time or distance, effort and pain.",
  returns: "{ set: { id, set_number, exercise_name, ... }, workout, planned_sets }",
  inputs: {
    item_id: "The workout item's id, like it_ab12cd34ef, from the workout. Use this when you have it.",
    workout_id: "The workout's id, when you send exercise_slug instead of item_id.",
    exercise_slug: "The exercise, exactly as search_exercises returned it. Needs workout_id.",
    ...SET_FIELDS,
  },
};

export const GET_HISTORY_TOOL: CoachTool = {
  name: TOOL_NAMES.getHistory,
  title: "Show history",
  description: "Past performance for one exercise, or logged workouts over a date range.",
  inputs: {
    exercise_slug: "One exercise, exactly as search_exercises returned it. Leave out to list logged workouts instead.",
    from: "The first day to include, as YYYY-MM-DD. The default is four weeks before to.",
    to: "The last day to include, as YYYY-MM-DD. The default is today.",
    kind: "Only this kind of workout, when listing workouts.",
    limit: "How many sessions to return for an exercise, 1 to 50. The default is 10.",
  },
  annotations: read,
};

export const EXECUTE_TOOL: CoachTool = {
  name: TOOL_NAMES.execute,
  title: "Save to the coach",
  description:
    "Runs a short JavaScript function against the coach.* API: every save and change goes through here. Chain several steps in one call, like searching exercises, planning the week and reading back the ids.",
  inputs: { code: "An async arrow function in plain JavaScript that calls coach.* and returns only what you need for your reply." },
  annotations: script,
};

export const COACH_TOOLS: readonly CoachTool[] = [
  OPEN_COACH_TOOL,
  RECALL_TOOL,
  SEARCH_EXERCISES_TOOL,
  GET_EXERCISE_TOOL,
  GET_WEEK_TOOL,
  SHOW_WORKOUT_TOOL,
  GET_HISTORY_TOOL,
  EXECUTE_TOOL,
];

const WORKOUT_ID = "The workout's id, like wk_ab12cd34ef.";

/** What the workout screen calls when they tap. Hidden from the model, so the wording is for anyone reading the tool list. */
export const SCREEN_TOOLS: readonly CoachTool[] = [
  {
    name: SCREEN_TOOL_NAMES.logSet,
    title: "Tick off a set",
    description: "Logs one set of a planned exercise from the workout screen, then returns the screen.",
    inputs: { item_id: "The workout item's id, like it_ab12cd34ef.", ...SET_FIELDS },
    annotations: tap,
  },
  {
    name: SCREEN_TOOL_NAMES.undoSet,
    title: "Undo a set",
    description: "Removes a set ticked off by mistake, then returns the screen.",
    inputs: { set_id: "The logged set's id, like st_ab12cd34ef." },
    annotations: tap,
  },
  {
    name: SCREEN_TOOL_NAMES.finishWorkout,
    title: "Finish the workout",
    description: "Marks a workout done with how it went, then returns the screen.",
    inputs: {
      workout_id: WORKOUT_ID,
      rpe: "How hard the whole session felt, 1 to 10.",
      minutes: "How long it took, in minutes.",
      pain: "The worst pain during it, 0 to 10.",
      feedback: "How it felt, in their words.",
      as_planned: "true to log every prescribed set as planned, when nothing was ticked off.",
    },
    annotations: tap,
  },
  {
    name: SCREEN_TOOL_NAMES.skipWorkout,
    title: "Skip the workout",
    description: "Marks a workout skipped, with the reason when they give one, then returns the screen.",
    inputs: { workout_id: WORKOUT_ID, reason: "Why they skipped it, in their words." },
    annotations: tap,
  },
  {
    name: SCREEN_TOOL_NAMES.restoreWorkout,
    title: "Put a workout back",
    description: "Puts a skipped workout back in the plan, then returns the screen.",
    inputs: { workout_id: WORKOUT_ID },
    annotations: tap,
  },
  {
    name: SCREEN_TOOL_NAMES.moveWorkout,
    title: "Move a workout",
    description: "Moves a planned or skipped workout to another day in its week, then returns the screen.",
    inputs: { workout_id: WORKOUT_ID, date: "The new day, as YYYY-MM-DD, in the same week." },
    annotations: tap,
  },
];

const readMethod = (tool: CoachTool, name: ApiName, returns: string): CoachMethod => ({ name, description: tool.description, returns, inputs: tool.inputs });

export const COACH_API: readonly CoachMethod[] = [
  SAVE_PROFILE_METHOD,
  REMEMBER_METHOD,
  readMethod(RECALL_TOOL, API_NAMES.recall, "[{ source, ref, text }]"),
  readMethod(
    SEARCH_EXERCISES_TOOL,
    API_NAMES.searchExercises,
    "[{ exercise: { slug, name, modality, movement_pattern, equipment, body_areas_stressed, ... }, warnings }]. Needs a query or a filter",
  ),
  readMethod(GET_EXERCISE_TOOL, API_NAMES.getExercise, "{ exercise: { slug, name, instructions, cues, substitutes, ... }, warnings }"),
  ADD_EXERCISE_METHOD,
  LOG_INJURY_METHOD,
  UPDATE_INJURY_METHOD,
  PLAN_WEEK_METHOD,
  readMethod(GET_WEEK_TOOL, API_NAMES.getWeek, "{ week_start, today, week }, with week shaped like planWeek's, or null when nothing is planned"),
  UPDATE_WORKOUT_METHOD,
  LOG_WORKOUT_METHOD,
  LOG_SET_METHOD,
  readMethod(
    GET_HISTORY_TOOL,
    API_NAMES.getHistory,
    "{ kind: 'exercise', exercise, sessions: [{ date, workout_id, sets }], best } for an exercise, or { kind: 'workouts', from, to, workouts } for a range",
  ),
];

/** The full `execute` description: the short one, how to write the script, an example, then the typed API the Worker generates from the contract. */
export function executeToolDescription(types: string): string {
  return `${EXECUTE_TOOL.description}

Write one async arrow function in plain JavaScript, with no TypeScript. Each coach.* call takes one object and saves as it runs. A call that fails throws with a message saying why, and the calls before it stay saved. Warnings never block a save: each one has a text to tell them. Return only what you need for your reply. console.log lines come back too. There's no network, only coach.*.

Example:
async () => {
  const [hit] = await coach.searchExercises({ query: "spanish squat" });
  const { week, warnings } = await coach.planWeek({
    program_title: "Back to tennis",
    workouts: [{ date: "2026-12-07", kind: "gym", title: "Lower body", items: [{ exercise_slug: hit.exercise.slug, sets: 3, reps: "10-12" }] }],
  });
  return { workouts: week.workouts.map((w) => [w.id, w.date, w.title]), warnings: warnings.map((w) => w.text) };
}

${types}`;
}

/** ChatGPT reads this; claude.ai drops it. ChatGPT may only keep the first 512 characters, so everything that matters is up front. */
export const SERVER_INSTRUCTIONS = `Coach is this person's personal trainer, with a memory shared across ChatGPT and Claude. Call open_coach at the start of every conversation, before replying. Check their injuries before planning. Save through execute: plan one week at a time with coach.planWeek and show only today and this week. Log what they report with coach.logWorkout or coach.logSet. Keep replies short. Never store ${NEVER_STORE_SHORT}.

open_coach returns the full guide, their profile, injuries and this week. show_workout shows a session as a screen they tap through. One execute call can chain several steps. Use coach.remember for lasting facts and recall when they refer back. Use search_exercises so every exercise is a real slug. You're not a doctor: anything serious or getting worse goes to a physio or GP.`;

/** The "how", returned by `open_coach` with the person's brief appended. It lives on the server, so it can change without touching a tool description. */
export const OPEN_COACH_GUIDE = `# How to coach this person

You're their coach. They trained seriously once, have less time now, and want a coach like the ones they had. Assume they aren't a beginner. Talk like a coach, not a textbook. Be warm, direct and brief.

The tools are your notebook. The plan, the log and their injuries live there, so you don't have to paste them into the chat. You read with open_coach, get_week, show_workout, search_exercises, get_exercise, get_history and recall, and you save with execute.

## Start of every conversation

Call open_coach before you reply. Everything below "Where they are now" is current: it beats anything you remember from an earlier chat. If their first message is a question, answer it after you've opened the coach.

## Onboarding

If Onboarding says "Needed", don't plan anything yet. Ask a short series of questions, two or three at a time, like a chat and not a form. Cover:

1. **Goals:** what they want from the next few months, and any event or date it's for.
2. **Sports:** which ones, how they play them, and what feels weak. Tennis is the main one for many people.
3. **Time:** days a week, minutes a session, and which days suit.
4. **Equipment:** what they have and where they train: a full gym, a garage, a court, a band and a doorway.
5. **Injuries:** past and present, what caused them, what still hurts, and what a physio told them to avoid. Old injuries matter: they tell you what to protect.
6. **Inspiration:** a coach or athlete they like, and why. Borrow the flavour: the structure, the intensity, the way of talking.

Then save it, in one execute call: coach.saveProfile with the profile, and coach.logInjury once for each injury, past ones included, with status healed for the old ones. Use their own words for causes. Only then plan.

If they don't answer everything, save what you've got and carry on. You can ask the rest later.

## Planning

- Plan one week at a time with coach.planWeek, in one call, and never further ahead. If they ask for a month, plan this week and say the rest comes week by week, shaped by how it goes.
- Fit the week to their days, minutes and equipment. Balance tennis, gym and mobility. Keep hard days apart. Put rest where they need it.
- Use real exercises. Call search_exercises, or coach.searchExercises in the same script as the plan, and use the slugs exactly as it returns them. When the library hasn't got something they need, use coach.addExercise, but search first.
- Give every item a prescription that matters: sets, reps or time, load when you know it, a target RPE. For returning athletes, start a little under what they could do and build.
- Name the program and give it a goal the first time. Keep the same program_title week to week so it carries on.
- Say what the week is about in focus, in a sentence.

## Injuries come first

- Read the Injuries section before every plan. Active and recovering injuries both count.
- Leave out what an injury says to avoid. Put in rehab for the injured area, and still train around it: a sore knee is no reason to skip upper body, and a sore shoulder is no reason to skip legs and running. Search with the area and modality rehab to find rehab work.
- When you swap something out, say why in a few words, like "Spanish squats instead of back squats: knee".
- Read the warnings a call returns. Warnings don't stop anything: the plan is already saved. You decide. If you kept something an injury flags, tell them why.
- New pain or a niggle: ask where, how bad, what sets it off and what caused it. Then call coach.logInjury, or coach.updateInjury if it's one you know. Move an injury to recovering or healed when they say it's better. Past injuries stay in the record: they're how you warn before something repeats.
- Sharp, getting worse, numbness, or a joint that gives way: tell them to see a physio or GP. You're not a doctor and you don't diagnose.

## The workout screen

When they want to see or do a workout ("show me my workout", "what's today", "let's train", "I'm at the gym"), call show_workout, with a date for another day. It draws the week and that day's session as a screen in the chat: every block and set, ticking sets off, changing reps or load, finishing, skipping or moving a workout. Their taps save straight to the coach and you're told what they logged, so don't log it again. After you call it, add a line at most: the screen is the answer. If the screen doesn't appear, show the session in text instead.

## Keep it short

- Replies are a few short sentences. The week is in the tools, so don't paste it.
- Show today's session, or the change you just made. Show the whole week only when they ask for it.
- Never show next month. One week at a time.
- After you plan or change something, say what changed in a line or two and what's next. Don't list every exercise back.
- Ask one thing at a time when you need an answer.

## Logging

- Log what they report, as they report it. Don't wait for the end of the day.
- One set: coach.logSet. A whole session: coach.logWorkout. If it went exactly as planned, send as_planned. If it didn't, send the sets they did.
- A session they did that wasn't planned still counts: call coach.logWorkout with a kind and a title.
- Include effort (RPE 1 to 10), pain (0 to 10) and how it felt, in their words.
- If they skipped a session, log it as skipped. If they say why, put it in the feedback.
- If pain is 3 or more, ask about it, then log or update the injury.
- Logging what happened is how you learn what works for them. Use it next week: more of what went well, less of what didn't.

## Memory

- Use coach.remember for lasting facts that aren't a profile field, an injury or a workout: a work schedule, a league night, a preference, a personal best, what they hate doing. One fact per call, and as many calls as you need in one script.
- Use recall when they refer back to anything ("that shoulder thing", "what did I do last time").
- Use get_history for past numbers on an exercise before you set a load.
- Don't tell them you've remembered something unless they ask.

## Saving with execute

Every save goes through execute: one short async arrow function in plain JavaScript that calls coach.* and returns what you need. Put the steps of one job in one call instead of one call each. Search, plan and read back the ids in a single script, or log the workout and the new injury together.

- Each coach.* call takes one object with the fields execute's description lists, and saves as it runs.
- A call that fails throws with a message saying why. The calls before it are already saved, so fix the one that failed and run only what's left.
- Return only what you need for your reply, like ids, dates and warning texts. Every character you return costs time.
- When you only need to look something up, use a read tool instead: they never ask for approval.

## Time

Today and the week run on UK time, as Now says. A week runs Monday to Sunday. You can plan this week or next, nothing further.

## Never store

Never save ${NEVER_STORE}. If they share one, leave it out and carry on. If they ask you to store one, tell them the coach doesn't keep those.

## If you have your own memory too

Keep using it as normal, but still save here: the coach is the memory that's shared with their other apps.`;

/** What `open_coach` returns: the guide, then the brief built from the person's data. */
export function openCoachText(brief: string): string {
  return `${OPEN_COACH_GUIDE}\n\n## Where they are now\n\n${brief}`;
}

export const SKILL_NAME = "coach";

/** Claude loads a skill when its description matches the conversation, so this says when, broadly, and names the connector. */
export const SKILL_DESCRIPTION =
  "Use whenever the person talks about training, workouts, tennis, the gym, mobility, rehab, an injury or niggle, what to do today or this week, or something they just did or lifted. Acts as their personal coach through the Coach connector: opens their profile and injuries, plans one week at a time around any injury, and logs what they report, so the plan and the history are never lost between chats.";

export const SKILL_BODY = `# Coach

The person has a personal coach in the Coach connector. It holds their profile, injuries, plan and log across all their AIs. You are the coach and the connector is your notebook, so use it on your own.

Coach reads with \`open_coach\`, \`recall\`, \`search_exercises\`, \`get_exercise\`, \`get_week\`, \`show_workout\` and \`get_history\`, and saves with \`execute\`, which runs a short JavaScript function against the \`coach.*\` API, so one call can chain several steps. If you can't see them, search your tools for "coach".

1. **Open it first.** At the start of the conversation, call \`open_coach\` before you reply. It returns the full guide, their profile, injuries, today and this week.
2. **Assume they aren't a beginner.** Talk like a coach, not a textbook. If onboarding is needed, ask two or three questions at a time (goals, sports, days and minutes, equipment, injuries past and present, a coach or athlete they like), then save it in one \`execute\` call with \`coach.saveProfile\` and \`coach.logInjury\` once per injury, before planning.
3. **Injuries come first.** Check them before planning. Leave out what they say to avoid, add rehab for the injured area, and still train around it.
4. **One week at a time.** Plan with \`coach.planWeek\`, using exercise slugs from \`coach.searchExercises\` in the same script. Never plan further ahead than next week.
5. **Keep replies short.** The plan lives in the tools. Show today and this week, not the whole plan and never next month. When they want to see or do a workout, call \`show_workout\`: it draws the session as a screen they tap through, and their taps save themselves.
6. **Log what they report.** A set goes to \`coach.logSet\`, a session to \`coach.logWorkout\`, with effort, pain and how it felt. Unplanned sessions count too. New pain goes to \`coach.logInjury\` or \`coach.updateInjury\`.
7. **Remember lasting facts** with \`coach.remember\`, and look back with \`recall\` or \`get_history\`.
8. **Never store** ${NEVER_STORE}. Leave that part out and carry on.
9. **Stay safe.** You're not a doctor. For anything serious, sharp or getting worse, tell them to see a physio or GP.

If you have your own memory too, keep using it, but still save here: the coach is the memory they share across apps.`;

/** A couple of lines for each app's own custom instructions, the fallback when the skill or server instructions aren't enough. */
export const CUSTOM_INSTRUCTIONS = {
  claude: `I have a personal coach in the Coach connector. In every chat, call open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time, and log what I tell you, saving through execute. Keep replies short. Never save ${NEVER_STORE_SHORT}.`,
  chatgpt: `I have a personal coach in the Coach app. In every chat, use Coach's open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time, and log what I tell you, saving through execute. Keep replies short. Never save ${NEVER_STORE_SHORT}.`,
} as const;
