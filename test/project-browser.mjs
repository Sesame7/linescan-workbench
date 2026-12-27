import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { pgm } from './helpers.mjs'
import { projectSample } from '../scripts/project-sample.mjs'
import { unzipSync, zipSync, strFromU8 } from 'fflate'

export async function exerciseProject(
  page,
  { click, open, content, visible, waitText, size, save, photograph, settle, loaded },
) {
  const press = k => page.keyboard.press(k)
  const file = (name, data) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(data),
  })
  const choose = files => page.locator('#fileDialog').setInputFiles(files)
  const ready = async () => {
    await page.waitForSelector('#projectDialog', { state: 'hidden' })
    await page.waitForSelector('#loading', { state: 'hidden' })
    await loaded()
    await settle()
  }
  async function sample(k) {
    await click('#openCompact .arrow')
    await click('#openMenu [data-open=' + k + ']')
    await loaded()
    await page.waitForSelector('#panels[aria-busy=false]')
    await settle()
  }
  async function points(selector, xy) {
    const b = await page.locator(selector).boundingBox()
    for (const [x, y] of xy) await page.mouse.click(b.x + b.width * x, b.y + b.height * y)
    await settle()
  }
  const checkpoint = async (name, photo = false) => {
    await press('Control+s')
    await page.waitForSelector('#projectAccept')
    if (photo) await photograph('project')
    const path = await save('#projectAccept', name + '.lsw-project.json')
    await ready()
    const data = await readFile(path, 'utf8')
    assert.ok(!data.includes(process.cwd()))
    const q = JSON.parse(data)
    assert.match(q.digest, /^[a-f0-9]{64}$/)
    return { path, q }
  }
  const restore = async files => {
    await choose(files)
    await click('#projectAccept')
    await ready()
  }
  await size(1440, 900)
  const name = 'project-data.pgm'
  const img = file(
    name,
    pgm(384, 320, (x, y) => (x + 7 * y) % 251),
  )
  await open([img, file('z-extra.pgm', pgm(14, 10)), file('readme.txt', 'not attached')], name)
  await press('r')
  await waitText('#plotStats', '均值')
  const data = await content('#plotStats')
  await press('n')
  await click('#noteAdd')
  await page.fill('#noteLabel', '工程复查')
  await click('#noteCommit')
  await waitText('#noteItems', '工程复查')
  await click('#closeDrawer')
  const a = await checkpoint('crop')
  assert.equal(a.q.notes.length, 1)
  assert.equal(a.q.plot.kind, 'region')
  await press('Control+s')
  await page.waitForSelector('#packSources')
  assert.equal(await page.isChecked('#packSources'), false)
  await page.check('#packSources')
  await click('#packChoices summary')
  await waitText('#packCount', '1 / 2')
  await page.waitForSelector('#packOptions [data-target]')
  assert.equal(await page.locator('#packOptions [data-target]:checked:disabled').count(), 1)
  await click('#packOptions [data-target]:enabled')
  await waitText('#packCount', '2 / 2')
  await click('#packOptions [data-target]:enabled')
  await size(320, 710)
  await size(1440, 900)
  await photograph('project-packed')
  const packed = await save('#projectAccept', 'crop.lsw-project.zip')
  await ready()
  const contents = unzipSync(await readFile(packed))
  assert.deepEqual(Object.keys(contents).sort(), [
    'data/' + name,
    'manifest.json',
    'project.lsw-project.json',
  ])
  assert.deepEqual(Buffer.from(contents['data/' + name]), img.buffer)
  assert.equal(JSON.parse(strFromU8(contents['project.lsw-project.json'])).digest, a.q.digest)
  const encoded = q => file('test.lsw-project.json', JSON.stringify(q))
  await sample('strip')
  contents['data/' + name][80] ^= 1
  await choose(file('changed.lsw-project.zip', zipSync(contents)))
  await waitText('#toast', '工程包校验失败')
  await waitText('#fileTitle', '偏差件')
  await restore(packed)
  await waitText('#plotStats', '均值')
  assert.equal(await content('#plotStats'), data)
  await waitText('#fileTitle', name)
  await sample('strip')
  // An equal-length, same-named image has different content at the very end.
  const other = file(name, img.buffer)
  other.buffer[other.buffer.length - 1] ^= 1
  await restore([encoded(a.q), other])
  await waitText('#toast', '数据内容不一致')
  await waitText('#fileTitle', '偏差件')
  const invalid = structuredClone(a.q)
  invalid.plot.box.right = 999999
  await restore([img, encoded(invalid)])
  await waitText('#toast', '选区超出')
  await waitText('#fileTitle', '偏差件')
  await choose(a.path)
  await waitText('#projectTitle', '选择对应的原始数据')
  const [dialog] = await Promise.all([page.waitForEvent('filechooser'), click('#projectAccept')])
  await dialog.setFiles(img)
  await ready()
  await waitText('#plotStats', '均值')
  assert.equal(await content('#plotStats'), data)
  await press('n')
  assert.equal((await content('#noteItems')).split('工程复查').length - 1, 1)
  await click('#closeDrawer')
  await restore(a.path)
  await waitText('#plotStats', '均值')
  await sample('strip')
  await press('a')
  await page.waitForSelector('#batchSave')
  await click('#batchClose')
  await click('#ruler')
  await points('#canvasA', [
    [0.36, 0.46],
    [0.54, 0.48],
  ])
  await waitText('#rulerValue', 'mm')
  const reading = await content('#rulerValue')
  const b = await checkpoint('distance', true)
  assert.equal(b.q.batch.tasks.length, 3)
  assert.equal(b.q.notes.length, 0)
  assert.equal(b.q.ruler.pins.length, 2)
  await click('#rulerClose')
  await restore(b.path)
  await page.waitForSelector('#rulerValue')
  assert.equal(await content('#rulerValue'), reading)
  await sample('reference')
  await click('#ruler')
  await page.selectOption('#rulerTool', 'plane')
  await points('#canvasB', [
    [0.43, 0.39],
    [0.61, 0.54],
  ])
  await waitText('#rulerValue', '残差峰谷')
  await click('#rulerValue')
  await click('#flatRule summary')
  await page.fill('#zoneLimit', '2')
  await click('#flatForm .solid')
  await click('#closeDrawer')
  await waitText('#rulerValue', '超限')
  const flat = await checkpoint('flatness')
  assert.equal(flat.q.plan.action.kind, 'flatness')
  assert.equal(flat.q.ruler, undefined)
  await restore(flat.path)
  await waitText('#rulerValue', '超限')
  await click('#rulerClose')
  await click('#fit')
  await click('#ruler')
  await page.selectOption('#rulerTool', 'step')
  await waitText('#plotStats', '416 / 416')
  const chart = await page.locator('#chart').boundingBox()
  for (const col of [55, 74, 130, 148])
    await page.mouse.click(chart.x + 47 + ((chart.width - 74) * col) / 415, chart.y + chart.height / 2)
  await waitText('#rulerValue', '台阶 ΔZ')
  const step = await content('#rulerValue')
  const c = await checkpoint('step')
  assert.equal(c.q.ruler.pins.length, 4)
  await restore(c.path)
  await page.waitForSelector('#rulerValue')
  assert.equal(await content('#rulerValue'), step)
  await sample('demo')
  await click('[data-view=cloud]')
  await page.waitForSelector('#scene[aria-busy=false] #cloudStats:not([hidden])')
  await click('#ruler')
  await points('#sceneCanvas', [
    [0.44, 0.45],
    [0.56, 0.49],
  ])
  await page.waitForSelector('#rulerValue')
  const distance = await content('#rulerValue')
  await click('[data-camera=front]')
  await click('#zoomIn')
  const d = await checkpoint('3d')
  assert.equal(d.q.scene.camera.view, 'front')
  assert.equal(d.q.ruler.pins.length, 2)
  await restore(d.path)
  await page.waitForSelector('#rulerValue')
  assert.equal(await content('#rulerValue'), distance)
  const e = await checkpoint('3d-roundtrip')
  assert.deepEqual(e.q.scene, d.q.scene)
  assert.deepEqual(e.q.ruler, d.q.ruler)
  await sample('reference')
  await press('q')
  await waitText('#reviewFilter', '待复核 · 9')
  const review = await checkpoint('quality')
  assert.equal(review.q.plan.action.kind, 'inspection')
  await size(390, 844)
  await choose(review.path)
  await page.waitForSelector('#projectAccept')
  assert.ok(await visible('#projectAccept'))
  await click('#projectAccept')
  await ready()
  await waitText('#reviewFilter', '待复核 · 9')
  await size(1440, 900)
  await click('#reviewClose')
  await restore(file('panel.lsw-project.zip', await (await projectSample()).arrayBuffer()))
  await waitText('#fileTitle', '02-shift')
  await waitText('#sOver', '82 行')
  await press('a')
  assert.equal(await page.locator('#batchItems input').count(), 3)
  await click('#batchRun')
  await waitText('#batchGroups', '73 行无法测量')
  await click('[data-check="1-1"]')
  await waitText('#sOver', '71 行')
  await click('#seriesClose')
  await open(
    Array.from('abcdefgh', k => file('sensor-' + k + '.pgm', pgm(32, 20))),
    'sensor-a.pgm',
  )
  await press('Control+s')
  await page.check('#packSources')
  await click('#packChoices summary')
  await waitText('#packCount', '1 / 8')
  await page.fill('#packSearch', 'sensor-b')
  await click('#packAll')
  await waitText('#packCount', '2 / 8')
  await page.fill('#packSearch', '')
  await click('#packAll')
  await waitText('#packCount', '8 / 8')
  await click('#packNone')
  await waitText('#packCount', '1 / 8')
  assert.equal(await page.locator('#packOptions input:checked:disabled').count(), 1)
  await click('#projectCancel')
  await ready()
  console.log(
    'Portable project with selected originals, saved plan, three-group suite and modified bytes OK',
  )
  console.log(
    'Project restore, linked originals, failed verification rollback, deduplication, plans, camera and 2D/3D/profile rulers OK',
  )
}
