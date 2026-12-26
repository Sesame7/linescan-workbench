import { zipSync } from 'fflate'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { flatSample } from '../scripts/flat-sample.mjs'

export async function exerciseFlat(
  page,
  { click, open, visible, waitText, size, save, photograph, settle },
) {
  await size(1440, 900)
  const samples = flatSample()
  await open(
    { name: 'flat-field.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(samples)) },
    'A-part.pgm',
  )
  await page.keyboard.press('c')
  await click('#syncFlat')
  assert.equal(await page.inputValue('#flatLight'), '3')
  assert.equal(await page.inputValue('#flatDark'), '1')
  await click('#flatRun')
  await waitText('#syncBody', '1,021 / 1,024')
  await waitText('#syncBody', '16.0571 → 5.8167')
  await page.waitForSelector('#panels[aria-busy=false]')
  await settle()
  const r = await page.locator('#canvasA').boundingBox()
  const hover = async () => {
    await page.mouse.move(r.x + r.width * 0.45, r.y + r.height * 0.5)
    await waitText('#probe', '灰度')
  }
  await hover()
  await waitText('#probe', '校正')
  await photograph('flat-field')
  await click('[data-flat=raw]')
  await hover()
  assert.ok(!(await page.innerText('#probe')).includes('校正'))
  await click('#flatNext')
  await waitText('#flatNext', '列 5')
  const csv = await readFile(await save('#syncExport', 'flat.csv'), 'utf8')
  assert.equal(csv.trim().split(/\r?\n/).length, 1025)
  assert.match(csv, /901,响应偏低,/)
  const file = await save('#flatSave', 'sample.lsw-flat.json')
  const output = await save('#flatNPZ', 'flat.npz')
  await click('#syncClose')
  await open(output, 'flat.npz')
  await page.waitForSelector('#panels[aria-busy=false]')
  await hover()
  await waitText('#probe', '原灰度')
  await waitText('#probe', '校正')
  await page.keyboard.press('c')
  assert.ok(!(await visible('#syncFlat')))
  await click('#syncClose')
  await open(
    {
      name: 'Uniform.pgm',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(samples['Uniform.pgm']),
    },
    'Uniform.pgm',
  )
  await page.keyboard.press('c')
  await click('#syncFlat')
  await page.setInputFiles('#flatFile', file)
  await waitText('#syncBody', '14.2582 → 0.3818')
  await click('#cEdit')
  await click('#flatClear')
  await size(375, 780)
  await click('#flatBand summary')
  await size(1440, 900)
  await click('#syncClose')
  console.log(
    'Flat-field calibration, raw and adjusted probes, independent frame, saved column gains and NPZ roundtrip OK',
  )
}
