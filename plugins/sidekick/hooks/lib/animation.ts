// Which frame the mascot is on. Pure bookkeeping, no `$`: the engine refuses a
// module that stores or passes `$`, so the timer and the blit are written
// at the hook's call site (register.tsx) and ask this module what to show.
//
// A drawing shows the current step's sprite. The loop waits out that step,
// then blits the next sprite straight onto the mounted Raster (no re-render).
// A mood change takes effect in the drawing at once (state redraws it) and in
// the loop at its next wake-up.

import type { Mood } from '../../types'
import type { Palette, Sprite, Step } from './sprite'
import { drawable } from './mascots'

export const RASTER_KEY = 'mascot'

/** How often a still mood (asleep) checks whether the mood changed. */
const STILL_POLL_MS = 1000

let mascot = 'fox'
let wanted: Mood = 'idle'
let playing: Mood = 'idle'
let step = 0

const stepsOf = (mood: Mood) => drawable(mascot).stepsOf(mood)

/** Picks the mascot (the `mascot` setting); set again by every reload. */
export function setMascot(name: string): void {
  mascot = name
  step = 0
}

/** The palette the chosen mascot's sprites are drawn in. */
export function mascotPalette(): Palette {
  return drawable(mascot).palette
}

/** What the pane calls the chosen mascot: "fox", "robot". */
export function mascotLabel(): string {
  return drawable(mascot).label
}

/** Tells the loop which mood to play; the change shows at its next wake-up. */
export function setMood(mood: Mood): void {
  wanted = mood
}

/** The sprite a drawing of `mood` shows now, in step with the loop. */
export function currentSprite(mood: Mood): Sprite {
  const steps = stepsOf(mood)
  return steps[mood === playing ? step : 0]!.sprite
}

/** How long the loop waits before its next `advance`. */
export function currentWait(): number {
  return stepsOf(playing)[step]!.ms || STILL_POLL_MS
}

/** Moves the loop on one step: the sprite to blit, if any, and the next wait. */
export function advance(): { sprite?: Sprite; waitMs: number } {
  if (playing !== wanted) {
    playing = wanted
    step = 0
    return { sprite: stepsOf(playing)[0]!.sprite, waitMs: currentWait() }
  }
  const steps = stepsOf(playing)
  if (steps.length < 2) return { waitMs: STILL_POLL_MS }
  step = (step + 1) % steps.length
  return { sprite: steps[step]!.sprite, waitMs: currentWait() }
}

// --- The picker: every mascot at once ----------------------------------------------------
// Each mascot in the grid has its own step and its own wake-up time, so they blink and
// hop out of step. All of them play the same mood (the pane's). `now` is the caller's
// clock, in ms: this module has no clock.

type Dancer = { mood: Mood; step: number; due: number }
const dancers = new Map<string, Dancer>()

const stepsFor = (name: string, mood: Mood): readonly Step[] => drawable(name).stepsOf(mood)

/** The sprite a picker drawing of `name` shows now. */
export function pickerSprite(name: string, mood: Mood): Sprite {
  const steps = stepsFor(name, mood)
  const dancer = dancers.get(name)
  return steps[dancer !== undefined && dancer.mood === mood ? dancer.step % steps.length : 0]!.sprite
}

/**
 * Moves every mascot in `names` on to the frame it should be on at `now`: the sprites that
 * changed (to blit), and how long until the next one is due. A mascot seen for the first
 * time, or after a mood change, starts on a step of its own so they don't move in unison.
 */
export function pickerAdvance(
  names: readonly string[],
  mood: Mood,
  now: number,
): { frames: { name: string; sprite: Sprite }[]; waitMs: number } {
  for (const name of dancers.keys()) if (!names.includes(name)) dancers.delete(name)
  const frames: { name: string; sprite: Sprite }[] = []
  let soonest = Infinity
  names.forEach((name, index) => {
    const steps = stepsFor(name, mood)
    let dancer = dancers.get(name)
    if (dancer === undefined || dancer.mood !== mood || dancer.step >= steps.length) {
      const first = steps.length > 1 ? (index * 3) % steps.length : 0
      const hold = steps[first]!.ms || STILL_POLL_MS
      dancer = { mood, step: first, due: now + hold - ((index * 397) % hold) } // part-way through its first step
      dancers.set(name, dancer)
      frames.push({ name, sprite: steps[first]!.sprite })
    } else if (now >= dancer.due && steps.length > 1) {
      dancer.step = (dancer.step + 1) % steps.length
      dancer.due = now + (steps[dancer.step]!.ms || STILL_POLL_MS)
      frames.push({ name, sprite: steps[dancer.step]!.sprite })
    } else if (steps.length < 2) {
      dancer.due = now + STILL_POLL_MS
    }
    soonest = Math.min(soonest, dancer.due)
  })
  return { frames, waitMs: Math.max(30, Math.min(STILL_POLL_MS, soonest - now)) }
}

/** Forgets the dancers (the picker closed), so the next time starts out of step again. */
export function pickerReset(): void {
  dancers.clear()
}
