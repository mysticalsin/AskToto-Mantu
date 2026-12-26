/**
 * Full-frame samples for the speed gate.
 * An 80 px band on a 1440p frame changes one tile row, so the planner keeps it as a crop.
 * A full read has to change every tile the hasher samples.
 */

const GRID = 8
const SAMPLES = 16

export function paintFullFrameSample(frame: Buffer, width: number, height: number, salt: number): void {
  const need = width * height * 4
  if (width < GRID || height < GRID || frame.length < need) return
  const tileW = Math.floor(width / GRID)
  const tileH = Math.floor(height / GRID)
  const bump = salt & 0xff
  for (let index = 0; index < GRID * GRID; index++) {
    const col = index % GRID
    const row = Math.floor(index / GRID)
    const originX = col * tileW
    const originY = row * tileH
    const spanW = col + 1 === GRID ? width - originX : tileW
    const spanH = row + 1 === GRID ? height - originY : tileH
    for (let sy = 0; sy < SAMPLES; sy++) {
      for (let sx = 0; sx < SAMPLES; sx++) {
        const x = originX + Math.floor((sx * spanW) / SAMPLES)
        const y = originY + Math.floor((sy * spanH) / SAMPLES)
        const at = (y * width + x) * 4
        frame[at] = (frame[at] + 90 + bump) & 0xff
        frame[at + 1] = (frame[at + 1] + 40 + bump) & 0xff
        frame[at + 2] = (frame[at + 2] + 15 + bump * 3) & 0xff
      }
    }
  }
}
