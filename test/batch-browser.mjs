import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { unzipSync, strFromU8 } from 'fflate'
import { csvRows } from './process-browser.mjs'
export async function exerciseBatch(
  page,
  { click, visible, waitText, size, photograph, save, content },
) {
  const start = async () => {
    await click('#batchRun')
    await page.waitForSelector('#batchGroups')
  }
  await page.keyboard.press('a')
  assert.equal(await page.locator('#batchItems input').count(), 3)
  await size(390, 844)
  await size(1440, 900)
  await photograph('batch-editor')
  const path = await save('#batchSave', 'batch.lsw.json')
  const suite = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(suite.tasks.length, 3)
  assert.equal(await page.isChecked('#batchPictures'), false)
  await page.check('#batchPictures')
  await start()
  await waitText('[data-filter=over]', '1')
  await waitText('[data-filter=review]', '1')
  assert.equal(await page.locator('[data-group-index]').count(), 4)
  await size(390, 844)
  await size(1440, 900)
  await click('[data-filter=over]')
  await photograph('batch-check')
  assert.equal(await page.locator('[data-group-index]').count(), 1)
  const summary = csvRows(await readFile(await save('#batchCSV', 'batch-summary.csv'), 'utf8'))
  assert.equal(summary.length, 12)
  assert.equal(summary[6].outside, '40')
  assert.equal(summary[8].outside, '2')
  assert.equal(summary[6].edge_a_column, '56.5')
  const saved = await save('#batchHTML', 'batch-report.html')
  const html = await readFile(saved, 'utf8')
  const report = await page.context().browser().newPage()
  try {
    await report.goto(pathToFileURL(saved).href)
    assert.equal(await report.locator('img').count(), 8)
    assert.ok(await report.evaluate(() => [...document.images].every(img => img.naturalWidth === 256)))
    for (const width of [1096, 370]) {
      await report.setViewportSize({ width, height: 740 })
      await report.locator('a[href="#crop-3-1"]').click()
      assert.equal(await report.locator('article:target .pin').count(), 4)
      assert.ok(await report.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await report.locator('article:target a').click()
      assert.equal(await report.locator('tr:target').getAttribute('id'), 'row-3-1')
    }
  } finally {
    await report.close()
  }
  const zip = unzipSync(await readFile(await save('#batchZip', 'batch.zip')))
  assert.equal(strFromU8(zip['report.html']), html)
  assert.doesNotMatch(strFromU8(zip['run.json']), /"photo"/)
  assert.equal(
    csvRows(strFromU8(zip['details/0004-02.csv'])).filter(r => r.status === '无法测量').length,
    7,
  )
  const baseline = {
    name: 'run.json',
    mimeType: 'application/json',
    buffer: Buffer.from(zip['run.json']),
  }
  await page.setInputFiles('#historyFile', baseline)
  await waitText('#batchGroups', 'Δ 0 mm')
  await click('#compareHistory')
  const past = n => {
    const doc = JSON.parse(strFromU8(zip['run.json']))
    doc.time = new Date(Date.UTC(2024, 2, n)).toISOString()
    for (const { items } of doc.groups) {
      items[0].mean -= n / 10
      if (n === 2) items[0].status = 'review'
    }
    return { ...baseline, name: 'past-' + n + '.json', buffer: Buffer.from(JSON.stringify(doc)) }
  }
  await page.setInputFiles('#historyFile', [past(2), past(2)])
  await waitText('#batchError', '时间重复')
  await page.setInputFiles('#historyFile', [past(1), past(3), past(2)])
  await waitText('#batchMain', '3 份历史')
  assert.equal(await visible('#batchError'), false)
  await waitText('#batchGroups', 'σ 0.14142 · 2/3')
  await waitText('#batchGroups', 'Δ +0.3 mm')
  assert.ok((await page.locator('svg[aria-label^="历次均值"]').count()) > 0)
  await size(320, 710)
  await size(1440, 900)
  await photograph('batch-history')
  const csv = await readFile(await save('#pastCSV', 'history.csv'), 'utf8')
  assert.equal(csvRows(csv).length, 48)
  const multi = unzipSync(await readFile(await save('#batchZip', 'history.zip')))
  assert.deepEqual(Buffer.from(multi['history.csv']), Buffer.from(csv))
  assert.match(strFromU8(multi['report.html']), /本次 − 历史均值/)
  assert.deepEqual(JSON.parse(strFromU8(multi['run.json'])), JSON.parse(baseline.buffer))
  await click('#compareHistory')
  await click('[data-check="2-2"]')
  await waitText('#dAt', '帧 3 · 行 68 · 列 90')
  await page.keyboard.press('a')
  await click('[data-filter=review]')
  await click('[data-check="3-1"]')
  await waitText('#sLocation', '帧 4 · 行 16')
  assert.equal(await page.locator('#sLine').inputValue(), '400')
  await page.keyboard.press('a')
  await click('#batchEdit')
  await page.selectOption('#batchScope', 'selection')
  await click('#batchNone')
  await click('#batchRun')
  await waitText('#batchError', '至少')
  await click('[data-target="1"]')
  await start()
  assert.equal(await page.locator('[data-group-index]').count(), 1)
  await waitText('#batchGroups', '02 平移件')
  await click('#batchEdit')
  await click('[data-remove="0"]')
  await click('#batchCurrent')
  assert.equal(await page.locator('#batchItems input').count(), 3)
  await click('#batchClose')
  await page.setInputFiles('#planFile', path)
  await page.waitForSelector('#batchRun')
  assert.equal(await page.locator('#batchScope').inputValue(), 'all')
  await page.selectOption('#batchScope', 'frames')
  await start()
  assert.equal(await page.locator('[data-group-index]').count(), 6)
  await click('#batchClose')
  await click('[data-menu=openMenu]:visible')
  await click('[data-open=gauge]')
  await page.waitForSelector('#processOptions')
  await click('#processOptions')
  await click('#partCriteria summary')
  await page.selectOption('#partMetric', 'count')
  await page.fill('#partLow', '4')
  await page.fill('#partHigh', '4')
  await click('#processApply')
  await waitText('#partIssue', '正常')
  await page.keyboard.press('a')
  assert.equal(await page.locator('#batchItems input').count(), 1)
  await start()
  await waitText('#batchGroups', '4 个区域')
  assert.ok(!(await visible('#batchError')))
  assert.match(await content('#batchGroups'), /正常/)
  await click('#batchClose')
  console.log(
    'Strip calipers, tracking, surface alignment, portable suites, batch, history, archive, replay and part-count rule OK',
  )
}
