// What Sidekick asks the fork (a turn summary, or the person's question), how
// it reads the reply, and how it counts the cost. Pure: no `$`, no state
// (register.tsx makes the calls and keeps the results).

import type { Choice, ForkCosts } from '../../types'

/** The fork's `usage`, as ModelUsage spells it. */
type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** The session's fork costs with one more fork added. */
export function addFork(costs: ForkCosts, usage: Usage, effort: string | undefined, ms: number): ForkCosts {
  return {
    forks: costs.forks + 1,
    input: costs.input + usage.input_tokens,
    cacheRead: costs.cacheRead + usage.cache_read_input_tokens,
    cacheWrite: costs.cacheWrite + usage.cache_creation_input_tokens,
    output: costs.output + usage.output_tokens,
    last: {
      input: usage.input_tokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens,
      output: usage.output_tokens,
      effort,
      ms,
    },
  }
}

/** The one message the fork answers for `/sidekick ask`. */
export function askPrompt(question: string): string {
  return [
    '[Sidekick] The user asked Sidekick, a side panel in this Claude Code session, a',
    'question about the session so far. It is not a request to the main assistant and',
    'needs no action. You have no tools here: do not call any. Answer straight away,',
    'without deliberating, in plain text of at most four sentences.',
    '',
    `Question: ${question}`,
  ].join('\n')
}

/** The longest final reply passed into the fork prompt, in characters. */
const ANSWER_LIMIT = 4000
const PROMPT_LIMIT = 1500

function clip(text: string): string {
  const t = text.trim()
  return t.length > PROMPT_LIMIT ? `${t.slice(0, PROMPT_LIMIT)}
[... cut at ${PROMPT_LIMIT} characters]` : t
}

/**
 * The one message the fork answers. The fork replays the main thread's last
 * request, which does not hold the turn's final reply, so the reply rides
 * along here. It asks for haste in words (no tools, no deliberation) so the
 * fork can leave effort unset and still read the main thread's cache. A `lite`
 * summary, which can't see the session, also gets the user's last prompt.
 */
export function forkPrompt(answer: string, covers = 1, userPrompt?: string): string {
  const span = covers > 1 ? `the last ${covers} turns` : 'this turn'
  const reply = answer.trim()
  const shown =
    reply === ''
      ? '(The turn ended with no visible reply.)'
      : reply.length > ANSWER_LIMIT
        ? `${reply.slice(0, ANSWER_LIMIT)}\n[... cut at ${ANSWER_LIMIT} characters]`
        : reply

  return [
    '[Sidekick] This message comes from Sidekick, a side panel that summarizes this',
    'Claude Code session for the user. It is not from the user and needs no action.',
    'You have no tools here: do not call any. Answer straight away, without',
    'deliberating, in exactly this format and nothing else:',
    '',
    `DID: <one sentence, at most 20 words: what the assistant did in ${span}>`,
    'NEXT: <one sentence, at most 20 words: the most useful next step for the user>',
    'CHOICES: <none, unless 2 or 3 clearly different next steps are open; then leave this empty and give one line each below>',
    "- <button label, at most 5 words> | <the prompt to send, in the user's voice, at most 25 words>",
    `PROBLEMS: <errors, failed commands or tests, reverted attempts or blockers hit in ${span}, separated by " | ", at most 3, or none>`,
    '',
    ...(userPrompt === undefined
      ? []
      : [
          'This is a standalone request: you cannot see the session. The user last asked:',
          '<<<',
          clip(userPrompt),
          '>>>',
          '',
        ]),
    `The assistant's final reply, at the end of ${span}, was:`,
    '<<<',
    shown,
    '>>>',
  ].join('\n')
}

export type ParsedSummary = {
  did: string
  next: string
  /** Two or three next steps as buttons; absent when the reply gave fewer than two. */
  choices?: Choice[]
  /** What went wrong on the turn; absent when the reply said none. */
  problems?: string[]
}

/** Reads the fork's reply; undefined when it holds nothing usable. Fields it doesn't know are skipped. */
export function parseSummary(text: string): ParsedSummary | undefined {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')

  let did = ''
  let next = ''
  const choices: Choice[] = []
  let problems: string[] | undefined
  let inChoices = false

  for (const line of lines) {
    const field = /^\**([A-Z]+)\**\s*:\s*(.*)$/i.exec(line)
    if (field !== null) {
      const key = field[1]!.toUpperCase()
      const value = field[2]!.trim()
      inChoices = key === 'CHOICES'
      if (key === 'DID') did = value
      else if (key === 'NEXT') next = value
      else if (key === 'CHOICES') pushChoice(choices, value)
      else if (key === 'PROBLEMS') problems = splitList(value, '|').map(item => item.slice(0, 160)).slice(0, 3)
      continue
    }
    if (inChoices) pushChoice(choices, line)
  }

  // No DID and no NEXT: the reply ignored the format (a refusal, say). Its first
  // line is not a summary, so it is reported as a failure rather than shown as one.
  if (did === '' && next === '') return undefined

  const summary: ParsedSummary = { did, next }
  // One option is just the next step: buttons are for a choice between several.
  if (choices.length >= 2) summary.choices = choices.slice(0, 3)
  if (problems !== undefined && problems.length > 0) summary.problems = problems
  return summary
}

/** Adds `label | prompt` (bullet or not) to `choices`; "none" and blanks add nothing. */
function pushChoice(choices: Choice[], line: string): void {
  const text = stripBullet(line)
  if (/^(none|n\/a|-)?\.?$/i.test(text)) return
  const bar = text.indexOf('|')
  const label = (bar < 0 ? text.split(/\s+/).slice(0, 5).join(' ') : text.slice(0, bar)).trim().slice(0, 40)
  const prompt = (bar < 0 ? text : text.slice(bar + 1)).trim().slice(0, 300)
  if (label !== '' && prompt !== '') choices.push({ label, prompt })
}

/** A list field's items; "none" (or nothing) is an empty list. */
function splitList(value: string, separator: ',' | '|'): string[] {
  if (/^(none|n\/a|-)?\.?$/i.test(value.trim())) return []
  return value
    .split(separator)
    .map(item => item.trim())
    .filter(item => item !== '')
}

function stripBullet(line: string): string {
  return line.replace(/^[-*•]\s*/, '').trim()
}

/** Whether a finished turn starts a summary: every Nth, and always while the pane has none. */
export function shouldSummarize(pendingTurns: number, every: number, hasSummary: boolean): boolean {
  return !hasSummary || pendingTurns >= every
}
