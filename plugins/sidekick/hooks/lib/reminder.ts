// Context-window reminders: pure helpers, no `$` and no state.

import type { ReminderLevel } from '../../types'

export type Thresholds = { caution: number; alert: number }

export const DEFAULT_THRESHOLDS: Thresholds = { caution: 50, alert: 75 }

const isPercent = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100

/**
 * Picks the thresholds: a percentage from the mod's settings, else the default.
 * An alert at or below the caution falls back to the defaults.
 */
export function pickThresholds(options: { cautionPercent?: unknown; alertPercent?: unknown }): Thresholds {
  const caution = isPercent(options.cautionPercent) ? options.cautionPercent : DEFAULT_THRESHOLDS.caution
  const alert = isPercent(options.alertPercent) ? options.alertPercent : DEFAULT_THRESHOLDS.alert
  return alert > caution ? { caution, alert } : DEFAULT_THRESHOLDS
}

/** Which threshold the fill has crossed, if any. */
export function levelFor(percent: number | undefined, t: Thresholds): ReminderLevel | null {
  if (percent === undefined) return null
  if (percent >= t.alert) return 'alert'
  if (percent >= t.caution) return 'caution'
  return null
}

/** True when `next` is a higher level than `current`: the one that is announced. */
export function isHigher(next: ReminderLevel | null, current: ReminderLevel | null): boolean {
  const rank = (level: ReminderLevel | null): number => (level === 'alert' ? 2 : level === 'caution' ? 1 : 0)
  return rank(next) > rank(current)
}

export function reminderText(level: ReminderLevel, percent: number): string {
  return level === 'alert'
    ? `The context window is ${percent}% full and nearly out of room. Compact soon, before the model starts losing the thread.`
    : `The context window is ${percent}% full and getting large. Consider compacting the conversation.`
}
