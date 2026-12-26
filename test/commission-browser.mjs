import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { simulate } from '../scripts/simulate.mjs'
import { csvRows } from './process-browser.mjs'
export async function exerciseCommission(
  page,
  { click, open, waitText, content, visible, save, size, photograph, settle },
) {
  const samples = await simulate()
  await open(
    {
      name: 'acquisition.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(samples['acquisition.zip']),
    },
    '01-reference',
  )
  await page.keyboard.press('c')
  await waitText('#syncBody', '估计偏移')
  await page.selectOption('#syncMix', 'blend')
  await page.fill('#cTolerance', '2')
  await click('#cRun')
  await waitText('#cList', '+23')
  assert.equal(await page.locator('#cOffset').inputValue(), '0')
  await waitText('#syncBody', '超限')
  const plan = await save('#cSave', 'offset.lsw.json')
  const initial = JSON.parse(await readFile(plan, 'utf8'))
  assert.equal(initial.settings.offset, 0)
  await click('#cApply')
  assert.equal(await page.locator('#cOffset').inputValue(), '23')
  await waitText('#syncBody', '正常')
  const lags = csvRows(await readFile(await save('#syncExport', 'offset.csv'), 'utf8'))
  assert.equal(lags.length, 2)
  assert.ok(lags.every(v => v.offset_lines === '23' && v.target === '23' && v.status === '正常'))
  await page.selectOption('#syncMix', 'wipe')
  const rect = await page.locator('#panels').boundingBox()
  await page.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.37, rect.y + rect.height * 0.5, { steps: 5 })
  await page.mouse.up()
  assert.equal(await page.locator('#syncRatio').inputValue(), '37')
  await page.focus('#wipe')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('#syncRatio').inputValue(), '38')
  await click('[data-lag="1"]')
  await size(390, 844)
  await size(1440, 900)
  await photograph('channel-sync')
  await click('[data-menu=saveMenu]')
  await save('#saveImage', 'channel-sync.png')
  await click('#syncTime')
  await waitText('#tName', '01-reference.timing.csv')
  await page.fill('#tScale', '.02')
  await click('#tRun')
  await waitText('#tApply', '0.1')
  const trace = await save('#tSave', 'clock.lsw.json')
  const t = JSON.parse(await readFile(trace, 'utf8'))
  assert.equal(t.action.kind, 'timing')
  assert.equal(t.action.spec.require, 'both')
  assert.ok(!JSON.stringify(t).includes('reference.timing'))
  await click('#tApply')
  assert.ok(await page.locator('#tApply').isDisabled())
  await click('#syncClose')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '02-disrupted')
  await page.setInputFiles('#planFile', trace)
  await click('#planApply')
  await waitText('#tList', '脉冲反向')
  assert.equal(await visible('#tApply'), false)
  assert.equal(await page.locator('[data-stamp]').count(), 6)
  assert.match(await content('#tList'), /1950 – 1952/)
  const rows = csvRows(await readFile(await save('#syncExport', 'clock.csv'), 'utf8'))
  assert.equal(rows.length, 3069)
  assert.equal(rows[815].delta_pulses, '-5')
  await click('[data-stamp="3"]')
  await size(390, 844)
  await size(1440, 900)
  await photograph('clock-diagnostics')
  await click('#syncLag')
  await click('#cRun')
  await waitText('#syncBody', '局部偏移不一致')
  assert.equal(await visible('#cApply'), false)
  await click('#cEdit')
  await click('#cBounds summary')
  await click('#roiAll')
  await size(390, 844)
  await size(1440, 900)
  await click('#syncTime')
  await page.setInputFiles('#tFile', {
    name: 'wrong.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('line,time\n0,200\n1,400'),
  })
  await click('#tRun')
  await waitText('#tError', '时间戳单位')
  await click('#tRevert')
  await click('#tRun')
  await waitText('#tList', '脉冲反向')
  await page.keyboard.press('Escape')
  await settle()
  assert.equal(await visible('#sync'), false)
  console.log(
    'Paired alignment, draggable wipe, saved offsets, log sidecars, timing, guarded calibration and CSV OK',
  )
}
