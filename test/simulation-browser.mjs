import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'

export async function exerciseSimulation(
  page,
  { builtIn, click, save, waitText, size, settle, photograph },
) {
  const ready = async title => {
    await waitText('#fileTitle', title)
    await page.waitForSelector('#panels[aria-busy=false]')
    await settle()
  }
  const configure = async () => {
    await click('#export')
    await click('#saveSimulation')
    await page.waitForSelector('#simKind')
  }
  const load = async file => page.setInputFiles('#simFile', file)
  const val = q => page.locator('#' + q).inputValue()
  await size(1440, 900)
  await builtIn('strip')
  await ready('03 偏差件')
  await configure()
  await page.selectOption('#simKind', 'relief')
  await page.fill('#simAmount', '-8')
  await page.fill('#simRowFrom', '350')
  await page.fill('#simRowTo', '369')
  await page.fill('#simColFrom', '110')
  await page.fill('#simColTo', '129')
  await click('#simDevice summary')
  await page.fill('#simPeriod', '225')
  await size(360, 740)
  assert.ok(await page.locator('#simulationDialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await size(1440, 900)
  await photograph('simulation')
  const zip = unzipSync(await readFile(await save('#simDownload', 'mock-scan.zip')))
  const truth = JSON.parse(strFromU8(zip['truth.json']))
  assert.equal(truth.nominal.period_us, 225)
  assert.equal(truth.events[0].changed_height, 400)
  assert.equal(truth.events[0].changed_image, 0)
  await ready('03 偏差件')
  await configure()
  await load({ name: 'bad.json', buffer: Buffer.from('[]'), mimeType: 'application/json' })
  await waitText('#simStatus', '模拟参数无效')
  await load({
    name: 'scenario.lsw-sim.json',
    buffer: Buffer.from(zip['scenario.lsw-sim.json']),
    mimeType: 'application/json',
  })
  await waitText('#simStatus', '局部高差')
  assert.equal(await val('simPeriod'), '225')
  assert.ok(await page.locator('#simPeriod').isDisabled())
  await page.selectOption('#simKind', 'mixed')
  assert.ok(await page.locator('#simPeriod').isEnabled())
  await click('#simOpen')
  await ready('02-faults.lsw.jsonl')
  await page.keyboard.press('i')
  await waitText('#drawer', '模拟异常')
  await page.keyboard.press('Escape')
  await page.keyboard.press('a')
  assert.equal(await page.locator('#batchItems input').count(), 2)
  await click('#batchRun')
  await waitText('#batchGroups', '01-control.lsw.jsonl')
  await waitText('#batchGroups', '38 行缺记录')
  await waitText('#batchGroups', '225 µs')
  await waitText('#batchGroups', '缺行')
  await waitText('[data-filter=over]', '1')
  await click('[data-check="1-1"]')
  await waitText('#findingList [aria-pressed=true]', '缺行')
  await page.keyboard.press('Escape')
  console.log('Simulated crop, saved settings, paired playback and automatic checks on both groups OK')
}
