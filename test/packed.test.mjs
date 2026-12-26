import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { lineCount } from '../app/model.ts'
import { checkedLayout, dimensions, rawRaster, previewRaw } from '../app/raw.ts'
import { packed } from '../app/packing.ts'
import { makePlan, readPlan, rawLayout } from '../app/plan.ts'
import { input } from './helpers.mjs'

const layout = (format, cols, extra = {}) => ({
  format,
  cols,
  little: true,
  skip: 0,
  stride: 0,
  mode: 'height',
  ...extra,
})
const decode = (format, cols, ...bytes) =>
  Array.from(rawRaster(Uint8Array.from(bytes).buffer, layout(format, cols)).data)
test('a common pair 0xABC and 0x123 has distinct 12-bit byte layouts', () => {
  const expected = [0xabc, 0x123]
  assert.deepEqual(decode('p12', 2, 0xbc, 0x3a, 0x12), expected)
  assert.deepEqual(decode('b12', 2, 0xab, 0xc1, 0x23), expected)
  assert.deepEqual(decode('g12', 2, 0xab, 0x3c, 0x12), expected)
  assert.deepEqual(decode('y12', 2, 0xab, 0x12, 0x3c), expected)
  assert.deepEqual(decode('g10', 2, 0xff, 0xde, 0x01), [1022, 5])
  assert.deepEqual(decode('y10', 4, 0xff, 0, 1, 2, 0x1b), [1023, 2, 5, 8])
  assert.deepEqual(decode('y14', 4, 0, 1, 2, 255, 0x3f, 0x21, 0xff), [63, 68, 178, 16383])
})

function bitstream(v, n, lsb) {
  // Independent string oracle including non-zero pad bits in the final byte.
  const orient = s => (lsb ? [...s].reverse().join('') : s)
  let bits = v.map(p => orient(p.toString(2).padStart(n, '0'))).join('')
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
  return bits.match(/.{8}/g).map(t => parseInt(orient(t), 2))
}
function fixture(format, v) {
  const bits = Number(format.slice(1))
  if (/^[pb]/.test(format)) return bitstream(v, bits, format.startsWith('p'))
  const w = bits - 8,
    mask = 2 ** w - 1
  const data = []
  const count = format.startsWith('g') || bits === 12 ? 2 : 4
  for (let x = 0; x < v.length; x += count) {
    const block = v.slice(x, x + count)
    const high = block.map(z => z >> w)
    const rem = block.map(z => z & mask)
    if (format.startsWith('g')) data.push(high[0], rem[0] + 16 * rem[1], high[1])
    else data.push(...high, ...bitstream(rem, w, true))
  }
  return data
}

test('all packed formats reset at each line, ignoring optional header, stride and pad bits', () => {
  for (const [key, name] of Object.entries(packed)) {
    const cols = /^[pb]/.test(key) ? 101 : 100,
      bits = Number(key.slice(1))
    const lines = Array.from({ length: 31 }, (_, y) =>
      Array.from({ length: cols }, (_, x) => (y * 5257 + x * 29 + y * x * 71) % 2 ** bits),
    )
    const stride = fixture(key, lines[0]).length + 3
    const bytes = Uint8Array.from([17, ...lines.flatMap(row => [...fixture(key, row), 7, 7, 7])])
    const q = layout(key, cols, { skip: 1, stride })
    assert.deepEqual(checkedLayout(bytes.length, q), q)
    const r = rawRaster(bytes.buffer, q)
    assert.equal(r.format, 'RAW · ' + name)
    assert.deepEqual([...r.data], lines.flat(), key)
  }
})

test('incomplete groups, word swaps and padded row truncation are rejected', () => {
  for (const fmt of ['g10', 'g12', 'y10', 'y12', 'y14'])
    assert.throws(() => dimensions(300, layout(fmt, 3)), /倍数/)
  assert.throws(() => dimensions(10, layout('p10', 4, { little: false })), /交换/)
  assert.throws(() => dimensions(6, layout('p12', 2, { stride: 2 })), /行字节/)
  assert.throws(() => dimensions(5, layout('p12', 2)), /余 2/)
  assert.throws(() => dimensions(5, layout('__proto__', 2)), /数值类型/)
  assert.deepEqual(decode('i1', 2, 0x7f, 0x81), [127, -127])
  assert.deepEqual(decode('i4', 2, 255, 255, 255, 255, 1, 0, 0, 0), [-1, 1])
})

test('streamed packed scans share a bounded central preview, native lines and portable layout', async () => {
  const cols = 4096,
    rows = 1025,
    layout0 = layout('p12', cols, { skip: 1, stride: (cols * 3) / 2 + 1 })
  const bytes = new Uint8Array(1 + rows * layout0.stride)
  for (let y = 0; y < rows; y++) {
    const row = 1 + y * layout0.stride
    bytes[row] = y & 255
    bytes[row + 1] = y >> 8
    bytes[row + layout0.stride - 2] = 255
  }
  const sampled = await previewRaw(
    {
      size: bytes.length,
      read() {
        throw Error('read whole')
      },
      async slice(start, end) {
        assert.equal(start, 1 + 464 * layout0.stride)
        assert.equal(end - start, 96 * layout0.stride)
        return bytes.buffer.slice(start, end)
      },
    },
    layout0,
  )
  assert.deepEqual([sampled.width, sampled.height, sampled.start], [512, 96, 464])
  const e = new Engine()
  await e.index([input('test.raw', bytes)])
  const ds = await e.open({ id: 0, raw: layout0 })
  assert.equal(lineCount(ds), 1025)
  for (const line of [0, 256, 1023, 1024]) {
    const p = await e.probe({ col: 0, line }, ds.defaults)
    assert.equal(p.value, line)
  }
  const spec = {
    channel: 'height',
    box: { left: 0, right: 2, top: 0, bottom: rows },
    baseline: 'fixed',
    level: 0,
    minimum: 1,
    sign: 'both',
    tolerance: null,
    minValid: 95,
  }
  const plan = makePlan(ds, ds.defaults, {}, { kind: 'surface', spec })
  const text = JSON.stringify(plan)
  assert.deepEqual(rawLayout(text, bytes.length), layout0)
  assert.deepEqual(readPlan(text, ds), plan)
  assert.throws(() => readPlan(text, { ...ds, raw: { ...layout0, format: 'g12' } }), /布局/)
})
