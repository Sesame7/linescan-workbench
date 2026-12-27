import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { flange, flangeAt } from '../scripts/map-sample.mjs'
import { flangeSet, flangePCD } from '../scripts/maps.mjs'
import { ply, pcd } from '../app/points.ts'
import { csvRows } from './process-browser.mjs'
export async function exerciseMap(page, { open, click, waitText, visible, save, size, photograph }) {
  await size(1440, 900)
  await open(
    {
      name: 'scan-table.csv',
      mimeType: 'text/csv',
      buffer: await readFile('docs/samples/scan-table.csv'),
    },
    'scan-table.csv',
  )
  await click('#frameButton')
  await page.fill('#goRow', '4')
  await page.fill('#goColumn', '3')
  await click('#go')
  await waitText('#probe', '灰度 43')
  await waitText('#probe', 'X 0.64')
  await waitText('#probe', '12.4')
  await click('#frameButton')
  await page.fill('#goRow', '6')
  await page.fill('#goColumn', '4')
  await click('#go')
  await waitText('#probe', 'Z -999 · 无效')
  await waitText('#probe', '灰度 64')
  await click('#frameButton')
  await page.fill('#goRow', '2')
  await page.fill('#goColumn', '7')
  await click('#go')
  await waitText('#probe', 'Z 缺测')
  await click('#info')
  await waitText('#drawer', '扫描表')
  await click('#info')
  await click('[data-menu=saveMenu]')
  await waitText('#saveScope', '8 × 12')
  assert.equal((await page.textContent('#saveMenu')).split('视区').length, 2)
  const pixels = await save('#saveScan', 'pixels.csv')
  const csv = await readFile(pixels)
  const px = csvRows(csv.toString())
  assert.equal(px.length, 96)
  const point = px.find(v => +v.source_line === 4 && +v.source_column === 3)
  assert.deepEqual([point.x, point.z, point.gray, point.encoder].map(Number), [0.64, 12.4, 43, 116])
  assert.equal(px.filter(p => +p.height_flags).length, 2)
  await open({ name: 'pixels.csv', mimeType: 'text/csv', buffer: csv }, 'pixels.csv')
  await click('#frameButton')
  await page.fill('#goRow', '4')
  await page.fill('#goColumn', '3')
  await click('#go')
  await waitText('#probe', '灰度 43')
  await waitText('#probe', 'X 0.64')
  await open(
    {
      name: 'readings.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('12,2,3,2\n10,1,7,4\n11,2,4,-5.5\n13,4,1,50\n'),
    },
    'readings.csv',
  )
  await click('#info')
  await page.selectOption('#layout', 'xyzi')
  await waitText('#cloudStats', '4')
  await click('#display')
  await page.selectOption('#cloudColor', 'intensity')
  await click('#display')
  await click('#frameButton')
  await page.fill('#goPoint', '2')
  await click('#go')
  await waitText('#probe', '强度 -5.5')
  const bytes = Buffer.from(flange())
  await open({ name: 'sample.tif', mimeType: 'image/tiff', buffer: bytes }, 'sample.tif')
  await click('#info')
  assert.equal(await page.inputValue('#layout'), 'auto')
  await page.selectOption('#layout', 'map')
  await waitText('#dimensions', 'XYZ')
  await page.waitForSelector('#panels[aria-busy=false]')
  await click('#togglePlot')
  await waitText('#plotStats', '480')
  await click('[data-menu=saveMenu]')
  const file = await save('#saveSection', 'mapped.csv')
  const section = csvRows(await readFile(file, 'utf8'))
  assert.equal(section.length, 480)
  const p = section.find(v => +v.valid)
  assert.ok(p)
  const [x, y, z] = flangeAt(+p.column, +p.row)
  assert.deepEqual([+p.x, +p.y, +p.z], [x, y, z].map(Math.fround))
  await click('#plotClose')
  await page.locator('#modes button').last().click()
  await waitText('#cloudStats', '95,462')
  assert.ok(!(await visible('#warning')) || !(await page.textContent('#warning')))
  await click('#ruler')
  await click('#rulerScale')
  assert.equal(await visible('#scale-pitch'), false)
  await page.fill('#scale-x', '1')
  await page.fill('#scale-z', '1')
  await click('#scaleApply')
  await click('#rulerClose')
  await page.keyboard.press('g')
  await waitText('#cloudStats', '面')
  await click('#display')
  assert.equal(await visible('#meshFill'), false)
  await page.fill('#meshJump', '1.15')
  await page.locator('#meshJump').press('Tab')
  await waitText('#cloudStats', '188,008')
  await click('#display')
  await photograph('flange')
  await size(390, 844)
  await size(1440, 900)
  await click('[data-menu=saveMenu]')
  const raw = await readFile(await save('#saveCloud', 'mapped.ply'))
  const cloud = ply(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  assert.equal(cloud.mesh.faces.length, 188008 * 3)
  await page.locator('#modes button').first().click()
  await click('[data-menu=saveMenu]')
  assert.match(await page.textContent('#savePCD'), /mm/)
  const gridbytes = await readFile(await save('#savePCD', 'flange-grid.pcd'))
  const grid = pcd(
    gridbytes.buffer.slice(gridbytes.byteOffset, gridbytes.byteOffset + gridbytes.byteLength),
    'map',
  )
  assert.equal(
    grid.mask.reduce((a, b) => a + b),
    95462,
  )
  assert.deepEqual(grid.organized, { width: 480, height: 360 })
  await click('[data-menu=saveMenu]')
  const exported = await save('#saveNative', 'mapped.npz')
  const files = unzipSync(await readFile(exported))
  assert.ok(files['x.npy'] && files['y.npy'])
  await open(exported, 'mapped.npz')
  await waitText('#dimensions', 'XYZ')
  await page.locator('#modes button').last().click()
  await waitText('#cloudStats', '95,462')
  await click('#ruler')
  await click('#rulerScale')
  assert.equal(await page.inputValue('#scale-x'), '1')
  assert.equal(await page.inputValue('#scale-z'), '1')
  await click('#scaleApply')
  await click('#rulerClose')
  await open(
    { name: 'flange-pair.zip', mimeType: 'application/zip', buffer: Buffer.from(flangeSet()) },
    '000',
  )
  await page.locator('#modes button').last().click()
  await waitText('#cloudStats', '95,462')
  await click('#display')
  await page.check('#useRGB')
  await click('#display')
  await photograph('flange-rgb')
  await page.setInputFiles('#planFile', 'docs/plans/flange.lsw.json')
  await click('#batchRun')
  await waitText('#batchMasks', '参考掩膜核对')
  await waitText('#batchGroups', '参考前景 318 px 缺测')
  await waitText('[data-filter=over]', '1')
  await waitText('[data-filter=review]', '1')
  assert.equal(await page.locator('[data-group-index]').count(), 4)
  await photograph('flange-batch')
  await click('#batchClose')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '001')
  await page.keyboard.press(']')
  await waitText('#fileTitle', '002')
  await page.setInputFiles('#planFile', 'docs/plans/flatness.lsw.json')
  await click('#planApply')
  await waitText('#rulerValue', '超限')
  await waitText('#rulerValue', '0.8183 mm')
  await click('#rulerValue')
  await waitText('#slabContact0', '列 324')
  await photograph('seal-plane')
  await click('#slabContact0')
  await waitText('#probe', '行 186')
  await open(
    { name: 'flange.pcd', mimeType: 'application/octet-stream', buffer: flangePCD() },
    'flange.pcd',
  )
  await waitText('#cloudStats', '95,462')
  await click('#info')
  assert.deepEqual(await page.locator('#layout option').evaluateAll(nodes => nodes.map(n => n.value)), [
    'auto',
    'map',
    'map0',
  ])
  await page.selectOption('#layout', 'map')
  await waitText('#dimensions', 'XYZ')
  await page.waitForSelector('#panels[aria-busy=false]')
  await page.locator('#modes button').last().click()
  await waitText('#cloudStats', '95,462')
  await click('[data-menu=saveMenu]')
  const rgbGrid = await save('#savePCD', 'flange-rgb.pcd')
  await click('#display')
  await page.check('#useRGB')
  await click('#display')
  await page.locator('#modes button').first().click()
  await page.setInputFiles('#planFile', 'docs/plans/flatness-pcd.lsw.json')
  await click('#planApply')
  await waitText('#rulerValue', '0.8183 mm')
  await click('#rulerClose')
  await click('#info')
  assert.equal(await page.inputValue('#layout'), 'map')
  await page.selectOption('#layout', 'auto')
  await waitText('#cloudStats', '95,462')
  await open(
    [
      { name: 'with-plan.pcd', mimeType: 'application/octet-stream', buffer: flangePCD() },
      {
        name: 'flatness-pcd.lsw.json',
        mimeType: 'application/json',
        buffer: await readFile('docs/plans/flatness-pcd.lsw.json'),
      },
    ],
    'with-plan.pcd',
  )
  await click('#planApply')
  await waitText('#rulerValue', '0.8183 mm')
  await click('#rulerClose')
  await open(rgbGrid, 'flange-rgb.pcd')
  await waitText('#cloudStats', '95,462')
  await click('#info')
  await page.selectOption('#layout', 'map')
  await waitText('#dimensions', 'XYZ')
  await page.waitForSelector('#panels[aria-busy=false]')
  await page.locator('#modes button').last().click()
  await waitText('#cloudStats', '95,462')
  await click('#display')
  await page.check('#useRGB')
  await click('#display')
  console.log(
    'Organized PCD retains RGB, original layout, matched TIFF flatness and point cloud fallback OK',
  )
  console.log(
    'Organized TIFF, projected XZ, per-pixel Y, calibration, mesh, native XYZ roundtrip, paired RGB, masks and batch OK',
  )
}
