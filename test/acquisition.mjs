// Optional check after building the standalone full-pass index. No downloads.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const directory = resolve(process.argv[2] || 'dist/20240301')
const csv = async path =>
  (await readFile(path, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map(row => row.split(','))
const links = new Map()
for (const [prefix, tag] of [
  ['', 'v1'],
  ['supplement/', 'supplement-v1'],
]) {
  for (const [name] of await csv(`datasets/20240301/${prefix}archives.csv`)) {
    links.set(
      name,
      `https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-${tag}/${name}`,
    )
  }
}
const rows = await csv(resolve(directory, 'frames.csv'))
assert.equal(rows.length, 494)
assert.equal(links.size, 42)
const browser = await chromium.launch({ executablePath: process.env.LINESCAN_BROWSER })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(/^https?:/, route => {
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(pathToFileURL(resolve(directory, 'LineScan-20240301-Index.html')).href)
  await page.waitForSelector('#explore:visible')
  const hrefs = await page.locator('#archives a').evaluateAll(nodes => nodes.map(a => a.href))
  assert.deepEqual(hrefs.sort(), [...links.values()].sort())
  assert.equal(await page.getAttribute('#radarLink', 'href'), links.get('lr-radar.zip'))
  for (const pass of ['out', 'in']) {
    await page.click('#' + pass)
    const selected = rows.filter(r => r[0] === pass)
    const actual = await page.evaluate(() => {
      const frame = document.querySelector('#frame')
      return Array.from({ length: +frame.max }, (_, i) => {
        frame.value = String(i + 1)
        frame.dispatchEvent(new Event('change'))
        return Array.from(document.querySelectorAll('#download a'), a => a.href)
      })
    })
    assert.equal(actual.length, selected.length)
    selected.forEach(([, n, , , gray, depth], i) => {
      assert.equal(+n, i + 1)
      assert.deepEqual(
        actual[i],
        [...new Set([gray, depth].filter(Boolean))].map(name => links.get(name)),
      )
    })
    assert.equal(actual.filter(list => list.length === 2).length, pass === 'out' ? 1 : 0)
    const logCount = (await page.locator('#radarTitle').innerText()).match(/\d+/)[0]
    assert.equal(+logCount, pass === 'out' ? 833 : 795)
  }
  await page.click('#language')
  assert.match(await page.innerText('#note'), /No R\/X/)
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.inputValue('#frame'), '250')
  assert.equal(await page.innerText('#note'), '')
  await page.click('#out')
  await page.click('#jumps button:nth-child(3)')
  assert.equal(await page.inputValue('#frame'), '133')
  assert.equal(await page.locator('#download a').count(), 2)
  await page.setViewportSize({ width: 360, height: 800 })
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth))
  assert.deepEqual(errors, [])
  console.log('Offline index OK · 494 frames · 42 archives · 4 radar logs')
} finally {
  await browser.close()
}
