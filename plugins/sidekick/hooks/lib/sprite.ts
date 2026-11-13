// Sprite helpers shared by every mascot: the 18x16 palette-indexed grid, the helpers
// that edit one (paint, shift, box), and the two encodings the pane draws: a terminal
// Raster (one "▀" cell per two stacked pixels, so 18 columns x 8 rows) and an SVG.
// Pure, no `$`.
//
// Sprites are palette-indexed text grids, one character per pixel; `.` is transparent.


export const WIDTH = 18
export const HEIGHT = 16
export const COLUMNS = WIDTH
export const ROWS = HEIGHT / 2

export type Sprite = readonly string[]

export type Palette = Record<string, number | undefined>


export type Pixel = readonly [x: number, y: number, color: string]

export function paint(sprite: Sprite, pixels: readonly Pixel[]): Sprite {
  const grid = sprite.map(row => row.split(''))
  for (const [x, y, color] of pixels) {
    const row = grid[y]
    if (row !== undefined && x >= 0 && x < row.length) row[x] = color
  }
  return grid.map(row => row.join(''))
}

/** The whole sprite moved by (dx, dy) pixels; what moves off the edge is lost. */
export function shift(sprite: Sprite, dx: number, dy: number): Sprite {
  return sprite.map((_, y) =>
    Array.from({ length: WIDTH }, (_, x) => sprite[y - dy]?.[x - dx] ?? '.').join(''),
  )
}

/** Every pixel in the box from (x, y), w wide and h tall. */
export function box(x: number, y: number, w: number, h: number, color: string): Pixel[] {
  const pixels: Pixel[] = []
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) pixels.push([x + dx, y + dy, color])
  return pixels
}

/** A sprite held for `ms`; a mood loops its steps. One step is a still. */
export type Step = { sprite: Sprite; ms: number }

export const step = (sprite: Sprite, ms: number): Step => ({ sprite, ms })

// --- Encoding ----------------------------------------------------------------

const DEFAULT_COLOR = 0x01000000 // the terminal's own color
const UPPER_HALF = 0x2580 // ▀
const LOWER_HALF = 0x2584 // ▄
const SPACE = 0x20

/** Encoded sprites, per palette (the same sprite looks different in another). */
const cellCache = new Map<Palette, Map<Sprite, string>>()

/** A sprite as RasterProps `cells`: base64 of [codePoint, fg, bg] u32 LE triplets. */
export function rasterCells(sprite: Sprite, palette: Palette): string {
  let cache = cellCache.get(palette)
  if (cache === undefined) cellCache.set(palette, (cache = new Map()))
  const cached = cache.get(sprite)
  if (cached !== undefined) return cached

  const view = new DataView(new ArrayBuffer(COLUMNS * ROWS * 12))
  let offset = 0
  for (const [code, fg, bg] of cellTriplets(sprite, palette)) {
    view.setUint32(offset, code, true)
    view.setUint32(offset + 4, fg, true)
    view.setUint32(offset + 8, bg, true)
    offset += 12
  }
  const encoded = base64(new Uint8Array(view.buffer))
  cache.set(sprite, encoded)
  return encoded
}

/** Each cell of a sprite, row-major, as [codePoint, foreground, background]. */
export function cellTriplets(sprite: Sprite, palette: Palette): [number, number, number][] {
  const cells: [number, number, number][] = []
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      const top = palette[sprite[row * 2]![col]!]
      const bottom = palette[sprite[row * 2 + 1]![col]!]
      if (top === undefined && bottom === undefined) cells.push([SPACE, DEFAULT_COLOR, DEFAULT_COLOR])
      else if (top === undefined) cells.push([LOWER_HALF, bottom!, DEFAULT_COLOR])
      else cells.push([UPPER_HALF, top, bottom ?? DEFAULT_COLOR])
    }
  }
  return cells
}

/** A sprite as an SVG document, one rect per pixel. */
export function svgSource(sprite: Sprite, palette: Palette): string {
  const rects: string[] = []
  sprite.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      const color = palette[line[x]!]
      if (color === undefined) continue
      const hex = color.toString(16).padStart(6, '0')
      rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="#${hex}"/>`)
    }
  })
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" ` +
    `shape-rendering="crispEdges">${rects.join('')}</svg>`
  )
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += ALPHABET[a >> 2]
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]
    out += b === undefined ? '=' : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]
    out += c === undefined ? '=' : ALPHABET[c & 63]
  }
  return out
}
