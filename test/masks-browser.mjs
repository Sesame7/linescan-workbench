import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { pgm } from './helpers.mjs'

export async function exerciseMasks(page, { click, open, waitText, save, size, visible, photograph }) {
  await size(1440, 900)
  const a = pgm(200, 140, x => 120 + Math.floor(x / 4))
  const b = pgm(
    200,
    140,
    (x, y) => 120 + Math.floor(x / 4) - (x >= 50 && x < 145 && y >= 60 && y < 65 ? 75 : 0),
  )
  const mask = pgm(200, 140, (x, y) => (x >= 55 && x < 150 && y >= 60 && y < 65 ? 255 : 0))
  const file = zipSync({
    'set/good.pgm': a,
    'set/good_label.pgm': pgm(200, 140, () => 0),
    'set/scratch.pgm': b,
    'set/scratch_mask.pgm': mask,
    'set/twin.pgm': b,
    'set/twin_mask.pgm': pgm(200, 140, () => 0),
    'set/unknown.pgm': b,
    'set/unknown_mask.pgm': pgm(25, 24),
  })
  await open({ name: 'masks.zip', mimeType: 'application/zip', buffer: Buffer.from(file) }, 'good.pgm')
  await page.keyboard.press('n')
  await waitText('#maskPanel', '无前景')
  assert.ok(await page.isDisabled('#maskToggle'))
  await click('#maskScan')
  await waitText('#maskPanel', '有前景 1 / 4')
  await waitText('#maskPanel', '1 组未能读取')
  await waitText('#maskRepeat', '重复图像 2 · 标注冲突 1 组')
  const csv = await readFile(await save('#maskCSV', 'masks.csv'), 'utf8')
  assert.match(csv, /scratch_mask.pgm,200,140,475,1,55,60,150,65/)
  assert.match(csv, /尺寸不符/)
  await click('#maskNext')
  await waitText('#fileTitle', 'scratch.pgm')
  await waitText('#maskPanel', '1 处 · 475 px')
  assert.equal(await page.getAttribute('#maskToggle', 'aria-pressed'), 'true')
  await click('#maskRepeat')
  await waitText('#fileTitle', 'twin.pgm')
  await waitText('#maskPanel', '无前景')
  await click('#maskRepeat')
  await waitText('#fileTitle', 'scratch.pgm')
  await waitText('#maskPanel', '1 处 · 475 px')
  await click('#maskToggle')
  await click('#maskLocate')
  assert.equal(await page.getAttribute('#maskToggle', 'aria-pressed'), 'true')
  await click('#maskTest')
  await click('#dRun')
  await click('[data-layer=compare]')
  await waitText('#scoreKey', '命中 450')
  await waitText('#scoreKey', '误报 25')
  await waitText('#scoreKey', '漏检 25')
  await click('[data-match="3"]')
  await photograph('mask-check')
  const s = await readFile(await save('#surfaceExport', 'mask-check.csv'), 'utf8')
  assert.match(s, /scratch_mask.pgm,450,25,25,27500,0/)
  await click('[data-layer=off]')
  assert.ok(!(await visible('#overlapReport')))
  await size(360, 720)
  await click('[data-layer=compare]')
  await waitText('#scoreKey', '漏检 25')
  await click('#surfaceClose')
  await size(1366, 900)
  const tests = {}
  for (const [k, img, truth] of [
    ['A', b, mask],
    ['B', b, null],
    ['C', a, mask],
    ['D', a, null],
  ]) {
    tests[k + '/piece.pgm'] = img
    tests[k + '/piece_label.pgm'] = truth ?? pgm(200, 140, () => 0)
  }
  await open(
    { name: 'score.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(tests)) },
    'A · piece.pgm',
  )
  await page.keyboard.press('n')
  await click('#maskTest')
  assert.equal(await visible('#dRidge'), false)
  await page.selectOption('#dBase', 'ridgeX')
  assert.ok(await visible('#dRidge'))
  await page.selectOption('#dSign', 'negative')
  await page.fill('#dBackground', '12')
  await page.fill('#dMin', '200')
  await page.fill('#dLimit', '22')
  await page.fill('#dSpan', '60')
  await page.fill('#dValid', '80')
  await click('#dRun')
  await waitText('#dVerdict', '超限')
  await page.keyboard.press('a')
  await click('#batchRun')
  await waitText('#batchMasks', '参考掩膜核对')
  await click('#batchMasks summary')
  await waitText('#batchMasks', '4 / 4')
  await waitText('[data-filter=unmatched]', '1')
  await waitText('[data-filter=alarm]', '1')
  await size(360, 720)
  await size(1366, 900)
  await photograph('mask-batch')
  const evaluation = await readFile(await save('#batchMaskCSV', 'evaluation.csv'), 'utf8')
  assert.match(evaluation, /横向线纹偏差,4,0,0,2,1,1,1,1,0,/)
  await click('[data-filter=unmatched]')
  await waitText('#batchGroups', 'C · piece.pgm')
  assert.equal(await page.locator('[data-group-index]').count(), 1)
  await click('[data-check="2-0"]')
  await waitText('#fileTitle', 'C · piece.pgm')
  await page.waitForSelector('#overlapReport')
  await waitText('#scoreKey', '漏检 475')
  await page.keyboard.press('a')
  await click('[data-filter=alarm]')
  await click('[data-check="1-0"]')
  await waitText('#fileTitle', 'B · piece.pgm')
  await page.waitForSelector('#overlapReport')
  await waitText('#scoreKey', '命中 0')
  await click('#surfaceClose')
  console.log(
    'Mask pairing, duplicates, local contrast, pixel and batch scores, audit filters, CSV and layout OK',
  )
}
