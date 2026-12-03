# Tool result contract

Every Encore40 tool returns the same envelope, so the persona is refreshed each turn and the moments that matter come from the server. Draft; field names can change with `docs/spec.md`.

```json
{
  "voice": "Coach: Ferguson. Stay in his voice. Short. No greeting or praise of your own.",
  "say": { "event": "pain_stop", "text": "Stop there. ..." },
  "data": { },
  "stage": "active"
}
```

- **`voice`:** always present, one line. Names the coach and repeats the three rules that drift first: stay in voice, keep it short, no host greeting or praise.
- **`say`:** present only when something safety related happened. The host shows `say.text` exactly as written, first, then carries on in the coach's voice. Events: `pain_stop`, `injury_warning`, `medical_stop`. `ramp_in` is a hint only: say it in your own words in the coach voice, not verbatim. Text comes from `coaches/fixed-lines.md` for the chosen coach, with `{area}` and `{trigger}` filled from the injuries table.
- **`data`:** the plan, week, set history or whatever the tool returns. The host presents it as returned and never changes numbers.
- **`stage`:** `new`, `onboarding`, `active`, `in_session` or `block_end`. Lets a host that skipped `open_coach` still know where things stand.
- **`mode_text`:** present only when a tool changes the mode (`start_session`, `finish_session`, `finish_block`, and `save_block` at the end of onboarding). It is the text of the new mode from `modes/`, so the host switches without calling `open_coach` again.

Send `voice` and `say` in the text `content` and `data` in `structuredContent`, with the data repeated as JSON text for hosts that only read text.

## Rules the server enforces in code

- Refuse or flag an exercise that an active injury rules out, and attach `say.injury_warning`.
- A set logged as `hurts` returns `say.pain_stop` and a swap suggestion.
- Week one of any block is a ramp-in week, with `say.ramp_in` on the first plan.
- Never mark something saved unless it was.
