// Generate the standalone recording index from the verified, original-layout dataset.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { decodeImage } from '../app/images.ts'

const source = process.argv[2] || 'data/complete/20240301'
const output = process.argv[3] || 'dist/20240301'
const width = 4096,
  height = 950,
  step = 19
const across = Math.ceil(width / step),
  along = height / step
const folders = { out: '10_50_24_238-out', in: '10_53_46_222-in' }
const bundles = [],
  frames = [],
  radar = []
const input = new Map()
const blocks = []
const table = ['direction,frame,role,gray_file,gray_archive,rx_archive,rx_points,body_window_points']

// Each manifest has its own ZIP ranges. Frame OUT 133 uses two releases.
for (const prefix of ['', 'supplement/']) {
  const csv = async file => {
    const path = new URL(`../datasets/20240301/${prefix}${file}.csv`, import.meta.url)
    return (await readFile(path, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map(s => s.split(','))
  }
  const release = 'data-20240301-' + (prefix ? 'supplement-' : '') + 'v1'
  const files = await csv('files')
  const used = new Set()
  for (const [name, bytes, , count] of await csv('archives')) {
    const span = /^lr-(in|out)-(\d{3})-(\d{3})\.zip$/.exec(name)
    assert(span || name === 'lr-radar.zip')
    const bundle = bundles.push({ name, bytes: +bytes, release }) - 1
    const entries = files.filter(([d, n, , role]) =>
      span ? d === span[1] && +n >= +span[2] && +n <= +span[3] : role === 'radar',
    )
    assert.equal(entries.length, +count)
    for (const [dir, n, channel, role, size, hash, path] of entries) {
      const key = [dir, n, channel].join('/')
      assert(!input.has(key) && path.startsWith(`20240301/${dir}/`))
      const relative = path.split('/').slice(2).join('/')
      assert(/^(LR-2D\/[\d~_-]+\.bmp|LR-3D\/\d+_[RX]\.tiff|radar-(in|out)\.txt)$/.test(relative))
      used.add(path)
      input.set(key, { relative, bundle, role, size: +size, hash })
    }
  }
  assert.equal(used.size, files.length)
}

async function file(dir, frame, channel) {
  const entry = input.get([dir, frame, channel].join('/'))
  assert(entry)
  const raw = await readFile(join(source, folders[dir], entry.relative))
  assert.equal(raw.length, entry.size)
  assert.equal(createHash('sha256').update(raw).digest('hex'), entry.hash, entry.relative)
  if (frame === '') return raw.toString('ascii').trim().split(/\r?\n/)
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  const image = await decodeImage(buf, channel === 'gray' ? 'bmp' : 'tiff')
  assert.deepEqual([image.width, image.height, image.channels], [width, height, 1])
  return { ...entry, pixels: image.data }
}

// Each thumbnail pixel aggregates at most 19 x 19 native samples. Columns run top to bottom.
// Keep the diagnostic counts at full resolution, independent of the display quantization.
function sample(gray, r, x) {
  const size = across * along
  const result = Buffer.alloc(2 * size)
  let pairs = 0,
    body = 0
  for (let col = 0; col < width; col += step) {
    const end = Math.min(col + step, width)
    for (let row = 0; row < height; row += step) {
      let sum = 0,
        count = 0,
        range = 0
      for (let y = row; y < row + step; y++) {
        for (let p = width * y + col; p < width * y + end; p++) {
          sum += gray[p]
          if (!r) continue
          const v = r[p],
            u = x[p]
          if (!(v > 0) || !Number.isFinite(v) || !Number.isFinite(u) || u === -1 || u === -1e6) continue
          range += v
          count++
          if (v >= 950 && v < 1650 && u > 100 && u < 1350) body++
        }
      }
      const k = (col / step) * along + row / step
      result[k] = Math.round(sum / ((end - col) * step))
      if (count)
        result[size + k] = 1 + Math.round(254 * Math.max(0, Math.min(1, (range / count - 800) / 1600)))
      pairs += count
    }
  }
  blocks.push(result)
  return r ? [pairs, body] : [null, null]
}

for (const [dir, last] of [
  ['out', 243],
  ['in', 251],
]) {
  for (let n = 1; n <= last; n++) {
    const gray = await file(dir, n, 'gray')
    const paired = !(dir === 'in' && n === 251)
    const r = paired ? await file(dir, n, 'R') : null
    const x = paired ? await file(dir, n, 'X') : null
    assert.equal(r?.bundle, x?.bundle)
    const [pairs, body] = sample(gray.pixels, r?.pixels, x?.pixels)
    const name = gray.relative.slice(6)
    table.push(
      [dir, n, gray.role, name, bundles[gray.bundle].name, bundles[r?.bundle]?.name, pairs, body].join(
        ',',
      ),
    )
    frames.push({ dir, n, name, primary: gray.bundle, depth: r?.bundle, pairs, body })
  }
  for (const channel of ['radar-in', 'radar-out']) {
    const lines = await file(dir, '', channel)
    const values = lines.map(line => {
      const [ms, stamp, raw] = line.split('|')
      assert(/^\d{13}$/.test(ms) && /^\d{4}(_\d\d){5}_\d{3}$/.test(stamp) && Number.isFinite(+raw))
      return [+ms, +raw]
    })
    const time = line =>
      line
        .split('|')[1]
        .slice(11)
        .replace(/^(\d+)_(\d+)_(\d+)_/, '$1:$2:$3.')
    radar.push({ dir, channel, start: time(lines[0]), end: time(lines.at(-1)), values })
  }
  console.log(dir, last, 'frames verified')
}
assert.equal(input.size, 1484)
assert.equal(bundles.length, 42)
assert.equal(
  radar.reduce((n, log) => n + log.values.length, 0),
  1628,
)
const model = JSON.stringify({ across, along, frames, bundles, radar }).replaceAll('<', '\\u003c')
const data = deflateSync(Buffer.concat(blocks), { level: 9 }).toString('base64')
const template = await readFile(new URL('./acquisition.html', import.meta.url), 'utf8')
assert(template.includes('@@MODEL@@') && template.includes('@@SAMPLES@@'))
const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8')
const html = template
  .replace('@@MODEL@@', () => model)
  .replace('@@SAMPLES@@', () => data)
  .replace('@@LICENSE@@', () => license)
await mkdir(output, { recursive: true })
await writeFile(join(output, 'frames.csv'), table.join('\n') + '\n')
await writeFile(join(output, 'LineScan-20240301-Index.html'), html)
console.log(output, Buffer.byteLength(html), 'bytes')
