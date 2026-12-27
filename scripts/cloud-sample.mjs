import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { plyBlob } from '../app/ply-output.ts'

/** Top side of an asymmetric milled fixture. Nominal units are millimetres.
 * A has a missing boss and an added raised patch, B is the original reference,
 * C is an unchanged repeat. A and C have a common rotation and translation. */
export function fixturePoints() {
  const source = [],
    master = [],
    repeat = []
  const yaw = 0.67,
    pitch = 0.42
  function rotated(x, y, z) {
    const u = x * Math.cos(yaw) - y * Math.sin(yaw)
    const v = y * Math.cos(yaw) + x * Math.sin(yaw)
    return [
      u + 4200,
      v * Math.cos(pitch) - z * Math.sin(pitch) - 320,
      v * Math.sin(pitch) + z * Math.cos(pitch) + 130,
    ]
  }
  const missing = [],
    added = [],
    controls = []
  const pairs = [
    [8, 7],
    [125, 6],
    [65, 69],
    [19, 51],
  ]
  for (let j = 0; j < 160; j++)
    for (let i = 0; i < 280; i++) {
      const x = 0.5 * i,
        y = 0.5 * j
      if (x >= 110 && y >= 61) continue
      const r = Math.hypot(x - 39, y - 39)
      if (r < 16 || (x > 88 && x < 118 && y > 28 && y < 34)) continue
      const bosses = [
        [13, 15],
        [66, 62],
        [122, 15],
      ]
      const boss = bosses.findIndex(([u, v]) => Math.hypot(x - u, y - v) <= 5.2)
      const base = x < 6 || y < 5 ? 4 : r < 22 ? 3 : 1
      const z = boss >= 0 ? 8 : base
      const raised = x >= 83 && x < 91 && y >= 42 && y < 48
      if (boss === 2) missing.push(master.length / 3)
      if (raised) added.push(master.length / 3)
      if (pairs.some(([a, b]) => x === a && y === b)) controls.push(master.length / 3)
      master.push(x, y, z)
      repeat.push(...rotated(x, y, z))
      source.push(...rotated(x, y, boss === 2 ? base : raised ? z + 3 : z))
    }
  return {
    source: Float64Array.from(source),
    master: Float64Array.from(master),
    repeat: Float64Array.from(repeat),
    missing,
    added,
    controls,
  }
}
export async function cloudSample() {
  const { source, master, repeat } = fixturePoints()
  const files = {}
  for (const [name, xyz] of Object.entries({
    'A-scan': source,
    'B-master': master,
    'C-repeat': repeat,
  })) {
    const blob = plyBlob({ xyz, step: 1 })
    files[name + '.ply'] = new Uint8Array(await blob.arrayBuffer())
  }
  return files
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await mkdir('work', { recursive: true })
  await writeFile('work/cloud-scenes.zip', zipSync(await cloudSample(), { mtime: new Date(2024, 0, 1) }))
}
