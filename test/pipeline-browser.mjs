import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { planeFrames } from '../scripts/laser-standards.mjs'
import { motionSample } from '../scripts/motion-sample.mjs'
import { csvRows } from './process-browser.mjs'

export async function exercisePipeline(
  page,
  { open, click, visible, waitText, save, photograph, size },
) {
  await size(1440, 900)
  const zip = files => ({
    name: 'capture.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync(files, { level: 1 })),
  })
  await open(zip(planeFrames()), '01-part')
  const key = letter => page.keyboard.press(letter)
  const recipe = path => page.setInputFiles('#planFile', path)
  await recipe('docs/plans/laser-standards.lsw.json')
  await click('#planApply')
  await page.waitForSelector('#laserAt')
  await key('a')
  await page.selectOption('#batchScope', 'current')
  await waitText('#batchNext', '打开高度图')
  await click('#batchNext')
  await waitText('#fileTitle', 'laser.npz')
  await key('b')
  if (await visible('#sChannel')) await page.selectOption('#sChannel', 'height')
  await page.selectOption('#sTool', 'step')
  for (const [i, n] of [310, 319, 222, 228].entries()) await page.fill('#sp' + i, String(n))
  for (const [id, n] of Object.entries({
    First: 23,
    Last: 43,
    Low: 2.56,
    High: 2.74,
    Consecutive: 3,
    MinValid: 95,
  }))
    await page.fill('#s' + id, String(n))
  await click('#sStart')
  await waitText('#sVerdict', '超限')
  await key('a')
  await waitText('#fileTitle', '01-part')
  await click('#batchCurrent')
  await page.fill('[data-title="1"]', '右台阶')
  assert.ok(await page.isDisabled('[data-remove="0"]'))
  await page.fill('#batchName', '实例')
  const path = await save('#batchSave', 'linked.lsw.json')
  const suite = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(suite.schema, 'linescan-workbench/suite-2')
  assert.equal(suite.tasks[1].from, 1)
  await click('[data-view-task="1"]')
  await waitText('#sVerdict', '超限')
  await click('#sEdit')
  await page.fill('#sLow', '2.5')
  await click('#sStart')
  await waitText('#sVerdict', '超限')
  await key('a')
  await click('#batchReplace')
  await waitText('#batchItems', '2.5 –')
  await click('#batchClose')
  await recipe(path)
  await waitText('#batchItems', '2.56 –')
  await page.selectOption('#batchScope', 'current')
  await click('#batchRun')
  await waitText('#batchGroups', '源帧 1034')
  await click('[data-check="0-1"]')
  await waitText('#sLocation', '源帧 1034')
  await key('a')
  await waitText('#batchGroups', '源帧 1034')
  await click('#batchClose')
  await recipe('docs/plans/laser-steps.lsw.json')
  await page.selectOption('#batchScope', 'current')
  await size(390, 780)
  await size(1440, 900)
  await click('#batchRun')
  await waitText('#batchGroups', '源帧 1034')
  await photograph('pipeline')
  const csv = csvRows(await readFile(await save('#batchCSV', 'pipeline.csv'), 'utf8'))
  assert.equal(+csv[2].source_frame, 1034)
  assert.equal(+csv[2].source_task, 1)
  await click('[data-check="0-2"]')
  await waitText('#sLocation', '源帧 1034')
  assert.equal(await page.inputValue('#sLine'), '33')
  await photograph('pipeline-step')
  await click('#sLocation')
  await waitText('#fileTitle', '01-part')
  await page.waitForFunction(() => document.querySelector('#laserAt')?.value === '1034')
  await key('a')
  await waitText('#batchGroups', '源帧 1034')
  await click('#batchClose')
  await open(zip(motionSample()), '01-feed')
  await recipe('docs/plans/feed-holes.lsw.json')
  await click('#batchRun')
  await waitText('#batchGroups', '首项未生成等距图')
  await click('[data-check="1-2"]')
  await waitText('#sVerdict', '正常')
  await waitText('#sLocation', '源帧')
  await click('#sLocation')
  await waitText('#fileTitle', '02-reverse')
  console.log(
    'Laser to step, saved and revised rules, compact source navigation and encoder rechecks OK',
  )
}
