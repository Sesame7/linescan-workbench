import { strict as assert } from 'node:assert'

// Each workspace owns a client, which holds its worker even after it terminates.
// Observe those workers without adding development hooks to the offline viewer.
export async function exerciseLifetime(page, { builtIn, loaded, settle, click }) {
  await page.reload()
  await page.evaluate(() => {
    globalThis.refs = []
    globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        refs.push(new WeakRef(this))
      }
    }
  })
  for (const action of ['#switcher', '[data-menu=toolMenu]', '#frameButton']) {
    await builtIn('strip')
    await loaded()
    await click(action)
    await page.keyboard.press('Escape')
  }
  await click('[data-menu=openMenu]:visible')
  await click('#unload')
  await page.waitForSelector('#openFirst')
  assert.ok((await page.evaluate(() => refs.length)) >= 3)
  let held
  for (let i = 0; i < 12; i++) {
    await settle()
    await page.requestGC()
    held = await page.evaluate(() => refs.filter(r => r.deref()).length)
    if (!held) break
  }
  assert.equal(held, 0, 'A closed workspace is still holding its worker')
  await page.reload()
  console.log('Closed datasets released after opening groups, tools and source location OK')
}
