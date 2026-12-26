import test from 'node:test'
import assert from 'node:assert/strict'
import { open, input, pgm } from './helpers.mjs'

const pair = (luma = 8) => [
  input('scan_1.pgm', pgm(12, 20)),
  input(
    'scan_2.pgm',
    pgm(12, 20, () => luma),
  ),
]

test('display, checks and probes share a pending frame read, then retry a failed one', async () => {
  const items = pair()
  const f = items[1].file
  const load = f.arrayBuffer.bind(f)
  let attempts = 0
  f.arrayBuffer = async () => {
    if (++attempts === 1) throw Error('busy')
    return load()
  }
  const { engine: e, settings } = await open(items)
  const read = () => e.layer(2, 'image')
  const results = await Promise.allSettled([
    read(),
    e.probe({ line: 31, col: 2 }, settings),
    read(),
    read(),
  ])
  assert.equal(attempts, 1)
  assert.ok(results.every(r => r.status === 'rejected' && r.reason.message === 'busy'))
  const [a, b, c] = await Promise.all([read(), read(), e.probe({ line: 31, col: 2 }, settings)])
  assert.equal(a, b)
  assert.equal(c.image[0], 8)
  assert.equal(attempts, 2)
  assert.equal(await read(), a)
})

test('late decodes cannot replace data in a new selection with a reused file key', async () => {
  const first = pair()
  const stalled = Promise.withResolvers()
  const f = first[1].file
  const read = f.arrayBuffer.bind(f)
  f.arrayBuffer = async () => {
    await stalled.promise
    return read()
  }
  const { engine: e } = await open(first)
  const pending = e.layer(2, 'image')
  await e.index(pair(94))
  await e.open({ id: 0 })
  const other = await e.layer(2, 'image')
  assert.equal(other.data[0], 94)
  stalled.resolve()
  assert.equal((await pending).data[0], 8)
  assert.equal(await e.layer(2, 'image'), other)
})
