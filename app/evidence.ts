import { check, sourceAt, rowsForFrame, type Points, type Raster, type Samples } from './model.ts'
import { checkedContext, type Context, type Evidence, type Note } from './notes.ts'
import { pace, type Progress } from './window.ts'
import type { Channel } from './catalog.ts'
import { leaf, readPoint } from './model.ts'
import type { Engine } from './data.ts'
import { sha256 as hash } from './digest.ts'

const json = (data: unknown) => hash(new TextEncoder().encode(JSON.stringify(data)))
const cache = new WeakMap<Raster | Points, Promise<string>>()
async function signature(source: Raster | Points) {
  const values: (Samples | undefined)[] =
    source.kind === 'points'
      ? [source.xyz, source.rgb, source.mesh?.faces, source.mesh?.edits?.codes, source.mesh?.edits?.raw]
      : [source.data, source.axis, source.mask, source.absent, ...(source.worldY ? [source.worldY] : [])]
  const chunks: unknown[] = [source.kind, source.format]
  if (source.kind === 'points' && source.intensity) values.push(source.intensity)
  if (source.kind === 'points' && source.sourceIds) {
    chunks.push(source.total)
    values.push(source.sourceIds)
  }
  if (source.kind === 'points' && source.trace) {
    chunks.push(source.trace.basis)
    values.push(source.trace.pixels, source.trace.pulses)
  }
  if (source.kind === 'raster') chunks.push(source.width, source.height, source.channels, source.invalid)
  return digestValues(chunks, values)
}
async function digestValues(chunks: unknown[], values: (Samples | undefined)[]) {
  for (const array of values) {
    if (!array) {
      chunks.push(null)
      continue
    }
    // Keep the temporary Web Crypto buffer bounded, including for large XYZ pages.
    const piece = 4194304
    chunks.push(array.constructor.name, array.byteLength)
    for (let i = 0; i < array.byteLength; i += piece)
      chunks.push(
        await hash(
          new Uint8Array(array.buffer, array.byteOffset + i, Math.min(piece, array.byteLength - i)),
        ),
      )
  }
  return json(chunks)
}
// The order is part of the saved project and annotation identity.
function layoutFields(ds: Engine['active']) {
  return [
    ds.kind,
    ds.first,
    ds.last,
    ds.cols,
    ds.rows,
    ds.streamLines,
    ds.pointOffset,
    ds.paired,
    ds.axis,
    ...(ds.coordinates ? [ds.coordinates] : []),
    ds.presets,
  ]
}
// Notes hash their region's source frames. A project also checks every
// channel in the selected scan, including missing slots and auxiliary data.
const projects = new WeakMap<Engine, { source: Engine['active']; digest: string }>()
export async function projectIdentity(engine: Engine, progress?: Progress) {
  const ds = engine.active
  const cached = projects.get(engine)
  if (cached?.source === ds) return cached.digest
  const tick = pace(progress)
  await tick(0, true)
  const m = ds.cut?.motion
  const cut = m
    ? {
        ...ds.cut,
        motion: {
          ...m,
          line: undefined,
          pulse: undefined,
          source: await digestValues([], [m.line, m.pulse]),
        },
      }
    : ds.cut
  const parts: unknown[] = ['scan-1', ...layoutFields(ds), ds.ordinate, cut, ds.recording]
  if (engine.points) parts.push(await stamp(engine.points))
  else {
    const channels: Channel[] = ['image', 'height', 'x']
    for (const [i, item] of ds.listed.entries()) {
      const frame: unknown[] = [item.number]
      for (const channel of channels) {
        const a = await engine.layer(item.number, channel)
        if (!a) {
          frame.push(null)
          continue
        }
        const acq = a.acquisition,
          flat = a.flat
        const auxiliary =
          acq || flat
            ? await digestValues(
                [],
                [
                  acq?.clock,
                  acq?.counter,
                  acq?.encoder,
                  flat?.raw,
                  flat?.rawFlags,
                  flat?.bias,
                  flat?.gain,
                ],
              )
            : null
        frame.push([await stamp(a), a.inverted, a.alphaMax, a.white, a.clockUs, a.record, auxiliary])
      }
      parts.push(frame)
      await tick(((i + 1) / ds.listed.length) * 0.97)
    }
  }
  for (const file of [engine.timing, engine.annotation])
    parts.push(file ? await hash(await file.read()) : null)
  const digest = await json(parts)
  await tick(1, true)
  if (engine.active === ds) projects.set(engine, { source: ds, digest })
  return digest
}
function stamp(data: Raster | Points) {
  let task = cache.get(data)
  if (!task) {
    task = signature(data)
    cache.set(data, task)
    task.catch(() => cache.delete(data))
  }
  return task
}

/** Fingerprint the actual decoded frames touched by a mark, including the
 * paired channel at its own offset. A missing frame is part of the layout. */
export async function evidence(
  engine: Engine,
  context: Context,
  progress?: Progress,
): Promise<Evidence> {
  const ds = engine.active
  const c = checkedContext(context, ds)
  const { focus: f } = c
  const images: Evidence['images'] = [],
    coordinates: number[] = []
  const signatures: unknown[] = [...layoutFields(ds), c]
  const m = ds.cut?.motion
  if (m && f.kind !== 'cloud') {
    const { top, bottom } = f.box
    const { line, pulse, maxError, repeated, missed, ...params } = m
    signatures.push(
      await digestValues(
        [params, ds.cut?.box, ds.cut?.lag],
        [line.subarray(top, bottom), pulse.subarray(top, bottom)],
      ),
    )
  }
  const tick = pace(progress)
  if (f.kind === 'cloud') {
    const p = engine.points!
    signatures.push(await stamp(p))
    for (const id of f.ids) coordinates.push(...readPoint(p, id).xyz)
  } else {
    const lookup = new Map(ds.listed.map(s => [s.number, s]))
    const channels: Channel[] = []
    if (ds.defaults.image) channels.push('image')
    if (ds.defaults.height) channels.push('height')
    if (ds.paired) channels.push('x')
    const { top, bottom, left, right } = f.box
    let found = false
    for (const [k, channel] of channels.entries()) {
      const offset = channel === 'image' ? 0 : c.settings.offset
      for (let line = top; line < bottom; ) {
        const { frame, row } = sourceAt(ds, line, offset)
        const stop = Math.min(bottom, line + rowsForFrame(ds, frame) - row)
        const r = await engine.layer(frame, channel)
        const file = leaf(lookup.get(frame)?.[channel] ?? '')
        signatures.push([channel, frame, file, r ? await stamp(r) : null])
        if (r && f.channel === channel) {
          found = true
          if (
            channel === 'image' &&
            !ds.cut &&
            !ds.streamLines &&
            /\.(?:bmp|png|jpe?g|webp|tiff?|pgm)$/i.test(file)
          )
            images.push({
              file,
              hash: await stamp(r),
              frame,
              cols: ds.cols,
              rows: ds.rows,
              box: { left, top: row, right, bottom: row + stop - line },
            })
        }
        line = stop
        await tick((k + (line - top) / (bottom - top)) / channels.length)
      }
    }
    check(found, '标注范围内缺少此通道的数据')
  }
  await tick(1, true)
  return { digest: await json(signatures), images, coordinates }
}

export async function verifyNote(engine: Engine, n: Note, progress?: Progress) {
  const got = await evidence(engine, n, progress)
  check(
    got.digest === n.digest &&
      JSON.stringify(got.images) === JSON.stringify(n.images) &&
      JSON.stringify(got.coordinates) === JSON.stringify(n.coordinates),
    '原始内容或标注位置不匹配，已保留当前视图',
  )
}
