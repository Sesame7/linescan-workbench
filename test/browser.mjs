import { chromium } from 'playwright-core'
import { existsSync, globSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'
import { encode, decode } from 'fast-png'
import { zipSync } from 'fflate'
import { pgm, tiff } from './helpers.mjs'
import { ply } from '../app/points.ts'
import { grille, BANDS } from '../app/analysis.ts'
import { exerciseTools } from './tools-browser.mjs'
import { exerciseSeries } from './series-browser.mjs'
import { exerciseAdvanced } from './advanced-browser.mjs'
import { exerciseBatch } from './batch-browser.mjs'
import { exerciseCommission } from './commission-browser.mjs'
import { exercisePatterns } from './pattern-browser.mjs'
import { exerciseRegister } from './register-browser.mjs'
import { exerciseTexture } from './texture-browser.mjs'
import { exerciseLaser } from './laser-browser.mjs'
import { exerciseLaserStandards } from './laser-standard-browser.mjs'
import { exerciseMesh } from './mesh-browser.mjs'
import { exerciseNotes } from './notes-browser.mjs'
import { exerciseMasks } from './masks-browser.mjs'
import { exerciseFeatures } from './feature-browser.mjs'
import { exerciseLive, exerciseFileHandle } from './live-browser.mjs'
import { exerciseStandard } from './standard-browser.mjs'
import { exerciseFlat } from './flat-browser.mjs'
import { exerciseProject } from './project-browser.mjs'
import { exerciseProcessing, csvRows } from './process-browser.mjs'
import { stack } from './tiff-fixture.mjs'

const work = resolve('work/browser')
await mkdir(work, { recursive: true })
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
      tiff({ width: 48, height: 32, values: Array.from({ length: 48 * 32 }, (_, k) => (k % 48) - 23) }),
    ),
  )
}
await writeFile(resolve(sequence, 'radar-in.txt'), '123')
const edge =
  process.env.LINESCAN_BROWSER ??
  [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    chromium.executablePath(),
  ].find(p => existsSync(p))
