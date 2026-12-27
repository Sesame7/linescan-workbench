import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { zipSync, unzipSync } from 'fflate'
import { motionSample } from '../scripts/motion-sample.mjs'
import { npy } from '../app/numeric.ts'
import { csvRows } from './process-browser.mjs'

export async function exerciseMotion(
  page,
  { click, save, waitText, content, open, visible, size, photograph },
) {
  const data = {
    name: 'feed.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync(motionSample(), { level: 1 })),
  }
  await size(1440, 900)
  await open(data, '01-feed')
  await page.waitForSelector('#panels[aria-busy=false]')
  await photograph('feed-before')
  await click('#tools')
  await click('#contextTools button:has-text("采集校对")')
  await click('#syncTime')
  await page.fill('#tScale', '.01')
  await click('#tRun')
  await waitText('#tList', '脉冲偏差')
  assert.equal(await visible('#tApply'), false)
  const rows = csvRows(await readFile(await save('#syncExport', 'motion.csv'), 'utf8'))
  assert.equal(+rows.at(-1).travel_mm, 127.9)
  await click('#tSample summary')
  await size(390, 844)
  await size(1440, 900)
  await page.fill('#tPitch', '-1')
  await click('#tCreate')
  await waitText('#tSampleError', '正数')
  await page.fill('#tPitch', '.000001')
  await page.fill('#tLimit', '0')
  await click('#tCreate')
  await waitText('#tSampleError', '100 万行')
  assert.equal(await page.inputValue('#tPitch'), '0.000001')
  await page.fill('#tPitch', '.1')
  await page.fill('#tLimit', '.02')
  await click('#tCreate')
  await waitText('#tSampling', '320')
  const out = unzipSync(await readFile(await save('#tDownload', 'sparse.npz')))
  assert.equal(npy(out['line.npy'].slice().buffer).data.filter(Number.isNaN).length, 320)
  await click('#tAdjust')
  assert.equal(await visible('#tOpen'), false)
  assert.equal(await page.inputValue('#tLimit'), '0.02')
  await page.fill('#tLimit', '.05')
  await click('#tCreate')
  await waitText('#tSampling', '160')
  await size(360, 740)
  await size(1440, 900)
  await photograph('feed-sampling')
  const plan = await save('#tSave', 'motion.lsw.json')
  assert.deepEqual(JSON.parse(await readFile(plan, 'utf8')).action.spec.sampling, {
    pitch: 0.1,
    tolerance: 0.05,
  })
  await click('#syncClose')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '02-reverse')
  await page.setInputFiles('#planFile', plan)
  await click('#planApply')
  await waitText('#tSampling', '160')
  const inverse = unzipSync(await readFile(await save('#tOpen', 'inverse.npz')))
  const counts = npy(inverse['source_encoder.npy'].slice().buffer).data
  assert.equal(counts.at(-1), 8501 - 12790)
  await waitText('#fileTitle', 'equidistant.npz')
  await page.waitForSelector('#panels[aria-busy=false]')
  await photograph('feed-spacing')
  await click('#info')
  await waitText('#drawer', '最大取样偏差')
  assert.match(await content('#drawer'), /160 \/ 0 行/)
  await click('#closeDrawer')
  await open(data, '01-feed')
  await page.setInputFiles('#planFile', plan)
  await click('#planApply')
  await waitText('#tSampling', '160')
  await click('#tAdjust')
  await page.selectOption('#tMode', 'ply')
  assert.equal(await visible('#tUniform'), false)
  await click('#tCreate')
  await waitText('#tSampleError', '横向与高度')
  await page.fill('#tX', '.1')
  await page.fill('#tZ', '1')
  await size(360, 740)
  await size(1440, 900)
  await click('#tCreate')
  await waitText('#tSampling', '307,200')
  const rawPlan = JSON.parse(await readFile(await save('#tSave', 'measured.lsw.json'), 'utf8'))
  assert.deepEqual(rawPlan.action.spec.sampling, { kind: 'ply' })
  assert.deepEqual(rawPlan.scale, { column: 0.1, z: 1 })
  await save('#tOpen', 'measured.ply')
  await waitText('#fileTitle', 'encoder.ply')
  await page.waitForSelector('#scene[aria-busy=false]')
  await waitText('#legend', 'mm')
  await photograph('feed-native')
  await click('#display')
  assert.equal(await page.inputValue('#cloudTurn'), '1')
  const sample = async () => {
    await page.waitForTimeout(220)
    return page.locator('#sceneCanvas').evaluate(c => {
      const gl = c.getContext('webgl2')
      if (gl && gl.getError() !== gl.NO_ERROR) throw Error('WebGL drawing error')
      return c.toDataURL().length
    })
  }
  const lit = await sample()
  await click('input[data-param="shade"]')
  const raw = await sample()
  assert.notEqual(raw, lit)
  await click('input[data-param="shade"]')
  await page.selectOption('#cloudTurn', '0')
  assert.notEqual(lit, await sample())
  await page.selectOption('#cloudTurn', '1')
  assert.equal(lit, await sample())
  await click('#display')
  await click('[data-camera=front]')
  await page.waitForTimeout(250)
  const rect = await page.locator('#sceneCanvas').boundingBox()
  await click('#ruler')
  for (const dx of [-0.2, 0.2]) {
    const x = rect.x + rect.width * (0.5 + dx),
      y = rect.y + rect.height * 0.5
    await page.mouse.move(x, y)
    await waitText('#probe', '脉冲')
    await page.mouse.click(x, y)
  }
  await waitText('#rulerValue', 'mm')
  const measured = csvRows(await readFile(await save('#rulerSave', 'points.csv'), 'utf8')).filter(
    row => row.type === 'point',
  )
  assert.equal(measured.length, 2)
  for (const p of measured) {
    assert.equal(+p.source_frame, 41 + Math.floor(+p.source_scan_line / 160))
    assert.equal(+p.source_row, +p.source_scan_line % 160)
    assert.equal(+p.travel_mm, (+p.source_encoder - 8501) * 0.01)
    assert.equal(+p.travel_mm, +p.y_input)
  }
  const distance = await content('#rulerValue')
  await page.keyboard.press('Backspace')
  await click('#frameButton')
  await page.fill('#goPoint', measured[1].input_index)
  await click('#takePoint')
  await waitText('#rulerValue', distance)
  const restored = csvRows(await readFile(await save('#rulerSave', 'mixed-picks.csv'), 'utf8')).filter(
    r => r.type === 'point',
  )
  assert.deepEqual(restored, [measured[0], { ...measured[1], display_index: '' }])
  await open(data, '01-feed')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '02-reverse')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '03-stall')
  await page.setInputFiles('#planFile', plan)
  await click('#planApply')
  await waitText('#syncForm', '编码器停滞或反向')
  assert.equal(await visible('#tOpen'), false)
  assert.equal(await visible('#tSample'), false)
  await click('#syncClose')
  console.log('Encoder travel, sparse sampling, plan replay, reversed belt and stall rejection OK')
}
