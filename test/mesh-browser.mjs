import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pgm } from './helpers.mjs'
import { csvRows } from './process-browser.mjs'
import { ply } from '../app/points.ts'
import { lazFixture, longRamp } from './laz-fixture.mjs'

export async function exerciseMesh(
  page,
  { click, open, waitText, visible, content, save, size, photograph },
) {
  const w = 400,
    h = 240,
    n = w * h
  const field = pgm(w, h, (x, y) => {
    if ((x === w / 2 && y === h / 2) || (x === 38 && y < 80)) return 0
    const u = x - w / 2,
      v = y - h / 2,
      t = Math.hypot(u, v)
    const wave = 12 * Math.sin(x / 29) * Math.cos(y / 17)
    return Math.round(
      45 +
        wave +
        34 * Math.exp(-(((t - 60) / 15) ** 2)) +
        40 * Math.exp(-((t * t) / 580)) +
        4 * Math.cos(v / 4),
    )
  })
  await open(
    { name: 'press_height.pgm', mimeType: 'image/x-portable-graymap', buffer: Buffer.from(field) },
    'press_height.pgm',
  )
  await click('#display')
  const missing = 'input[data-param=missing]'
  await page.fill(missing, '0')
  await page.locator(missing).press('Enter')
  await click('#display')
  await click('[data-menu=saveMenu]')
  const cut = await save('#saveNative', 'stamp.npz')
  await open(cut, 'stamp.npz')
  await click('#display')
  assert.equal(await page.inputValue(missing), '0')
  await click('#display')
  await page.keyboard.press('g')
  await waitText('#cloudStats', '面')
  await click('#display')
  assert.equal(await page.inputValue('#meshChoice'), 'mesh')
  await page.fill('#meshJump', '20')
  await page.locator('#meshJump').press('Tab')
  await page.waitForSelector('#scene[aria-busy=false]')
  await page.selectOption('#meshSmooth', 'bilateral')
  await waitText('#cloudStats', '平滑')
  await click('#meshFill')
  await waitText('#cloudStats', '补点 1')
  await size(390, 844)
  await size(1440, 900)
  await click('#display')
  await photograph('surface-mesh')
  await click('[data-menu=saveMenu]')
  assert.ok((await content('#saveCloud')).includes('三角网'))
  const output = await save('#saveCloud', 'stamp.ply')
  const file = await readFile(output)
  const mesh = ply(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
  assert.equal(mesh.mesh.edits.filled, 1)
  assert.ok(mesh.mesh.edits.smoothed > 100)
  await open(output, 'stamp.ply')
  await waitText('#cloudStats', '补点 1')
  await click('#ruler')
  await waitText('#cloudStats', (n - 81).toLocaleString('en-US') + ' 点')
  assert.ok(!(await page.isEnabled('#cloudStats')))
  await click('#rulerClose')
  await click('#cloudStats')
  await waitText('#cloudStats', '面')
  await click('[data-menu=saveMenu]')
  const data = await readFile(await save('#saveNative', 'originals.ply'))
  const original = ply(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
  const raw = field.slice(-n).filter(z => z > 0)
  assert.equal(raw.length, original.total)
  for (let i = 0; i < raw.length; i++) assert.equal(original.xyz[i * 3 + 2], raw[i])
  await open(cut, 'stamp.npz')
  await page.keyboard.press('r')
  await waitText('#plotStats', '有效')
  await click('[data-menu=saveMenu]')
  await waitText('#saveScope', '选区')
  assert.match(await page.textContent('#saveScope'), /\d+ × \d+/)
  assert.equal(await page.textContent('#saveNative'), '原值 NPZ')
  const roi = await save('#saveNative', 'native-region.npz')
  await open(roi, 'native-region.npz')
  await page.keyboard.press('i')
  await waitText('#drawerBody', '原始行列')
  assert.ok(!(await visible('#viewError')))
  await click('#info')
  await exercisePaths(
    page,
    { click, open, content, waitText, visible, save, size, photograph },
    cut,
    output,
  )
  const name = 'ramp.laz',
    mimeType = 'application/octet-stream'
  const ramp = { name, mimeType, buffer: lazFixture() }
  await open(ramp, name)
  await waitText('#cloudStats', '13 点')
  await page
    .locator('#fileDialog')
    .setInputFiles({ ...ramp, name: 'truncated.laz', buffer: ramp.buffer.subarray(0, -10) })
  await waitText('#toast', '截断')
  assert.equal(await content('#fileTitle'), name)
  await page.keyboard.press('p')
  await waitText('#plotStats', '点')
  await page.keyboard.press('Escape')
  await open({ name: 'long.laz', mimeType, buffer: longRamp() }, 'long.laz')
  await waitText('#cloudStats', '1,100,000')
  await click('#display')
  await page.selectOption('#cloudColor', 'intensity')
  await page.fill('[data-param="intensity.high"]', '125')
  await page.press('[data-param="intensity.high"]', 'Tab')
  await waitText('#legend', '125')
  await click('#display')
  await waitText('#legend', 'I ')
  const locate = async (id, text) => {
    await click('#frameButton')
    await page.fill('#goPoint', String(id))
    await click('#go')
    await waitText('#probe', '点号 ' + id)
    await waitText('#probe', 'X ' + text)
  }
  await locate(1999999, '249999.875')
  await waitText('#probe', '强度 0')
  await page.keyboard.press('n')
  await click('#noteAdd')
  await page.fill('#noteLabel', '原始点')
  await click('#noteCommit')
  await waitText('#noteItems', '原始点')
  const doc = JSON.parse(await readFile(await save('#noteSave', 'point.lsw-notes.json'), 'utf8'))
  assert.deepEqual(doc.notes[0].focus, { kind: 'cloud', ids: [1999999] })
  assert.equal(doc.notes[0].coordinates[0], 249999.875)
  await click('#closeDrawer')
  await page.waitForSelector('#scene[aria-busy=false]')
  await click('#ruler')
  await click('#sceneCanvas')
  await click('#frameButton')
  await page.fill('#goPoint', '2000000')
  await click('#takePoint')
  await waitText('#toast', '取点限当前分段')
  await page.fill('#goPoint', '1999997')
  await page.press('#goPoint', 'Enter')
  await waitText('#rulerValue', '距离 0.25')
  const picks = csvRows(await readFile(await save('#rulerSave', 'by-id.csv'), 'utf8')).filter(
    r => r.type === 'point',
  )
  assert.deepEqual(
    picks.map(r => r.input_index),
    ['1999999', '1999997'],
  )
  assert.deepEqual(
    picks.map(r => r.display_index),
    ['', ''],
  )
  await page.keyboard.press('Control+s')
  const pathPoint = await save('#projectAccept', 'by-id.lsw-project.json')
  const snapshot = await readFile(pathPoint)
  assert.equal(JSON.parse(snapshot).scene.intensity, true)
  assert.deepEqual(
    picks.map(r => r.intensity),
    ['0', '0'],
  )
  assert.deepEqual(JSON.parse(snapshot).ruler.pins, [{ source: 1999999 }, { source: 1999997 }])
  await page.locator('#fileDialog').setInputFiles([
    { name: 'long.laz', mimeType, buffer: longRamp() },
    { name: 'by-id.lsw-project.json', mimeType: 'application/json', buffer: snapshot },
  ])
  await click('#projectAccept')
  await page.waitForSelector('#projectDialog', { state: 'hidden' })
  await page.waitForSelector('#loading', { state: 'hidden' })
  await waitText('#rulerValue', '距离 0.25')
  await click('#rulerClose')
  await waitText('#legend', 'I ')
  await locate(2000000, '250000')
  await waitText('#legend', 'I ')
  await waitText('#legend', '125')
  await waitText('#fileTitle', '2000001–4000000')
  await page.keyboard.press('n')
  await click('[data-locate-note="0"]')
  await waitText('#probe', '点号 1999999')
  await click('[data-edit-note="0"]')
  await click('#noteRemove')
  await page.waitForSelector('#sceneMeasure', { state: 'hidden' })
  await click('#closeDrawer')
  await size(360, 730)
  await locate(6000006, '750000.75')
  await waitText('#cloudStats', '7 点')
  assert.equal(await visible('#sceneMeasure'), true)
  await click('#frameButton')
  await page.fill('#goPoint', '6000007')
  await click('#go')
  await waitText('#toast', '点号范围')
  await waitText('#probe', '点号 6000006')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  assert.equal(await visible('#sceneMeasure'), false)
  await size(1440, 900)
  console.log('Offline LAZ decoding, truncated file rejection and previous point cloud retained OK')
  console.log(
    'Native NPZ, cut mapping, surface mesh, PLY faces, original-only measurement and export OK',
  )
}

async function exercisePaths(
  page,
  { click, open, content, waitText, visible, save, size, photograph },
  cut,
  mesh,
) {
  const press = k => page.keyboard.press(k)
  await open(cut, 'stamp.npz')
  await press('p')
  await waitText('#plotStats', '399 / 400')
  await page.selectOption('#axisChoice', 'column')
  await waitText('#plotStats', '239 / 240')
  await click('#rowMore')
  await waitText('#plotStats', '240 / 240')
  await page.selectOption('#axisChoice', 'segment')
  await waitText('#plotStats', '398 / 400')
  const diag = async suffix => readFile(await save('#plotExport', 'path-' + suffix + '.csv'), 'utf8')
  const csv = await diag('forward')
  const first = csv.trim().split(/\r?\n/)[1].split(',')
  assert.deepEqual(first.slice(0, 6), ['0', '1', '0', '0', '0', '0'])
  await click('#pathReverse')
  await waitText('#plotStats', '398 / 400')
  const reverse = (await diag('reverse')).trim().split(/\r?\n/)[1].split(',')
  assert.deepEqual(reverse.slice(0, 5), ['0', '1', '239', '399', '239'])
  await page.mouse.move(320, 185)
  await page.mouse.down()
  await page.mouse.move(1098, 460, { steps: 5 })
  await page.mouse.up()
  await page.waitForSelector('#plotExport:enabled')
  const drawn = await content('#plotStats')
  assert.ok(!drawn.includes('400') && drawn.includes('有效'))
  const path = await save('#plotExport', 'transect.csv')
  await press('g')
  await waitText('#cloudStats', '面')
  await page.waitForSelector('#sceneMeasure:visible')
  await waitText('#plotStats', drawn)
  await page.mouse.move(650, 780)
  await waitText('#probe', '扫描行')
  await photograph('linked-transect')
  await click('#link3d')
  await page.waitForSelector('#stage.linked')
  await waitText('#plotStats', drawn)
  assert.ok((await visible('#canvasA')) && (await visible('#sceneCanvas')) && (await visible('#chart')))
  await page.mouse.move(780, 772)
  await waitText('#probe', '扫描行')
  await photograph('linked-three')
  await size(390, 844)
  await size(1440, 900)
  await press('l')
  assert.ok(!(await visible('#canvasA')))
  assert.ok(await visible('#sceneCanvas'))
  await click('[data-view="height"]')
  await click('#ruler')
  await waitText('#plotStats', drawn)
  await page.mouse.click(320, 735)
  await page.mouse.click(870, 735)
  await waitText('#rulerValue', '投影差')
  const value = await content('#rulerValue')
  await size(390, 844)
  await size(1440, 900)
  await open(path, 'transect.csv')
  await waitText('#plotStats', drawn)
  assert.ok(await visible('#graph'))
  assert.ok(!(await visible('#stage')))
  const saved = await diag('reloaded')
  assert.equal(saved, await readFile(path, 'utf8'))
  assert.ok(value.includes('px'))
  await open(mesh, 'stamp.ply')
  await waitText('#cloudStats', '面')
  await press('p')
  await waitText('#plotStats', '798 段')
  assert.ok(await visible('#sceneMeasure'))
  await page.selectOption('#sliceAxis', '0')
  await waitText('#plotStats', '478 段')
  const rows = await readFile(await save('#plotExport', 'triangles.csv'), 'utf8')
  assert.match(rows, /mesh_intersection,X,199.5,0/)
  assert.equal(rows.trim().split('\n').length, 957)
  await press('Escape')
  await press('g')
  await waitText('#cloudStats', '95,919 点')
  await press('p')
  await waitText('#plotStats', '959 点')
  await page.fill('#sliceWidth', '12')
  await page.locator('#sliceWidth').press('Tab')
  await page.waitForSelector('#plotExport:enabled')
  assert.ok(!(await content('#plotStats')).includes('959 点'))
  await size(390, 844)
  await size(1440, 900)
  await click('#ruler')
  assert.ok(!(await visible('#graph')))
  await click('#rulerClose')
  await click('[data-menu=openMenu]:visible')
  await click('[data-open=reference]')
  await page.waitForSelector('#panels[aria-busy=false]')
  await press('l')
  await page.waitForSelector('#stage.linked #scene[aria-busy=false]')
  await waitText('#plotStats', '有效')
  await press('g')
  await waitText('#cloudStats', '面')
  await page.selectOption('#axisChoice', 'segment')
  await page.mouse.move(165, 258)
  await page.mouse.down()
  await page.mouse.move(617, 430, { steps: 6 })
  await page.mouse.up()
  await page.waitForSelector('#plotExport:enabled')
  await page.mouse.move(740, 748)
  await waitText('#probe', '扫描行')
  await photograph('joint-reference')
  await click('[data-menu=saveMenu]')
  await save('#saveImage', 'joint-reference.png')
  const total = await content('#cloudStats')
  await page.mouse.move(444, 260)
  await page.mouse.wheel(0, -420)
  await page.waitForTimeout(350)
  await page.waitForSelector('#scene[aria-busy=false]')
  await waitText('#probe', '灰度')
  assert.notEqual(await content('#cloudStats'), total)
  await press('Escape')
  assert.ok(!(await visible('#graph')))
  assert.ok(!(await visible('#canvasA')))
  console.log(
    'Linked sections, reversible transects, projected measurement, slab and mesh intersections OK',
  )
}
