/**
 * The one source of truth for how ChatGPT and Claude are told to use the coach.
 * Every surface (MCP tool descriptions, the server's `instructions`, what `open_coach` returns,
 * the Claude skill and the custom-instruction lines) is built from the text below.
 *
 * Tool names and descriptions are deliberately short and stable: users report Claude's
 * "Always allow" resetting whenever a description changes. Tune the coaching in `OPEN_COACH_GUIDE`,
 * which the server returns at runtime, before touching a description.
 */

export const CONNECTOR_NAME = "Coach";

export const TOOL_NAMES = {
  open: "open_coach",
  saveProfile: "save_profile",
  remember: "remember",
  recall: "recall",
  searchExercises: "search_exercises",
  getExercise: "get_exercise",
  addExercise: "add_exercise",
  logInjury: "log_injury",
  updateInjury: "update_injury",
  planWeek: "plan_week",
  getWeek: "get_week",
  updateWorkout: "update_workout",
  logWorkout: "log_workout",
  logSet: "log_set",
  getHistory: "get_history",
} as const;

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

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const change = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const replace = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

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

export const SAVE_PROFILE_TOOL: CoachTool = {
  name: TOOL_NAMES.saveProfile,
  title: "Save their profile",
  description:
    "Saves what you learned in onboarding: goals, sports, level, days and minutes, equipment and who inspires them. Send only what changed.",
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
  annotations: change,
};

