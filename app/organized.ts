import type { RecordFile, Slot } from './catalog.ts'

type Role = 'xyz' | 'rgb' | 'gt'
interface Group {
  label: string
  path: string
  xyz: RecordFile[]
  rgb: RecordFile[]
  gt: RecordFile[]
}
interface Match {
  label: string
  path: string
  slot: Slot
  truth?: RecordFile
}

/** Sibling folders describe separate specimens, not a time sequence.
 * Keep naming schemes distinct, and never choose between duplicate files. */
export function organizedPairs(files: RecordFile[]) {
  const groups = new Map<string, Group>()
  for (const f of files) {
    const match = /^(?:(.*)\/)?([^/]+)\.([a-z0-9]+)$/i.exec(f.path)
    if (!match) continue
    const [, dir = '', stem, ext] = match
    const folder = /^(?:(.*)\/)?(xyz|rgb|gt)$/i.exec(dir)
    const part = folder ?? /^(.+)[_.-](xyz|rgb|mask|gt)$/i.exec(stem)
    if (!part) continue
    const path = folder ? (part[1] ?? '') : dir
    const label = folder ? stem : part[1]
    if (!label) continue
    const tag = part[2].toLowerCase()
    const role = tag === 'mask' ? 'gt' : (tag as Role)
    if (
      role === 'xyz'
        ? !/^(?:tiff?|npy)$/i.test(ext)
        : role === 'gt'
          ? !/^(?:tiff?|png|pgm|bmp)$/i.test(ext)
          : !/^(?:tiff?|npy|png|bmp|jpe?g|webp|pgm)$/i.test(ext)
    )
      continue
    const key = JSON.stringify([!!folder, path, label.toLowerCase()])
    let group = groups.get(key)
    if (!group) groups.set(key, (group = { label, path, xyz: [], rgb: [], gt: [] }))
    group[role].push(f)
  }
  const pairs: Match[] = [],
    used = new Set<RecordFile>()
  for (const { label, path, xyz, rgb, gt } of groups.values()) {
    if (xyz.length !== 1 || rgb.length > 1 || (!rgb.length && gt.length !== 1)) continue
    const [height] = xyz,
      [image] = rgb
    const truth = gt.length === 1 ? gt[0] : undefined
    used.add(height)
    if (image) used.add(image)
    if (truth) used.add(truth)
    pairs.push({
      label,
      path,
      truth,
      slot: {
        number: 1,
        height: { ...height, mapRole: 'xyz' },
        ...(image && { image: { ...image, mapRole: 'rgb' } }),
      },
    })
  }
  return { pairs, rest: files.filter(f => !used.has(f)) }
}
