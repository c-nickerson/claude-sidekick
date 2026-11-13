// Cache keep-alive: pure helpers, no `$` and no state.
//
// The prompt cache lapses a fixed time after it was last read or written. While the
// person is away, Sidekick pings it with a tiny fork shortly before it would lapse, so
// the next real turn reads the conversation at the cache-read rate instead of writing
// it afresh.

import type { CacheTtl } from '../../types'

const TTL_MS: Record<CacheTtl, number> = { '5m': 5 * 60_000, '1h': 60 * 60_000 }
/** How early a ping lands, so a slow fork still gets there before the cache lapses. */
const MARGIN_MS = 30_000
/** Stop pinging once the person has been away this long (minutes), unless the setting says. */
export const DEFAULT_MAX_IDLE_MIN = 30
/** How long to wait before looking again when a turn or a summary is running. */
export const BUSY_RETRY_MS = 5_000

/** What the fork is asked: the shortest reply that still reads the whole cached prefix. */
export const PING_PROMPT = 'Cache keep-alive ping. Reply with the single word "ok" and nothing else.'

/** The cache lifetime the setting names; anything but '1h' is the 5 minute default. */
export function pickTtl(value: unknown): CacheTtl {
  return value === '1h' ? '1h' : '5m'
}

/** Minutes of idleness after which pings stop, as milliseconds. */
export function pickMaxIdleMs(value: unknown): number {
  const minutes = typeof value === 'number' && Number.isFinite(value) && value >= 1 ? value : DEFAULT_MAX_IDLE_MIN
  return minutes * 60_000
}

/** Milliseconds until the cache should be pinged (0 when that is now or past). */
export function pingDelay(touchedAt: number, now: number, ttl: CacheTtl): number {
  const ttlMs = TTL_MS[ttl]
  const margin = Math.min(MARGIN_MS, ttlMs / 10)
  return Math.max(0, touchedAt + ttlMs - margin - now)
}

/** Whether the person has been away longer than the limit, measured from their last finished turn. */
export function isIdleTooLong(activeAt: number, now: number, maxIdleMs: number): boolean {
  return now - activeAt >= maxIdleMs
}

/** A short "4m 10s" for the status line; negative becomes 0s. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(seconds / 60)
  return m === 0 ? `${seconds}s` : `${m}m ${seconds % 60}s`
}
