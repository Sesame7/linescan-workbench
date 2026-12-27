import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { csvRows } from './process-browser.mjs'

const pattern = (gap = false, name = 'ridges.pgm') => {
  const width = 720,
    height = 240
  const values = Buffer.from(
    Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width,
        j = Math.floor(x / 48),
        dx = (x % 48) - 24
      return gap && j === 7 ? 18 : Math.round(18 + 190 * Math.exp((-dx * dx) / 38))
    }),
  )
  return {
    name,
    mimeType: 'image/x-portable-graymap',
    buffer: Buffer.concat([Buffer.from('P5\n' + width + ' ' + height + '\n255\n'), values]),
  }
}

export async function exercisePatterns(
  page,
  { click, open, waitText, visible, save, size, photograph },
) {
  await open(pattern(), 'ridges.pgm')
  await page.keyboard.press('r')
  await click('#peaks')
  await waitText('#plotStats', '主峰 5')
  await click('#pRule')
  await click('#pUse')
  assert.equal(await page.inputValue('#pPitch'), '48')
  assert.equal(await page.inputValue('#pCount'), '5')
  await page.fill('#pTolerance', '5')
  await size(390, 844)
  await size(1440, 900)
  const file = await save('#pSave', 'ridges.lsw.json')
  await waitText('#pRule', '正常')
  await open(pattern(true, 'missing.pgm'), 'missing.pgm')
  await page.setInputFiles('#planFile', file)
  await click('#planApply')
  await waitText('#pRule', '超限')
  await waitText('#plotStats', '主峰 4')
  await click('#toGap')
  await photograph('interrupted')
  await size(390, 844)
  await size(1440, 900)
  const rows = csvRows(await readFile(await save('#plotExport', 'ridges.csv'), 'utf8'))
  assert.equal(rows.find(v => v.review_spacing === '1').column, '408')
  await page.keyboard.press('a')
  await click('#batchRun')
  await waitText('#batchGroups', '间距偏离 1')
  await click('[data-check="0-0"]')
  await waitText('#pRule', '超限')
  assert.equal(await visible('#toGap'), true)
  await click('#plotClose')
  await click('[data-menu=openMenu]:visible')
  await click('#openMenu [data-open=strip]')
  await waitText('#fileTitle', '03 偏差件')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '04 摆动件')
  await page.keyboard.press('b')
  await page.selectOption('#sMetric', 'center_residual')
  await page.fill('#sLow', '-.5')
  await page.fill('#sHigh', '.5')
  await click('#sStart')
  await waitText('#sOver', '464 行')
  await click('#sDetails')
  await waitText('#sMore', '最小二乘直线')
  await size(390, 844)
  await size(1440, 900)
  await photograph('straightness')
  const lines = csvRows(await readFile(await save('#seriesExport', 'bend.csv'), 'utf8'))
  assert.ok(Math.abs(Number(lines[0].residual_pv) - 1.965388) < 1e-5)
  await click('#sEdit')
  await page.selectOption('#sMetric', 'center_zone')
  assert.equal(await page.locator('#sLimits').isVisible(), false)
  assert.equal(await page.locator('#sRunLength').isVisible(), false)
  await page.fill('#sBandWidth', '1')
  await click('#sStart')
  await waitText('#sOver', '436 行')
  await waitText('.sHeadline', '公差带宽 ≤ 1')
  await click('[data-extreme="168"]')
  assert.equal(await page.inputValue('#sLine'), '168')
  await click('[data-extreme="48"]')
  assert.equal(await page.inputValue('#sLine'), '48')
  await click('#sDetails')
  await waitText('#sMore', '最小区域中线')
  await click('#sDetails')
  await page.locator('#seriesBody').evaluate(el => (el.scrollTop = 0))
  await size(390, 844)
  await size(1440, 900)
  await photograph('minimum-zone')
  const width = csvRows(await readFile(await save('#seriesExport', 'band-width.csv'), 'utf8'))
  assert.equal(+width[0].zone_upper_line, 48)
  assert.equal(+width[0].zone_lower_line, 168)
  assert.ok(Math.abs(Number(width[0].zone_width) - 1.8) < 1e-9)
  await click('#sEdit')
  assert.equal(await page.inputValue('#sBandWidth'), '1')
  await click('#seriesClose')
  console.log('Repetitive patterns, interruption location, rule replay, centerline deviation and CSV OK')
}
