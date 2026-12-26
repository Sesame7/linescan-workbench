import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

export async function exerciseStandard(
  page,
  { click, visible, waitText, size, save, photograph, settle },
) {
  await size(1440, 900)
  if (await visible('#trySample')) await click('#trySample')
  else {
    await click('[data-menu=openMenu]:visible')
    await click('[data-open=demo]:visible')
  }
  await waitText('#fileTitle', '转向架')
  await page.waitForSelector('#loading', { state: 'hidden' })
  await page.waitForSelector('#panels[aria-busy=false]')
  await page.keyboard.press('m')
  await settle()
  const b = await page.locator('#canvasA').boundingBox()
  const pt = async (x, y) => page.mouse.click(b.x + b.width * x, b.y + b.height * y)
  const modal = async () => {
    await click('#rulerScale')
    await click('#standardOpen')
  }
  const append = async (k, len, mm, check = false) => {
    await page.selectOption('#stdAxis', k)
    await page.fill('#stdSpan', String(len))
    await page.fill('#stdMM', String(mm))
    await click(check ? '#stdCheck' : '#stdAdd')
  }
  await pt(0.4, 0.5)
  await pt(0.6, 0.5)
  await waitText('#rulerValue', '570 px')
  await modal()
  assert.equal(await page.inputValue('#stdAxis'), 'pitch')
  assert.equal(await page.inputValue('#stdSpan'), '570')
  await page.fill('#stdMM', '57')
  await click('#stdAdd')
  await click('#stdApply')
  await waitText('#rulerValue', '57 mm')
  await pt(0.4, 0.3)
  await pt(0.6, 0.7)
  await modal()
  assert.equal(await page.inputValue('#stdAxis'), 'distance')
  await click('[data-std-remove="0"]')
  await page.fill('#stdMM', '80')
  await click('#stdAdd')
  await waitText('#stdNotice', '无法区分')
  assert.ok(await page.isDisabled('#stdApply'))
  await click('[data-std-remove="0"]')
  await page.fill('#stdName', '双向试验')
  await append('column', 200, 40)
  await append('pitch', 570, 57)
  await append('pitch', 300, 29.98)
  await append('column', 180, 36.03, true)
  await append('pitch', 600, 60, true)
  await page.locator('#stdTol').pressSequentially('0.02')
  await waitText('#stdStatus', '1 项复核超限')
  await waitText('#stdChecks', '0.03 mm')
  await size(360, 740)
  for (const q of ['#standardDialog', '#stdList', '.stdFoot']) {
    assert.ok(
      await page.locator(q).evaluate(el => el.scrollWidth <= el.clientWidth + 1),
      q + ' should fit',
    )
  }
  await size(1440, 900)
  await photograph('standards')
  const path = await save('#stdSave', 'scale.lsw-cal.json')
  const { scale, book } = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(book.tolerance, 0.02)
  assert.equal(scale.column, 0.2)
  assert.ok(Math.abs(scale.pitch - 0.09998554) < 1e-8)
  await click('[data-std-role="3"]')
  await waitText('#stdStatus', '1 项复核通过')
  await click('#stdKeep')
  assert.equal(await visible('#drawer'), false)
  await modal()
  await page.setInputFiles('#stdFile', path)
  await waitText('#stdStatus', '1 项复核超限')
  await page.fill('#stdTol', '.05')
  await waitText('#stdStatus', '2 项复核通过')
  await click('#stdApply')
  await click('#rulerScale')
  assert.equal(await page.inputValue('#scale-column'), '0.2')
  await click('#standardOpen')
  await page.setInputFiles('#stdFile', {
    name: 'unknown.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  })
  await waitText('#stdNotice', '不兼容')
  await click('#stdClose')
  await click('#standardOpen')
  await page.keyboard.press('Escape')
  assert.equal(await visible('#standardDialog'), false)
  assert.ok(await visible('#scaleRemove'))
  await click('#scaleRemove')
  await click('#rulerClose')
  await page.setInputFiles('#fileDialog', path)
  await waitText('#stdStatus', '1 项复核超限')
  await click('#stdApply')
  await page.keyboard.press('m')
  await click('#rulerScale')
  assert.equal(await page.inputValue('#scale-column'), '0.2')
  await click('#closeDrawer')
  await click('#rulerClose')
  console.log('Independent calibration, singular references, check errors and portable scales OK')
}
