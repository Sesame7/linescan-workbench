import { strict as assert } from 'node:assert'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { encode, decode } from 'fast-png'
import { zipSync } from 'fflate'
import { pgm, tiff } from './helpers.mjs'
import { ply } from '../app/points.ts'
import { stack } from './tiff-fixture.mjs'

export async function exerciseViewer(
  page,
  { work, shot, click, content, settle, loaded, open, save, size, info, waitText, visible },
) {
  const sequence = resolve(work, 'data/scan')
  await mkdir(sequence, { recursive: true })
  for (const i of [1, 2, 4]) {
    await writeFile(
      resolve(sequence, `scan_${i}.pgm`),
      pgm(48, 32, (x, y) => i * 21 + ((x + y) % 40)),
    )
    await writeFile(
      resolve(sequence, `scan_${i}_R.tif`),
      new Uint8Array(
        tiff({
          width: 48,
          height: 32,
          values: Array.from({ length: 48 * 32 }, (_, k) => 100 * i + (k % 17)),
        }),
      ),
    )
    await writeFile(
      resolve(sequence, `scan_${i}_X.tif`),
      new Uint8Array(
        tiff({
          width: 48,
          height: 32,
          values: Array.from({ length: 48 * 32 }, (_, k) => (k % 48) - 23),
        }),
      ),
    )
  }
  await writeFile(resolve(sequence, 'radar-in.txt'), '123')
  await shot('start')
  assert.equal(await visible('#workspace'), false)
  assert.equal(await visible('#openFirst'), true)
  assert.equal(await visible('#tools'), false)
  await click('#info')
  assert.ok(await visible('#drawer'))
  await click('#drawer details:last-child summary')
  await waitText('#drawer pre', 'Copyright (c) 2026 Sesame7')
  await waitText('#drawer pre', '第三方代码')
  assert.ok(await page.locator('#drawerBody').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.keyboard.press('Escape')
  await click('#trySample')
  await loaded()
  await waitText('#fileTitle', '示例')
  await page.waitForFunction(() => document.querySelector('#canvasA').width >= 1000)
  await page.waitForTimeout(400)
  assert.ok(await visible('#canvasB'))
  await shot('demo')
  await page.keyboard.press('k')
  await waitText('#contextTools', '采集校对')
  assert.doesNotMatch(await content('#contextTools'), /激光线/)
  await page.keyboard.press('ArrowUp')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'batchOpen')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'batchOpen')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#sync')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#sync', { state: 'hidden' })
  await size(320, 710)
  assert.equal(await visible('#info'), false)
  await click('#tools')
  await click('#toolsInfo')
  assert.ok(await visible('#drawer'))
  await click('#closeDrawer')
  await size(1366, 900)
  const before = await content('#actual')
  await page.mouse.move(526, 265)
  await page.mouse.wheel(0, -250)
  await settle()
  assert.notEqual(await content('#actual'), before)
  await click('#fit')
  await click('#togglePlot')
  await waitText('#plotStats', '有效')
  assert.ok(await visible('#graph'))
  await click('#rowMore')
  await waitText('#plotStats', '有效')
  const file = await save('#plotExport', 'section.csv')
  assert.equal((await readFile(file, 'utf8')).trim().split(/\r?\n/).length, 721)
  await click('#analyze')
  await page.mouse.move(430, 150)
  await page.mouse.down()
  await page.mouse.move(875, 252, { steps: 8 })
  await page.mouse.up()
  await waitText('#plotStats', '均值')
  assert.ok((await readFile(await save('#plotExport', 'roi.csv'), 'utf8')).includes('first_scan_line'))
  await page.selectOption('#source', 'coverage')
  await waitText('#plotStats', '低于阈值')
  await page.fill('#coverageMin', '100')
  await page.press('#coverageMin', 'Enter')
  await waitText('#plotStats', '最长')
  await click('#toLow')
  await waitText('#probe', '列')
  assert.match(
    await readFile(await save('#plotExport', 'coverage.csv'), 'utf8'),
    /coverage_percent,limit_percent,review/,
  )
  await click('#export')
  const withCurve = decode(await readFile(await save('#saveImage', 'with-curve.png')))
  assert.ok(withCurve.height > 790)
  assert.ok(withCurve.data.at(-3) > 220)
  await size(320, 710)
  await size(1366, 900)
  await click('#plotClose')
  await click('[data-view=cloud]')
  await page.waitForFunction(
    () =>
      !document.querySelector('#cloudStats').hidden &&
      document.querySelector('#cloudStats').textContent.includes('点'),
  )
  await settle()
  await shot('cloud')
  console.log(
    'Cloud backend:',
    await page
      .locator('#sceneCanvas')
      .evaluate(canvas => (canvas.getContext('webgl2') ? 'WebGL 2' : 'Canvas 2D')),
  )
  assert.ok(await visible('#warning'))
  await click('#display')
  await click('#useRGB')
  assert.equal(await visible('#legend'), false)
  assert.ok(await visible('[data-param="image.gamma"]'))
  await click('#useRGB')
  await click('#closeDrawer')
  assert.ok(await visible('#legend'))
  for (const preset of ['front', 'top', 'angle']) {
    await click('[data-camera=' + preset + ']')
    await settle()
    assert.equal(await page.locator('[data-camera=' + preset + ']').getAttribute('aria-pressed'), 'true')
  }
  await page.mouse.move(690, 427)
  await page.mouse.down()
  await page.mouse.move(787, 342, { steps: 6 })
  await page.mouse.up()
  await click('#fit')
  await click('#export')
  const cloudFile = await save('#saveCloud', 'cloud.ply')
  const exported = ply(new Uint8Array(await readFile(cloudFile)).buffer)
  assert.ok(exported.xyz.length > 30000)
  assert.equal(exported.xyz.length / 3, Number((await content('#cloudStats')).replace(/\D/g, '')))
  await click('[data-view=compare]')
  await click('#display')
  await page.locator('[data-param=floor]').fill('2000')
  await page.keyboard.press('Enter')
  assert.ok(await visible('#formError'))
  await page.locator('[data-param=ceiling]').fill('3000')
  await page.keyboard.press('Enter')
  assert.equal(await visible('#formError'), false)
  await click('#togglePlot')
  await waitText('#plotError', '没有有效值')
  await click('#plotClose')
  if (!(await visible('#drawer'))) await click('#display')
  await click('#resetOptions')
  await click('#closeDrawer')
  await click('#export')
  const pngFile = await save('#saveImage', 'view.png')
  const shotData = decode(await readFile(pngFile))
  assert.ok(shotData.width > 1200 && shotData.data.some((v, i) => i % 4 === 0 && v > 120))
  console.log('Offline demo, zoom, linked panels, section, region and cloud exports OK')
  await open(file, 'section.csv')
  await waitText('#plotStats', '720')
  assert.match(await content('#plotTools'), /R · 帧 1 行/)
  const reopened = await save('#plotExport', 'reopened.csv')
  assert.deepEqual(await readFile(reopened), await readFile(file))

  await open(cloudFile, 'cloud.ply')
  assert.ok(await visible('#scene'))
  await page.waitForFunction(() => !document.querySelector('#working:not([hidden])'))
  await click('#display')
  assert.ok(await visible('#useRGB'))
  await click('#useRGB')
  await click('#closeDrawer')
  await open(sequence, 'scan', '#directoryDialog')
  assert.ok((await content('#issues')).includes('缺少'))
  await click('#issues')
  assert.match(await content('#missingFrame'), /第 3 帧/)
  await click('#inventory summary')
  assert.equal(await page.isChecked('#inventoryVerify'), false)
  await page.check('#inventoryVerify')
  const verified = await readFile(await save('#inventoryExport', 'inventory.csv'), 'utf8')
  assert.equal(verified.match(/^read,/gm).length, 9)
  assert.match(verified, /missing,missing_frames,,1,scan,frame,3,3,/)
  assert.match(verified, /skipped,metadata,.*radar-in.txt/)
  assert.match(await content('#inventoryResult'), /已核读 9 · 缺失项 1 · 已略过 1/)
  await click('#inventory summary')
  await click('#locateMissing')
  await waitText('#probe', '帧 3')
  await click('#frameButton')
  for (const [id, value, problem] of [
    ['goFrame', '5', '原始帧范围为 1 – 4'],
    ['goRow', '', '帧内行范围为 0 – 31'],
    ['goColumn', '17.5', '列号范围为 0 – 47'],
  ]) {
    await page.fill('#' + id, value)
    await click('#go')
    await waitText('#toast', problem)
    await waitText('#probe', '帧 3')
    await page.fill('#' + id, '1')
  }
  await page.fill('#goFrame', '4')
  await page.fill('#goRow', '8')
  await page.fill('#goColumn', '12')
  await page.selectOption('#goBasis', 'line')
  assert.equal(await page.inputValue('#goLine'), '104')
  await page.press('#goLine', 'Enter')
  await waitText('#probe', '灰度 104')
  assert.match(await content('#probe'), /帧 4.*行 8.*列 12/)
  await click('#display')
  await click('#drawer details summary')
  await click('[data-param=reverse]')
  await page.fill('[data-param=offset]', '1')
  await page.keyboard.press('Enter')
  await click('#closeDrawer')
  await click('[data-view=height]')
  await page.keyboard.press('j')
  await page.fill('#goFrame', '1')
  await page.fill('#goRow', '0')
  await click('#go')
  await waitText('#toast', '所选行不在当前配对范围内')
  await page.selectOption('#goBasis', 'line')
  assert.equal(await page.inputValue('#goLine'), '')
  await page.fill('#goLine', '39')
  await page.selectOption('#goBasis', 'frame')
  assert.equal(await page.inputValue('#goFrame'), '2')
  assert.equal(await page.inputValue('#goRow'), '8')
  await page.fill('#goColumn', '0')
  await click('#go')
  await waitText('#probe', 'R 帧/行 2/8')
  assert.match(await content('#probe'), /帧 2.*行 7.*列 0/)
  await page.setViewportSize({ width: 320, height: 710 })
  assert.equal(await visible('#frameButton'), true)
  await click('#frameButton')
  await page.keyboard.press('Escape')
  for (const [width, height] of [
    [320, 710],
    [390, 844],
    [812, 375],
    [1024, 720],
    [1366, 900],
  ])
    await size(width, height)
  await click('#info')
  assert.match(await content('#drawerBody'), /缺少 1 帧/)
  await click('#closeDrawer')
  await page
    .locator('#fileDialog')
    .setInputFiles({ name: 'bad.tif', mimeType: 'image/tiff', buffer: Buffer.alloc(12) })
  await page.locator('#toast').waitFor()
  assert.ok((await content('#fileTitle')).includes('scan'))
  await click('#toast button')
  console.log('Folder, frame gap, selection, settings and non-destructive failure OK')
  await info('strip.csv', 'X,Z\n-1,0\n0,-9\n1,\n2,3.5')
  await waitText('#plotStats', '3 / 4')
  assert.equal(await visible('#stage'), false)
  await shot('profile')
  await info('array.csv', '1,2,3\n4,5,6\n7,8,9\n10,11,12')
  await click('#info')
  await page.selectOption('#layout', 'matrix')
  await page.waitForFunction(() => document.querySelector('#dimensions').textContent.includes('3 × 4'))
  await click('#togglePlot')
  await waitText('#plotStats', '3 / 3')
  await click('#plotClose')
  const png = encode({
    width: 36,
    height: 40,
    depth: 16,
    channels: 1,
    data: Uint16Array.from({ length: 1440 }, (_, i) => i * 20),
  })
  await info('range.png', png)
  await waitText('#dimensions', '16')
  await click('#togglePlot')
  await waitText('#plotStats', '36 / 36')
  await click('#plotClose')
  const raw = {
    name: 'camera.raw',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([9, 8, 7, 0, 1, 64, 2, 3, 4, 0, 0, 255, 255, 3, 4]),
  }
  await page.locator('#fileDialog').setInputFiles(raw)
  await page.locator('#rawDialog[open]').waitFor()
  await click('#rawCancel')
  assert.equal(await content('#fileTitle'), 'range.png')
  await page.locator('#fileDialog').setInputFiles(raw)
  await page.fill('#rawWidth', '2')
  await page.selectOption('#rawType', 'u2')
  await page.selectOption('#rawMode', 'height')
  assert.ok(await page.locator('#rawAccept').isDisabled())
  await click('#rawLayout')
  await page.selectOption('#rawEndian', 'be')
  await page.fill('#rawSkip', '3')
  await page.fill('#rawStride', '6')
  await waitText('#rawResult', '2 × 2')
  await click('#rawAccept')
  await waitText('#fileTitle', 'camera.raw')
  await click('#togglePlot')
  await waitText('#plotStats', '2 / 2')
  await page.fill('#rowNumber', '1')
  await page.press('#rowNumber', 'Enter')
  await waitText('#plotStats', '2 / 2')
  const rawFile = await save('#plotExport', 'raw.csv')
  assert.match(await readFile(rawFile, 'utf8'), /1,1,1,65535,1,1/)
  await click('#info')
  await click('#editRaw')
  assert.equal(await page.locator('#rawWidth').inputValue(), '2')
  await page.keyboard.press('Escape')
  await page.locator('#rawDialog').waitFor({ state: 'hidden' })
  console.log('RAW cancellation, byte order, stride, section and original row numbers OK')
  await page.setInputFiles('#fileDialog', {
    name: 'camera12.raw',
    mimeType: raw.mimeType,
    buffer: Buffer.from([0xbc, 0x3a, 0x12, 0xbc, 0x3a, 0x12]),
  })
  await page.fill('#rawWidth', '2')
  await page.selectOption('#rawType', 'y10')
  await waitText('#rawResult', '倍数')
  assert.ok(await page.isDisabled('#rawAccept'))
  await page.selectOption('#rawType', 'p12')
  await page.selectOption('#rawMode', 'height')
  await waitText('#rawSample', '291 – 2748')
  assert.ok(await visible('#rawPreview'))
  await click('#rawLayout')
  assert.equal(await visible('#rawEndian'), false)
  await click('#rawAccept')
  await waitText('#fileTitle', 'camera12.raw')
  await click('#togglePlot')
  await waitText('#plotStats', '2 / 2')
  const packedCSV = await readFile(await save('#plotExport', 'mono12p.csv'), 'utf8')
  assert.match(packedCSV, /,0,2748,1,/)
  assert.match(packedCSV, /,1,291,1,/)
  await click('#plotClose')
  console.log('Packed monochrome RAW preview, bit grouping and native CSV OK')
  await info('stack.tiff', stack({ big: true, compression: 8, little: false, width: 40, height: 20 }))
  await click('#info')
  await waitText('#drawerBody', 'TIFF 页数')
  await click('details:has(#frameList) summary')
  await click('#frameList [data-frame="3"]')
  await page.waitForFunction(
    () =>
      !document.querySelector('#frameButton').hidden &&
      !document.querySelector('#jumpRange').textContent,
  )
  await click('#frameButton')
  assert.equal(await page.locator('#goFrame').count(), 0)
  await page.fill('#goRow', '0')
  await page.fill('#goColumn', '0')
  await page.press('#goColumn', 'Enter')
  await waitText('#probe', '1999.5')
  await click('#togglePlot')
  await page.fill('#rowNumber', '0')
  await page.press('#rowNumber', 'Enter')
  await waitText('#plotStats', '40 / 40')
  const pageCSV = await readFile(await save('#plotExport', 'tiff-page.csv'), 'utf8')
  assert.match(pageCSV, /3,0,0,1999\.5,1,0/)
  await click('#plotClose')
  console.log('Offline multi-page BigTIFF page selection, Deflate and original page row export OK')
  const zip = zipSync({
    'p/<a>.csv': new TextEncoder().encode('x,y,z\n10,11,12\n13,14,15'),
    'extra.cfg': new Uint8Array([1, 2]),
  })
  await open({ name: 'cloud.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) }, '<a>.csv')
  await waitText('#cloudStats', '2 点')
  assert.equal(await page.locator('#fileTitle a').count(), 0)
  await click('#openCompact .arrow')
  await click('#unload')
  assert.ok(await visible('#openFirst'))
  await page.evaluate(() => {
    const data = new DataTransfer()
    data.items.add(new File(['X,Z\n1,5\n2,9'], 'dropped.csv'))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true, bubbles: true }))
  })
  await loaded()
  await waitText('#plotStats', '2 / 2')
  await size(360, 720)
  console.log('Profile, text override, 16-bit PNG, ZIP, drop, compact layouts OK')
}
