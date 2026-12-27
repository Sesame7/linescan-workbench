import {
  channels,
  footerOf,
  headerOf,
  lineLength,
  LineStream,
  linesOf,
  streamSizeLimit,
  type Column,
} from './line-stream.ts'
import { check, mono, type Raster } from './model.ts'
import type { Entry, Slot } from './catalog.ts'
import type { Source } from './zip.ts'

const missing = (n: number) => new Float64Array(n).fill(NaN)
// Do not keep decoded streams in the shared index. Each engine reads just
// the selected recording and releases it on group changes.
async function decodeRecording(file: Blob, path: string) {
  check(file.size <= streamSizeLimit, '采集记录超过 256 MiB，请分段记录')
  const header = headerOf((await file.slice(0, 4098).text()).trimStart().split('\n', 1)[0].trim())
  const end = footerOf((await file.slice(-4096).text()).trimEnd().split('\n').at(-1)!.trim())
  const height = lineLength(header, end)
  check(!header.simulated || height >= 2, '模拟标记无效')
  const { columns: width, first } = header
  const raster: Partial<Record<Column, Raster>> = {}
  const clock = header.timestamp_us ? missing(height) : undefined
  const encoder = header.encoder ? missing(height) : undefined
  const counter = missing(height)
  const slot: Slot = { number: 1 }
  const cols = channels(header)
  for (const [key, k] of cols.entries()) {
    const format = k === 'image' ? '灰度 ' + header.image : k === 'height' ? 'Z' : 'X'
    const r = (raster[k] = mono(
      missing(height * width),
      width,
      height,
      'LSW · ' + format,
      k === 'image' ? 'image' : 'height',
    ))
    if (k === 'image') r.white = header.image === 16 ? 65535 : 255
    if (k === (header.image ? 'image' : 'height')) {
      r.acquisition = { clock, encoder, counter }
      r.clockUs = true
    }
    slot[k] = {
      path: path + '/' + k,
      key,
      size: file.size,
      read: () => file.arrayBuffer(),
      unpack: async () => r,
    }
  }
  const stream = new LineStream()
  for await (const record of linesOf(file)) {
    const row = stream.accept(record)
    if (!row) continue
    const i = row.seq - first
    check(i >= 0 && i < height, '采集行超出声明的范围')
    counter[i] = row.seq
    if (clock) clock[i] = row.timestamp_us ?? NaN
    if (encoder) encoder[i] = row.encoder ?? NaN
    for (const k of cols) {
      const data = raster[k]!.data,
        values = row[k]
      if (values) for (let x = 0, d = i * width; x < width; x++, d++) data[d] = values[x] ?? NaN
    }
  }
  const summary = stream.finish()
  check(
    summary.end === end && JSON.stringify(summary.header) === JSON.stringify(header),
    '采集记录在读取期间发生变化',
  )
  if (summary.missing) {
    const absent = new Uint8Array(height * width)
    for (let i = 0; i < height; i++)
      if (!Number.isFinite(counter[i])) absent.fill(1, i * width, (i + 1) * width)
    for (const k of cols) raster[k]!.absent = absent
  }
  return {
    slot,
    first,
    end,
    missing: summary.missing,
    ...(header.simulated && { simulated: header.simulated }),
  }
}
export function recordingEntry(name: string, path: string, source: Source, file?: Blob): Entry {
  check(source.size <= streamSizeLimit, '采集记录超过 256 MiB，请分段记录')
  return {
    explicit: true,
    slots: [],
    info: {
      name,
      path,
      size: source.size,
      kind: 'sequence',
      files: 1,
      frames: 1,
      id: 0,
      text: false,
      issues: [],
    },
    recording: async () => decodeRecording(file ?? new Blob([await source.read()]), name),
  }
}