assert.ok(edge, 'Set LINESCAN_BROWSER to a local Chromium executable')
const gpu = process.env.LINESCAN_WEBGL === '1'
const args = [
  '--no-first-run',
  '--disable-background-networking',
  '--disable-features=CalculateNativeWinOcclusion',
]
if (!gpu) args.push('--disable-gpu', '--disable-webgl')
const browser = await chromium.launch({ executablePath: edge, headless: true, args })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true })
  const errors = [],
    network = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 250))
  })
  await page.route(/^https?:/, route => {
    network.push(route.request().url())
    return route.abort()
  })
  await page.context().setOffline(true)
  page.setDefaultTimeout(15000)
  const click = selector => page.locator(selector).click()
  const content = selector => page.locator(selector).textContent()
  const visible = selector => page.locator(selector).isVisible()
  const waitText = (selector, part) =>
    page.waitForFunction(
      ([q, s]) => document.querySelector(q)?.textContent.includes(s),
      [selector, part],
    )
  const loaded = () =>
    page.waitForFunction(
      () => document.querySelector('#loading').hidden && !document.querySelector('#workspace').hidden,
    )
  const settle = () =>
    page.evaluate(
      () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
  const shot = async name => {
    await settle()
    await page.screenshot({ path: resolve(work, name + '.png') })
  }
  async function save(selector, filename) {
    const pending = page.waitForEvent('download')
    await click(selector)
    const dl = await pending
    const file = resolve(work, filename)
    await dl.saveAs(file)
    return file
  }
  async function open(files, name, selector = '#fileDialog') {
    await page.locator(selector).setInputFiles(files)
    await loaded()
    await waitText('#fileTitle', name)
    await settle()
  }
  async function info(name, body) {
    await open({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) }, name)
  }
  async function size(width, height) {
    await page.setViewportSize({ width, height })
    await settle()
    const overflow = await page.evaluate(() => {
      return [
        'body',
        '#bar',
        '#modes',
        '#zoomBar',
        '.plotbar',
        '#rulerBar',
        '#review',
        '#series',
        '#seriesBody',
        '#seriesForm',
        '#surface',
        '#surfaceBody',
        '#surfaceForm',
        '#sync',
        '#syncBody',
        '#syncForm',
        '#dList',
        '#registerDialog',
        '#regFooter',
        '#regSetup',
        '#regActions',
        '#trainDialog',
        '#batchDialog',
        '#batchMain',
        '#batchGroups',
        '#batchItems',
        '#sList',
        '#processing',
        '#processBody',
        '#partList',
        '#traceBar',
      ].filter(q => {
        const el = document.querySelector(q)
        return (
          el?.offsetWidth &&
          (el.scrollWidth > el.clientWidth + 2 || el.getBoundingClientRect().right > innerWidth + 1)
        )
      })
    })
    assert.deepEqual(overflow, [], `Overflow at ${width}x${height} · ${overflow.join(', ')}`)
  }
  await page.goto(pathToFileURL(resolve('dist/LineScan-Workbench.html')).href)
  await shot('start')
  assert.equal(await visible('#workspace'), false)
  assert.equal(await visible('#openFirst'), true)
  await click('#info')
  assert.ok(await visible('#drawer'))
  await page.keyboard.press('Escape')
  await click('#trySample')
  await loaded()
  await waitText('#fileTitle', '示例')
  await page.waitForFunction(() => document.querySelector('#canvasA').width >= 1000)
  await page.waitForTimeout(400)
  assert.ok(await visible('#canvasB'))
  await shot('demo')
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
  await click('#locateMissing')
  await waitText('#probe', '帧 3')
  await click('#frameButton')
  await page.fill('#goFrame', '4')
  await page.fill('#goRow', '8')
  await click('#go')
  await waitText('#probe', '408'.slice(0, 1))
  await click('#display')
  await click('#drawer details summary')
  await click('[data-param=reverse]')
  await page.fill('[data-param=offset]', '1')
  await page.keyboard.press('Enter')
  await click('#closeDrawer')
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
  await click('#rawDialog summary')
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
  await click('#rawDialog summary')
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
  await page.waitForFunction(() => document.querySelector('#frameButton').hidden)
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
  async function photograph(name) {
    await page.mouse.move(490, 18)
    await page.waitForTimeout(290)
    await page.screenshot({ path: resolve(work, name + '.jpg'), type: 'jpeg', quality: 92 })
  }
  await exerciseTools(page, {
    click,
    visible,
    waitText,
    content,
    save,
    settle,
    shot,
    size,
    info,
    photograph,
  })
  await exerciseProcessing(page, {
    click,
    content,
    visible,
    open,
    save,
    shot,
    settle,
    size,
    waitText,
    photograph,
    info,
  })
  await exerciseSeries(page, {
    click,
    visible,
    content,
    open,
    settle,
    waitText,
    size,
    save,
    shot,
    photograph,
  })
  await exerciseAdvanced(page, { click, waitText, size, save, visible, content, photograph, settle })
  await exerciseBatch(page, { click, visible, waitText, size, photograph, save, content })
  await exerciseCommission(page, {
    click,
    open,
    waitText,
    content,
    visible,
    save,
    size,
    photograph,
    settle,
  })
  await exercisePatterns(page, { click, open, waitText, visible, save, size, photograph })
  await exerciseMesh(page, { click, open, waitText, visible, content, save, size, photograph })
  await exerciseNotes(page, { click, open, visible, waitText, save, size, info, settle, photograph })
  await exerciseMasks(page, { click, open, visible, waitText, save, size, photograph })
  await exerciseFeatures(page, { click, visible, waitText, size, save, photograph })
  await exerciseLive(page, { click, visible, waitText, size, save, photograph })
  await exerciseFileHandle(browser, resolve('dist/LineScan-Workbench.html'))
  await exerciseStandard(page, { click, visible, waitText, size, save, photograph, settle })
  await exerciseFlat(page, { click, open, visible, waitText, size, save, photograph, settle })
  await exerciseLaser(page, { click, open, visible, waitText, save, size, photograph, settle })
  await exerciseTexture(page, { click, open, visible, waitText, save, size, photograph, settle })
  await exerciseRegister(page, { click, open, visible, waitText, save, size, photograph, settle })
  await exerciseLaserStandards(page, { click, open, visible, waitText, save, size, photograph, settle })
  await exerciseProject(page, {
    click,
    open,
    visible,
    content,
    waitText,
    size,
    save,
    photograph,
    settle,
    loaded,
  })
  if (process.argv.includes('--sample')) {
    page.setDefaultTimeout(45000)
    const waitImage = async (full = false) => {
      await settle()
      await page.waitForFunction(full => {
        const idle = s => document.querySelector(s).getAttribute('aria-busy') === 'false'
        return idle('#panels') && (!full || idle('#strip')) && document.querySelector('#working').hidden
      }, full)
      assert.ok(!(await visible('#viewError')) && !(await visible('#toast')))
    }
    const grilleMatches = [
      'direction,side,region_id,image_first_scan_line,image_last_scan_line,cloud_first_scan_line,cloud_last_scan_line,intersection_lines,union_lines,line_interval_iou,sampling_step,peak_height_frame,peak_height_row,peak_column,offset_lines',
    ]
    async function processScan(direction) {
      await click('#fit')
      await waitImage(true)
      await page.keyboard.press('t')
      await page.waitForSelector('#processing[aria-busy=false] .partRow', { timeout: 120000 })
      const report = csvRows(
        await readFile(await save('#processExport', '20240301-' + direction + '-regions.csv'), 'utf8'),
      )
      assert.ok(report.length > 2)
      const first = report[0]
      assert.equal(first.unit, 'relative')
      assert.equal(first.sampling_step, '19')
      assert.equal(first.scope_first_scan_line, '0')
      assert.equal(first.scope_last_scan_line, '95949')
      assert.equal(first.scope_first_column, '0')
      assert.equal(first.scope_last_column, '4095')
      assert.equal(first.connectivity, 'space')
      assert.equal(first.offset_lines, direction === 'OUT' ? '795' : '0')
      // Prior image-analysis windows are used only by this independent check.
      const ds = {
        cols: 4096,
        rows: 950,
        first: direction === 'OUT' ? 32 : 52,
        last: direction === 'OUT' ? 132 : 152,
        defaults: { image: {} },
        presets: direction.toLowerCase(),
      }
      const regions = ['left', 'right'].map(side => {
        const { top: a, bottom: b } = grille(ds, side, 1420)
        const candidates = report
          .filter(p => Number(p.first_column) <= BANDS[0] && Number(p.last_column) >= BANDS.at(-1))
          .map(p => {
            const u = Number(p.first_scan_line),
              v = Number(p.last_scan_line) + 1
            const intersection = Math.max(0, Math.min(v, b) - Math.max(a, u))
            const union = v - u + (b - a) - intersection
            return { p, u, v, intersection, union, iou: intersection / union }
          })
          .sort((x, y) => y.iou - x.iou)
        const best = candidates[0]
        assert.ok(best?.iou > 0.91)
        const { p, u, v, intersection, union, iou } = best
        grilleMatches.push(
          [
            direction,
            side,
            p.region_id,
            a,
            b - 1,
            u,
            v - 1,
            intersection,
            union,
            iou,
            p.sampling_step,
            p.peak_frame,
            p.peak_row,
            p.peak_column,
            p.offset_lines,
          ].join(','),
        )
        return p
      })
      assert.ok(regions.every(Boolean) && regions[0] !== regions[1])
      const selected = regions[0]
      const line = Number(selected.peak_scan_line) + Number(selected.offset_lines)
      assert.equal(Number(selected.peak_frame), (direction === 'OUT' ? 32 : 52) + Math.floor(line / 950))
      assert.equal(Number(selected.peak_row), line % 950)
      await click('[data-part="' + selected.region_id + '"]')
      await settle()
      assert.ok(parseFloat(await content('#actual')) > 100)
      await photograph('regions-' + direction)
      // The camera should stay on the same grille when the processing panel gives
      // way to the ruler. Try nearby columns to skip the physical gaps in the grille.
      await page.keyboard.press('m')
      await page.locator('#rulerBar').waitFor()
      await settle()
      const bounds = await page.locator('#sceneCanvas').boundingBox()
      for (const fraction of [0.425, 0.575]) {
        let picked = false
        for (const offset of [0, 8, -8, 16, -16, 24, -24]) {
          const x = bounds.x + fraction * bounds.width + offset,
            y = bounds.y + bounds.height / 2
          await page.mouse.move(x, y)
          await settle()
          if ((await content('#probe')).startsWith('区域 ' + selected.region_id + 'R 帧')) {
            await page.mouse.click(x, y)
            picked = true
            break
          }
        }
        assert.ok(picked, 'A point on the selected grille must remain near the center')
      }
      await waitText('#rulerValue', '相对单位')
      const measured = csvRows(
        await readFile(await save('#rulerSave', 'grille-' + direction + '-distance.csv'), 'utf8'),
      )
      const picks = measured.filter(row => row.type === 'point')
      assert.equal(picks.length, 2)
      for (const p of picks) {
        assert.equal(p.region_id, selected.region_id)
        assert.equal(p.coordinate_system, 'UVH')
        assert.equal(p.coordinate_unit, 'relative')
        assert.equal(Number(p.source_y), p.scan_line * p.display_pitch)
        assert.equal(
          (p.frame - ds.first) * ds.rows + Number(p.row),
          Number(p.scan_line) + Number(p.offset_lines),
        )
      }
      const distance = Math.hypot(
        ...[...'xyz'].map(k => picks[1]['source_' + k] - picks[0]['source_' + k]),
      )
      assert.ok(Math.abs(Number(measured.find(v => v.metric === '距离').value) - distance) < 1e-7)
      await page.keyboard.press('Escape')
      await settle()
      assert.equal(
        await page.getAttribute('.partRow[aria-pressed=true]', 'data-part'),
        selected.region_id,
      )
      await click('#goPart')
      await waitText(
        '#probe',
        direction === 'OUT'
          ? 'R 帧/行 ' + selected.peak_frame + '/' + selected.peak_row
          : '帧 ' + selected.peak_frame + '行 ' + selected.peak_row,
      )
      await waitText('#probe', '列 ' + selected.peak_column)
      await waitImage(true)
      await photograph('region-source-' + direction)
      // Preserve the sampled result above as an independent reference for the
      // original-density pass. Every exported peak must trace through the lag.
      await click('#traceReturn')
      await page.waitForSelector('#processing[aria-busy=false] #refinePart')
      await click('#refinePart')
      await click('#processCancel')
      await page.waitForSelector('#processing[aria-busy=false] #refinePart')
      assert.equal(await visible('#refineUndo'), false)
      for (const p of regions) {
        await click('[data-part="' + p.region_id + '"]')
        await click('#refinePart')
        await page.waitForSelector('#processing[aria-busy=false] #refineUndo', { timeout: 120000 })
        await waitText('#partDetails', '原始分辨率')
      }
      const reportRaw = csvRows(
        await readFile(await save('#processExport', '20240301-' + direction + '-refined.csv'), 'utf8'),
      )
      assert.equal(reportRaw.filter(row => row.resolution === 'original').length, 2)
      for (const p of regions) {
        const row = reportRaw[+p.region_id - 1]
        assert.equal(row.sampling_step, '1')
        assert.equal(row.preview_step, '19')
        assert.equal(row.preview_count, p.count)
        assert.equal(row.foreign_points, '0')
        assert.equal(row.missing_lines, '0')
        assert.equal(row.touches_edge, '0')
        assert.equal(row.threshold, p.threshold)
        assert.equal(row.normal_z, p.normal_z)
        assert.ok(+row.matched_points > +p.count * 0.8)
        assert.ok(+row.count > 2_000_000 && +row.input_points > 3_000_000)
        assert.equal(
          (row.peak_frame - ds.first) * ds.rows + Number(row.peak_row),
          Number(row.peak_scan_line) + Number(row.offset_lines),
        )
        console.log(
          direction,
          'original region',
          row.region_id,
          'retained',
          row.count,
          'of',
          row.input_points,
          'points',
        )
      }
      await click('[data-part="' + selected.region_id + '"]')
      await photograph('refined-' + direction)
      const orig = reportRaw[+selected.region_id - 1]
      await click('#goPart')
      await waitText('#probe', '列 ' + orig.peak_column)
      await waitText(
        '#probe',
        direction === 'OUT'
          ? 'R 帧/行 ' + orig.peak_frame + '/' + orig.peak_row
          : '帧 ' + orig.peak_frame + '行 ' + orig.peak_row,
      )
      await waitImage(true)
      await photograph('refined-source-' + direction)
      await click('#traceClose')
      console.log(
        direction,
        'full span, step',
        first.sampling_step,
        'input',
        first.input_points,
        'removed',
        first.removed,
        'reference',
        first.support,
        'regions',
        report.length,
        'source OK',
      )
    }
    await size(1440, 900)
    const checkGrilles = async direction => {
      await page.keyboard.press('a')
      await page.waitForSelector('#batchRun')
      assert.equal(await page.locator('#batchItems input').count(), 24)
      assert.equal(await page.inputValue('#batchScope'), 'current')
      assert.match(await page.inputValue('#batchName'), new RegExp(direction))
      await save('#batchSave', direction + '-grille-suite.lsw.json')
      await click('#batchRun')
      await waitText('#batchGroups', '主峰 30')
      const checks = csvRows(
        await readFile(await save('#batchCSV', direction + '-grille-check.csv'), 'utf8'),
      )
      assert.equal(checks.length, 24)
      assert.ok(checks.every(v => v.mean === '30' && v.status === '正常'))
      await click('#batchClose')
      await page.keyboard.press('c')
      await click('#cRun')
      await waitText('#cList', direction === 'IN' ? '+2' : '+795')
      const lag = csvRows(await readFile(await save('#syncExport', direction + '-lag.csv'), 'utf8'))
      assert.equal(lag[0].estimate, direction === 'IN' ? '2' : '795')
      assert.equal(lag[0].accepted, '6')
      assert.equal(await page.inputValue('#cOffset'), direction === 'IN' ? '0' : '795')
      await click('#syncClose')
      await waitImage()
    }
    await open(resolve('data/20240301'), 'OUT', '#directoryDialog')
    await waitImage(true)
    assert.equal(await content('#dimensions'), '4,096 × 95,950')
    await photograph('workbench')
    await checkGrilles('OUT')
    await click('[data-view=cloud]')
    await page.locator('#scene[aria-busy="false"] #cloudStats:not([hidden])').waitFor()
    await waitText('#cloudStats', '543,833')
    await photograph('point-cloud')
    await click('#display')
    await click('#useRGB')
    await click('#closeDrawer')
    await photograph('texture')
    await click('[data-camera=front]')
    await settle()
    await page.mouse.move(850, 447)
    await waitText('#probe', 'R 帧')
    const hit = (await content('#probe')).match(
      /R 帧 (\d+)行 (\d+)列 (\d+)X ([.\d-]+)Y [.\d-]+R ([.\d-]+)/,
    )
    assert.ok(hit, 'Visible point must map to a real R/X sample')
    await page.mouse.dblclick(850, 447)
    await waitText('#probe', 'R 帧/行 ' + hit[1] + '/' + hit[2])
    const back = await content('#probe')
    assert.ok(
      back.includes('列 ' + hit[3]) && back.includes('X ' + hit[4]) && back.includes('R ' + hit[5]),
    )
    await click('[data-view=passes]')
    await waitImage()
    assert.ok(await visible('#warning'))
    await photograph('passes')
    await click('#passDiff')
    assert.ok(await page.isChecked('#dPass'))
    assert.equal(await page.inputValue('#dBlock'), '5')
    assert.equal(await page.inputValue('#dChannel'), 'height')
    await page.check('#dCenter')
    for (const [key, v] of Object.entries({ Left: 1730, Right: 1919, Top: 9320, Bottom: 9509 }))
      await page.fill('#roi' + key, String(v))
    await click('#dRun')
    await waitText('#dVerdict', '测量不完整')
    await waitText('.dCoverage', '1,352')
    await click('[data-spot="0"]')
    await waitText('#dAt', '参考帧 142')
    await click('[data-layer="heat"]')
    await waitImage()
    await photograph('pass-differences')
    const pairs = csvRows(await readFile(await save('#dBlocks', '20240301-blocks.csv'), 'utf8'))
    assert.equal(pairs.length, 1444)
    assert.equal(pairs.filter(p => p.difference !== '').length, 1352)
    assert.equal(Number(pairs[0].offset_removed), -2.32989501953125)
    await click('#surfaceClose')
    await click('#fit')
    await click('[data-view=compare]')
    await click('#analyze')
    await page.selectOption('#preset', 'right')
    await page.selectOption('#band', '2')
    await waitText('#plotStats', '主峰 30  ·  弱峰 1  ·  周期 119 行')
    await waitImage(true)
    await photograph('grille')
    const rows = (await readFile(await save('#plotExport', 'bands.csv'), 'utf8')).trim().split(/\r?\n/)
    assert.equal(rows.length, 3631)
    assert.equal(rows.filter(row => row.includes(',main,')).length, 30)
    assert.ok(rows[23].includes(',weak_edge,'))
    await click('#seriesOpen')
    assert.equal(await page.inputValue('#sChannel'), 'image')
    assert.equal(await page.inputValue('#sp0'), '1380')
    assert.equal(await page.inputValue('#sp1'), '1460')
    await click('#sStart')
    await waitText('#sVerdict', '未设限')
    const realPlan = JSON.parse(await readFile(await save('#sSave', 'out-grille.lsw.json'), 'utf8'))
    const expectedPlan = JSON.parse(await readFile(resolve('docs/plans/out-grille.lsw.json'), 'utf8'))
    assert.deepEqual(realPlan, { ...expectedPlan, version: realPlan.version })
    assert.deepEqual(realPlan.action.spec, {
      tool: 'band',
      channel: 'image',
      pins: [1380, 1460],
      start: 65130,
      end: 68760,
    })
    assert.equal(realPlan.action.rule.low, null)
    assert.equal(realPlan.action.rule.high, null)
    const full = csvRows(
      await readFile(await save('#seriesExport', '20240301-OUT-bands-all.csv'), 'utf8'),
    )
    assert.equal(full.length, 3630)
    assert.equal(full[0].scan_line, '65130')
    assert.equal(full.at(-1).scan_line, '68759')
    assert.equal(full.at(-1).sample_step, '1')
    assert.equal(full.at(-1).source_kind, 'out')
    const range = full.map(row => Number(row.value))
    assert.ok(Math.max(...range) > Math.min(...range) + 10)
    await click('#sEdit')
    await page.selectOption('#sChannel', 'height')
    await click('#sWhole')
    await page.fill('#sp0', '0')
    await page.fill('#sp1', '4095')
    await click('#sStart')
    await click('#sCancel')
    await page.waitForSelector('#sStart')
    await click('#seriesClose')
    await click('#analyze')
    await click('[data-view=height]')
    await waitText('#plotStats', '均值')
    await click('#plotClose')
    await click('#frameButton')
    await page.fill('#goFrame', '133')
    await page.fill('#goRow', '794')
    await click('#go')
    await waitText('#probe', 'R 帧/行 133/794')
    assert.ok((await content('#probe')).includes('帧 132行 949'))
    await click('#switcher')
    await page.evaluate(() => {
      document.querySelector('[data-group="1"]').click()
      document.querySelector('#cancel').click()
    })
    await click('#frameButton')
    await page.fill('#goFrame', '133')
    await page.fill('#goRow', '550')
    await click('#go')
    await waitText('#probe', 'R 帧/行 133/550')
    assert.equal(await content('#fileTitle'), 'OUT')
    await click('#switcher')
    await click('[data-group="1"]')
    await waitText('#fileTitle', 'IN')
    await checkGrilles('IN')
    await click('[data-view=passes]')
    await page.mouse.move(431, 240)
    await waitText('#probe', 'OUT 帧/行/列 ≈')
    await waitImage()
    console.log('Original OUT and IN, registration, texture picking, lag, grille and saved bands OK')
    await click('[data-view=compare]')
    await click('#quality')
    await page.waitForSelector('#inspectProgress')
    await click('#cancelInspect')
    await waitText('#reviewMessage', '已取消')
    await click('#inspectAgain')
    await page.waitForFunction(() => document.querySelectorAll('[data-finding]').length === 3, null, {
      timeout: 120000,
    })
    await waitText('#reviewBody', '行 210–518')
    await page.selectOption('#reviewFilter', 'soft')
    await click('#reviewNext')
    await waitText('#probe', '帧 151')
    await waitImage(true)
    await photograph('review-in')
    const inReport = await readFile(await save('#reviewExport', '20240301-IN-inspection.csv'), 'utf8')
    assert.equal(inReport.trim().split(/\r?\n/).length, 206)
    assert.match(inReport, /interval,height,52,210,52,518,210,518,low,/)
    await click('#reviewClose')
    await processScan('IN')
    await click('#switcher')
    await click('[data-group="0"]')
    await waitText('#fileTitle', 'OUT')
    await click('#quality')
    await page.waitForFunction(() => document.querySelectorAll('[data-finding]').length === 4, null, {
      timeout: 120000,
    })
    await waitText('#reviewBody', '帧 133 · 行 660–662')
    await click('[data-finding="2"]')
    await waitText('#probe', 'R 帧/行 133/729')
    await waitImage(true)
    await photograph('review-out')
    const outReport = await readFile(await save('#reviewExport', '20240301-OUT-inspection.csv'), 'utf8')
    assert.equal(outReport.trim().split(/\r?\n/).length, 208)
    assert.match(outReport, /interval,height,133,668,133,790,95823,95945,low,/)
    await click('#reviewClose')
    await processScan('OUT')
    await writeFile(resolve(work, '20240301-grille-regions.csv'), grilleMatches.join('\r\n') + '\r\n')
    console.log(
      'Original IN/OUT inspections, cancellation, reverse navigation and aligned height rows OK',
    )
    const dir = ['work/release', 'work/downloads'].find(d => globSync(d + '/lr-*.zip').length === 26)
    if (dir) {
      const zips = globSync(dir + '/lr-*.zip').map(f => resolve(f))
      await open(zips, 'OUT')
      await click('#frameButton')
      await page.fill('#goFrame', '132')
      await page.fill('#goRow', '949')
      await click('#go')
      await waitText('#probe', 'R 帧/行 133/794')
      await waitImage()
      assert.ok(await visible('[data-view=passes]'))
      console.log('26 ZIPs opened directly in the browser, including the paired tail')
    }
    if (existsSync('data/external/profiles-csv.zip')) {
      await page.locator('#fileDialog').setInputFiles(resolve('data/external/profiles-csv.zip'))
      await page.waitForFunction(() =>
        document.querySelector('#fileTitle').textContent.toLowerCase().includes('csv'),
      )
      await waitImage()
      await click('#togglePlot')
      await waitText('#plotStats', '有效')
      await page.keyboard.press('c')
      await waitText('#tName', 'Profile 内置')
      await click('#tRun')
      await waitText('#syncBody', '4025')
      assert.match(await content('#syncBody'), /编码器恒为 0/)
      assert.equal(await visible('#tApply'), false)
      const log = csvRows(await readFile(await save('#syncExport', 'billet-clock.csv'), 'utf8'))
      assert.equal(log[0].sensor_frame, '1')
      assert.equal(log[1].delta_ticks, '4025')
      assert.equal(log[1].speed_mm_s, '')
      console.log('Independent Profile CSV ZIP OK')
    }
  }
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log(gpu ? 'Hardware-capable browser OK' : 'Software renderer OK')
} finally {
  await browser.close()
}
