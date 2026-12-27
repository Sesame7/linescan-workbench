import test from 'node:test'
import assert from 'node:assert/strict'

test(
  'canceling a long queue and a prepared selection leaves only accepted data readable',
  { timeout: 15000 },
  async t => {
    // Replay the real worker protocol synchronously to make the cancellation
    // race deterministic. Node runs this test file in an isolated process.
    globalThis.__LR_SIGNATURES__ = {}
    globalThis.__ALIGNMENT__ = undefined
    globalThis.__LR_RANGES__ = {}
    const results = [],
      waiting = new Map()
    globalThis.self = {
      postMessage: answer => {
        results.push(answer.id)
        const done = waiting.get(answer.id)
        if (!done) return
        if (answer.error) done.reject(new Error(answer.error))
        else done.resolve(answer.value)
        waiting.delete(answer.id)
      },
    }
    t.after(() => {
      for (const key of ['__LR_SIGNATURES__', '__ALIGNMENT__', '__LR_RANGES__', 'self'])
        delete globalThis[key]
    })
    await import('../app/worker.ts')
    const send = data => self.onmessage({ data })
    const call = (id, kind, args) => {
      const pending = Promise.withResolvers()
      waiting.set(id, pending)
      send({ id, kind, args })
      return pending.promise
    }
    const index = call(1, 'index', { items: [], strip: true })
    for (let id = 2; id <= 225; id++) {
      send({ kind: 'open', id, args: { id: 0 } })
      send({ cancel: id })
    }
    const current = await call(226, 'open', { id: 1 })
    assert.equal((await index).groups.length, 4)
    assert.equal(current.id, 1)
    assert.deepEqual(results, [1, 226])
    send({ accept: 226 })
    const read = id => call(id, 'section', { line: 500, settings: current.defaults, channel: 'height' })
    const before = await read(227)
    assert.equal((await call(228, 'open', { id: 2 })).id, 2)
    send({ cancel: 228 })
    send({ accept: 228 })
    for (let i = 1; i < 228; i++) send({ cancel: i })
    assert.deepEqual(await read(229), before)
    await call(230, 'open', { id: 2 })
    send({ accept: 230 })
    assert.notDeepEqual(await read(231), before)
  },
)
