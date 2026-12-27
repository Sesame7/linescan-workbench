import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { cloudSample, fixturePoints } from '../scripts/cloud-sample.mjs'
import { PlaneMoments } from '../app/geometry.ts'
import { Camera, layout } from '../app/camera.ts'
import { ply } from '../app/points.ts'

export async function exerciseRegister(
  page,
  { open, click, visible, waitText, save, size, photograph, settle },
) {
  await size(1440, 900)
  await open(
    {
      name: 'cloud-scenes.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(await cloudSample())),
    },
    'A-scan.ply',
  )
  await page.keyboard.press('d')
  const rendered = async selector => {
    await page.waitForSelector(selector)
    await settle()
    const ok = await page.locator(selector).evaluate(c => {
      if (c.clientWidth < 120 || c.clientHeight < 100 || c.width < 120 || c.height < 100) return false
      const sample = document.createElement('canvas')
      sample.width = 80
      sample.height = 80
      const ctx = sample.getContext('2d')
      ctx.drawImage(c, 0, 0, 80, 80)
      return ctx.getImageData(0, 0, 80, 80).data.some((n, i) => i % 4 === 3 && n > 0)
    })
    assert.ok(ok, selector + ' must show a point cloud')
  }
  const left = '#regA .pairSurface',
    right = '#regB .pairSurface'
  await rendered(left)
  await rendered(right)
  await page.selectOption('#regMethod', 'anchors')
  await click('#regRun')
  await waitText('#regError', '3 至')
  const { source, master, controls } = fixturePoints()
  const pick = async face => {
    for (const [view, xyz] of [
      [left, source],
      [right, master],
    ]) {
      const { width: w, height: h } = await page.locator(view).boundingBox()
      const camera = new Camera(layout({ xyz }, { kind: 'points' }, {}).vertices)
      if (face) {
        const moments = new PlaneMoments()
        for (let j = 0; j < xyz.length; j += 3) moments.add(xyz[j], xyz[j + 1], xyz[j + 2])
        camera.face(moments.solve().normal)
        await click((view === left ? '#regA' : '#regB') + ' .pairTop')
        await settle()
      }
      const pose = camera.pose(w, h)
      for (const k of controls) await page.locator(view).click({ position: camera.project(k, pose) })
    }
  }
  await pick(false)
  await waitText('#regPairs', '已选 4 对')
  await photograph('registration-pairs')
  await click('#regUndoA')
  await waitText('#regPairs', '当前 3')
  await click('#regRun')
  await waitText('#regError', '数量不同')
  await click('#regUndoB')
  await click('#regTune')
  await click('#regRefine')
  await click('#regRun')
  await waitText('#regStatus', '需复核')
  await waitText('#regStatus', '未收敛')
  await click('#regEdit')
  await click('#regClear')
  await pick(true)
  await photograph('registration-faced')
  await click('#regRun')
  await waitText('#regStatus', '未设限')
  await click('#regDetails')
  await waitText('#regSummary', '对应点残差')
  await click('[data-control="0"]')
  await waitText('#regProbe', '对应点 1')
  await click('#regEdit')
  await page.selectOption('#regMethod', 'auto')
  await page.fill('#regScale', '1')
  await page.fill('#regTolerance', '0.2')
  await page.fill('#regCoverage', '99.5')
  await size(360, 720)
  await rendered(left)
  await rendered(right)
  await size(1440, 900)
  await click('#regRun')
  await click('#regCancel')
  await page.waitForSelector('#regBusy', { state: 'hidden' })
  await click('#regRun')
  await waitText('#regStats', '98.622%')
  await waitText('#regStatus', '超限')
  await rendered('#regOutput .pairSurface')
  await photograph('registration')
  await click('[data-direction=overlay]')
  assert.ok(await page.locator('#regPLY').isDisabled())
  await click('[data-direction=reference]')
  await click('#regWorst')
  await waitText('#regProbe', '7 mm')
  await size(360, 720)
  await photograph('registration-mobile')
  await size(1440, 900)
  const exportFile = async (type, name) => {
    await page.selectOption('#regFormat', type)
    return save('#regDownload', name)
  }
  const csv = await readFile(await exportFile('csv', 'register.csv'), 'utf8')
  assert.match(csv, /reference_to_current/)
  const file = await readFile(await exportFile('ply', 'differences.ply'))
  assert.deepEqual(
    ply(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)).xyz,
    master,
  )
  const recipe = await exportFile('plan', 'registered.lsw.json')
  const action = async file => JSON.parse(await readFile(file, 'utf8')).action
  assert.deepEqual(await action(recipe), await action('docs/plans/fixture.lsw.json'))
  await click('#regClose')
  assert.equal(await visible('#registerDialog'), false)
  await page.setInputFiles('#planFile', recipe)
  await waitText('#planSummary', 'B-master.ply')
  await click('#planApply')
  await waitText('#regStats', '98.622%')
  await click('#regBatch')
  await waitText('#batchItems', '点云差异')
  await click('#batchRun')
  await waitText('#batchGroups', 'C-repeat.ply')
  await waitText('#batchGroups', '基准件')
  await waitText('#batchGroups', '正常')
  await click('#batchClose')
  console.log(
    'Two cloud viewports, paired points, ICP, differences, PLY export, plan replay and batch OK',
  )
}
