import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pgm } from './helpers.mjs'

export async function exercisePins(
  page,
  { builtIn, click, waitText, loaded, settle, save, open, size },
) {
  await size(1440, 900)
  const chart = page.locator('#chart')
  let box
  async function measure(tool) {
    await click('#togglePlot')
    await waitText('#plotStats', '/ 416')
    await click('#ruler')
    await page.selectOption('#rulerTool', tool)
    await settle()
    box = await chart.boundingBox()
  }
  const screen = col => [box.x + 47 + ((box.width - 74) * col) / 415, box.y + box.height / 2]
  const drag = async (a, b, cancel = false) => {
    await page.mouse.move(...screen(a))
    assert.equal(await chart.evaluate(el => getComputedStyle(el).cursor), 'ew-resize')
    await page.mouse.down()
    await page.mouse.move(...screen(b), { steps: 6 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await settle()
  }
  const pins = () =>
    page.evaluate(() => [0, 1, 2, 3].map(k => Number(document.getElementById('sp' + k).value)))
  await builtIn('reference')
  await loaded()
  await measure('step')
  for (const col of [55, 74, 130, 148]) await page.mouse.click(...screen(col))
  await waitText('#rulerValue', '4 mm')
  await drag(148, 154)
  await click('#seriesOpen')
  await settle()
  box = await chart.boundingBox()
  assert.deepEqual(await pins(), [55, 74, 130, 154])
  await drag(74, 85, true)
  assert.deepEqual(await pins(), [55, 74, 130, 154])
  await drag(74, 81)
  assert.deepEqual(await pins(), [55, 81, 130, 154])
  const session = await page.context().newCDPSession(page)
  const touch = (type, ...cols) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: cols.map((c, id) => {
        const [x, y] = screen(c)
        return { x, y, id }
      }),
    })
  try {
    await touch('touchStart', 130)
    await touch('touchMove', 135)
    await touch('touchStart', 135, 200)
    await touch('touchMove', 140, 190)
    await touch('touchEnd')
  } finally {
    await session.detach()
  }
  assert.deepEqual(await pins(), [55, 81, 130, 154])
  const plan = JSON.parse(await readFile(await save('#sSave', 'edited-step.lsw.json'), 'utf8'))
  assert.deepEqual(plan.action.spec.pins, [55, 81, 130, 154])
  await click('#seriesClose')

  const values = Float32Array.from({ length: 416 * 4 }, (_, k) => {
    const x = k % 416
    return x > 230 && x < 260 ? NaN : x < 120 ? 8 : 12
  })
  await open(
    {
      name: 'holes.pfm',
      mimeType: 'application/octet-stream',
      buffer: Buffer.concat([Buffer.from('Pf\n416 4\n-1.0\n'), Buffer.from(values.buffer)]),
    },
    'holes.pfm',
  )
  await measure('difference')
  for (const col of [80, 164]) await page.mouse.click(...screen(col))
  await waitText('#rulerValue', 'ΔZ')
  const text = () => page.locator('#rulerValue').innerText()
  const before = await text()
  await drag(164, 245)
  await waitText('#toast', '没有有效值')
  assert.equal(await text(), before)
  await drag(164, 181)
  assert.notEqual(await text(), before)
  await open(
    {
      name: 'region.pgm',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(pgm(400, 200, (_, y) => y)),
    },
    'region.pgm',
  )
  await click('#analyze')
  await settle()
  await click('#fit')
  await settle()
  const image = await page.locator('#canvasA').boundingBox()
  const scale = Math.min(image.width / 400, image.height / 200)
  const pt = (x, y) => [
    image.x + image.width / 2 + (x - 200) * scale,
    image.y + image.height / 2 + (y - 100) * scale,
  ]
  const region = async (a, b, cancel = false) => {
    await page.mouse.move(...pt(...a))
    await page.mouse.down()
    await page.mouse.move(...pt(...b), { steps: 6 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await settle()
  }
  await region([90.5, 30.5], [199.5, 79.5])
  await waitText('#plotStats', '均值 54.5')
  await region([200, 80], [212, 100], true)
  await waitText('#plotStats', '均值 54.5')
  await region([200, 80], [212, 100])
  await waitText('#plotStats', '均值 64.5')
  await region([112, 30], [130, 40])
  await waitText('#plotStats', '均值 74.5')
  await page.keyboard.press('b')
  await page.waitForSelector('#sp0')
  assert.deepEqual(
    await page.evaluate(() =>
      ['sp0', 'sp1', 'sFirst', 'sLast'].map(k => Number(document.getElementById(k).value)),
    ),
    [108, 229, 40, 109],
  )
  await click('#seriesClose')
  console.log('Region resize, move, rollback, source statistics and sweep handoff OK')
  console.log(
    'Editable profile and sweep pins, cancellation, pinch, plan persistence and invalid samples OK',
  )
}
