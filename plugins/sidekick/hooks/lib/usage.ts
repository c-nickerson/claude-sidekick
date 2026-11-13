// The usage log: a Markdown table of what each call cost in tokens, so the main
// session's use and Sidekick's can be compared turn by turn. Pure (no `$`, no state):
// register.tsx reads and writes the file, this module formats it.
//
// One row per call: the main loop's turn, a summary fork (or lite call), or an ask.

/** Where the logs go, relative to the project root: one file per session. */
export const USAGE_DIR = '.claude/sidekick/usage'

/** Who spent the tokens. */
export type UsageWho = 'main' | 'sidekick' | 'ask'

/** A call's counts, as ModelUsage spells them. */
export type UsageCounts = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

export type UsageRow = {
  /** Wall-clock time, ms since the epoch. */
  at: number
  /** The user turn it belongs to (prompts sent so far this session). */
  turn: number
  who: UsageWho
  usage: UsageCounts
  /** The model that answered, when known. */
  model?: string
  /** How long the call took. */
  ms?: number
  /** Anything worth knowing about the call: `fork`, `lite`, `effort low`. */
  note?: string
}

const COLUMNS = ['time', 'turn', 'who', 'model', 'input', 'cache read', 'cache write', 'output', 'ms', 'note']

/** The file's top: what it is, which session, and the table's header. */
export function usageHeader(sessionId: string, startedAt: string): string {
  return [
    '# Sidekick token usage',
    '',
    `Session \`${sessionId}\`, started ${startedAt}.`,
    'One row per call. `main` is the session\'s own turn; `sidekick` is the summary of that turn;',
    '`ask` is a /sidekick ask. Counts are tokens: `input` is uncached, `cache read` and `cache write` are the prompt cache.',
    '',
    `| ${COLUMNS.join(' | ')} |`,
    `| ${COLUMNS.map((name, i) => (i === 2 || i === 3 || i === 9 ? ':---' : '---:')).join(' | ')} |`,
    '',
  ].join('\n')
}

/** `HH:MM:SS` in the machine's local time. */
function clock(at: number): string {
  const d = new Date(at)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** One table row, newline-terminated. */
export function usageRow(row: UsageRow): string {
  const u = row.usage
  const cells = [
    clock(row.at),
    String(row.turn),
    row.who,
    row.model ?? '',
    String(u.input_tokens),
    String(u.cache_read_input_tokens),
    String(u.cache_creation_input_tokens),
    String(u.output_tokens),
    row.ms === undefined ? '' : String(Math.round(row.ms)),
    (row.note ?? '').replace(/\|/g, '/'),
  ]
  return `| ${cells.join(' | ')} |\n`
}

/** Appends a row to the log's text (a log with no trailing newline gets one first). */
export function appendUsage(text: string, row: UsageRow): string {
  return (text.endsWith('\n') ? text : `${text}\n`) + usageRow(row)
}

/** One parsed row of the table; `turn` is the user turn, the counts are tokens. */
export type ParsedRow = {
  turn: number
  who: string
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

/** Reads a log's rows back (the report tool and the tests use it). Lines that aren't rows are skipped. */
export function parseUsage(text: string): ParsedRow[] {
  const rows: ParsedRow[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue
    const cells = line
      .slice(1, line.lastIndexOf('|'))
      .split('|')
      .map(cell => cell.trim())
    const turn = Number(cells[1])
    const who = cells[2]
    if (!Number.isInteger(turn) || who === undefined || cells[2] === 'who') continue
    rows.push({
      turn,
      who,
      input: Number(cells[4]) || 0,
      cacheRead: Number(cells[5]) || 0,
      cacheWrite: Number(cells[6]) || 0,
      output: Number(cells[7]) || 0,
    })
  }
  return rows
}