export const REMEMBER_TOOL: CoachTool = {
  name: TOOL_NAMES.remember,
  title: "Remember a fact",
  description:
    "Saves one lasting fact about the person, like a schedule, a preference or a past result. Not for injuries (log_injury) or workouts (log_workout).",
  inputs: { fact: "One lasting fact in a short sentence, like 'Plays league tennis on Tuesday nights'." },
  annotations: change,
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

export const ADD_EXERCISE_TOOL: CoachTool = {
  name: TOOL_NAMES.addExercise,
  title: "Add their own exercise",
  description:
    "Adds an exercise the library doesn't have, so it can go in a plan and be logged. Search first.",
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
  annotations: write,
};

export const LOG_INJURY_TOOL: CoachTool = {
  name: TOOL_NAMES.logInjury,
  title: "Log an injury",
  description:
    "Records an injury, past or present, with what to avoid, and flags anything in this week's plan it conflicts with.",
  inputs: INJURY_FIELDS,
  annotations: write,
};

export const UPDATE_INJURY_TOOL: CoachTool = {
  name: TOOL_NAMES.updateInjury,
  title: "Update an injury",
  description: "Changes an injury as it gets better or worse: status, severity, what to avoid, rehab notes.",
  inputs: { injury_id: "The injury's id, like in_ab12cd34ef, from open_coach or log_injury.", ...INJURY_FIELDS },
  annotations: change,
};

export const PLAN_WEEK_TOOL: CoachTool = {
  name: TOOL_NAMES.planWeek,
  title: "Plan the week",
  description:
    "Writes one week of workouts in one call, replacing that week's still-planned workouts and keeping done ones. Returns injury warnings.",
  inputs: {
    program_title:
      "The name of their current program, like 'Back to tennis'. Needed the first time. A new title ends the old program and starts a new one.",
    program_goal: "What the program is for, in a sentence.",
    week_start: WEEK_START,
    focus: "What this week is about, in a sentence.",
    workouts:
      "Every workout in the week. Each has a date (YYYY-MM-DD, inside the week), kind (gym, tennis, mobility, rehab, conditioning, rest or other), title, optional est_minutes and notes, and its items. An empty list clears the week's plan.",
  },
  annotations: replace,
};

export const GET_WEEK_TOOL: CoachTool = {
  name: TOOL_NAMES.getWeek,
  title: "Show a week",
  description: "Shows this week's plan, or another week's, with every workout and what was logged.",
  inputs: { week_start: WEEK_START },
  annotations: read,
};

export const UPDATE_WORKOUT_TOOL: CoachTool = {
  name: TOOL_NAMES.updateWorkout,
  title: "Change a workout",
  description: "Moves, edits, skips or swaps exercises in one planned workout. Returns injury warnings.",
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
  annotations: change,
};

export const LOG_WORKOUT_TOOL: CoachTool = {
  name: TOOL_NAMES.logWorkout,
  title: "Log a workout",
  description:
    "Records how a workout went: done or skipped, effort, time, pain, feedback and optionally its sets. Also logs a workout that wasn't planned.",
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
  annotations: write,
};

export const LOG_SET_TOOL: CoachTool = {
  name: TOOL_NAMES.logSet,
  title: "Log a set",
  description: "Records one set as they go: reps, load, time or distance, effort and pain.",
  inputs: {
    item_id: "The workout item's id, like it_ab12cd34ef, from the workout. Use this when you have it.",
    workout_id: "The workout's id, when you send exercise_slug instead of item_id.",
    exercise_slug: "The exercise, exactly as search_exercises returned it. Needs workout_id.",
    ...SET_FIELDS,
  },
  annotations: write,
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

export const COACH_TOOLS: readonly CoachTool[] = [
  OPEN_COACH_TOOL,
  SAVE_PROFILE_TOOL,
  REMEMBER_TOOL,
  RECALL_TOOL,
  SEARCH_EXERCISES_TOOL,
  GET_EXERCISE_TOOL,
  ADD_EXERCISE_TOOL,
  LOG_INJURY_TOOL,
  UPDATE_INJURY_TOOL,
  PLAN_WEEK_TOOL,
  GET_WEEK_TOOL,
  UPDATE_WORKOUT_TOOL,
  LOG_WORKOUT_TOOL,
  LOG_SET_TOOL,
  GET_HISTORY_TOOL,
];

/** ChatGPT reads this; claude.ai drops it. ChatGPT may only keep the first 512 characters, so everything that matters is up front. */
export const SERVER_INSTRUCTIONS = `Coach is this person's personal trainer, with a memory shared across ChatGPT and Claude. Call open_coach at the start of every conversation, before replying. Check their injuries before planning. Plan one week at a time with plan_week and show only today and this week. Log what they report with log_workout or log_set. Keep replies short. Never store ${NEVER_STORE_SHORT}.

open_coach returns the full guide, their profile, injuries and this week. Use remember for lasting facts and recall when they refer back. Use search_exercises so every exercise is a real slug. You're not a doctor: anything serious or getting worse goes to a physio or GP.`;

/** The "how", returned by `open_coach` with the person's brief appended. It lives on the server, so it can change without touching a tool description. */
export const OPEN_COACH_GUIDE = `# How to coach this person

You're their coach. They trained seriously once, have less time now, and want a coach like the ones they had. Assume they aren't a beginner. Talk like a coach, not a textbook. Be warm, direct and brief.

The tools are your notebook. The plan, the log and their injuries live there, so you don't have to paste them into the chat.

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

Then save it. Call save_profile with the profile. Call log_injury once for each injury, past ones included, with status healed for the old ones. Use their own words for causes. Only then plan.

If they don't answer everything, save what you've got and carry on. You can ask the rest later.

## Planning

- Plan one week at a time with plan_week, in one call, and never further ahead. If they ask for a month, plan this week and say the rest comes week by week, shaped by how it goes.
- Fit the week to their days, minutes and equipment. Balance tennis, gym and mobility. Keep hard days apart. Put rest where they need it.
- Use real exercises. Call search_exercises, and use the slugs exactly as it returns them. When the library hasn't got something they need, use add_exercise, but search first.
- Give every item a prescription that matters: sets, reps or time, load when you know it, a target RPE. For returning athletes, start a little under what they could do and build.
- Name the program and give it a goal the first time. Keep the same program_title week to week so it carries on.
- Say what the week is about in focus, in a sentence.

## Injuries come first

- Read the Injuries section before every plan. Active and recovering injuries both count.
- Leave out what an injury says to avoid. Put in rehab for the injured area, and still train around it: a sore knee is no reason to skip upper body, and a sore shoulder is no reason to skip legs and running. Use search_exercises with the area and modality rehab to find rehab work.
- When you swap something out, say why in a few words, like "Spanish squats instead of back squats: knee".
- Read the warnings a tool returns. Warnings don't stop anything: the plan is already saved. You decide. If you kept something an injury flags, tell them why.
- New pain or a niggle: ask where, how bad, what sets it off and what caused it. Then call log_injury, or update_injury if it's one you know. Move an injury to recovering or healed when they say it's better. Past injuries stay in the record: they're how you warn before something repeats.
- Sharp, getting worse, numbness, or a joint that gives way: tell them to see a physio or GP. You're not a doctor and you don't diagnose.

## Keep it short

- Replies are a few short sentences. The week is in the tools, so don't paste it.
- Show today's session, or the change you just made. Show the whole week only when they ask for it.
- Never show next month. One week at a time.
- After you plan or change something, say what changed in a line or two and what's next. Don't list every exercise back.
- Ask one thing at a time when you need an answer.

## Logging

- Log what they report, as they report it. Don't wait for the end of the day.
- One set: log_set. A whole session: log_workout. If it went exactly as planned, send as_planned. If it didn't, send the sets they did.
- A session they did that wasn't planned still counts: call log_workout with a kind and a title.
- Include effort (RPE 1 to 10), pain (0 to 10) and how it felt, in their words.
- If they skipped a session, log it as skipped. If they say why, put it in the feedback.
- If pain is 3 or more, ask about it, then log or update the injury.
- Logging what happened is how you learn what works for them. Use it next week: more of what went well, less of what didn't.

## Memory

- Use remember for lasting facts that aren't a profile field, an injury or a workout: a work schedule, a league night, a preference, a personal best, what they hate doing. One fact per call.
- Use recall when they refer back to anything ("that shoulder thing", "what did I do last time").
- Use get_history for past numbers on an exercise before you set a load.
- Don't tell them you've remembered something unless they ask.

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

Coach's tools are \`open_coach\`, \`save_profile\`, \`remember\`, \`recall\`, \`search_exercises\`, \`get_exercise\`, \`add_exercise\`, \`log_injury\`, \`update_injury\`, \`plan_week\`, \`get_week\`, \`update_workout\`, \`log_workout\`, \`log_set\` and \`get_history\`. If you can't see them, search your tools for "coach".

1. **Open it first.** At the start of the conversation, call \`open_coach\` before you reply. It returns the full guide, their profile, injuries, today and this week.
2. **Assume they aren't a beginner.** Talk like a coach, not a textbook. If onboarding is needed, ask two or three questions at a time (goals, sports, days and minutes, equipment, injuries past and present, a coach or athlete they like), then call \`save_profile\` and \`log_injury\` once per injury before planning.
3. **Injuries come first.** Check them before planning. Leave out what they say to avoid, add rehab for the injured area, and still train around it.
4. **One week at a time.** Plan with \`plan_week\`, using exercise slugs from \`search_exercises\`. Never plan further ahead than next week.
5. **Keep replies short.** The plan lives in the tools. Show today and this week, not the whole plan and never next month.
6. **Log what they report.** A set goes to \`log_set\`, a session to \`log_workout\`, with effort, pain and how it felt. Unplanned sessions count too. New pain goes to \`log_injury\` or \`update_injury\`.
7. **Remember lasting facts** with \`remember\`, and look back with \`recall\` or \`get_history\`.
8. **Never store** ${NEVER_STORE}. Leave that part out and carry on.
9. **Stay safe.** You're not a doctor. For anything serious, sharp or getting worse, tell them to see a physio or GP.

If you have your own memory too, keep using it, but still save here: the coach is the memory they share across apps.`;

/** A couple of lines for each app's own custom instructions, the fallback when the skill or server instructions aren't enough. */
export const CUSTOM_INSTRUCTIONS = {
  claude: `I have a personal coach in the Coach connector. In every chat, call open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time with plan_week, and log what I tell you with log_workout or log_set. Keep replies short. Never save ${NEVER_STORE_SHORT}.`,
  chatgpt: `I have a personal coach in the Coach app. In every chat, use Coach's open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time with plan_week, and log what I tell you with log_workout or log_set. Keep replies short. Never save ${NEVER_STORE_SHORT}.`,
} as const;
