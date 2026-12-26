import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { csvRows } from './process-browser.mjs'
export async function exerciseLive(page, { click, visible, waitText, size, save, photograph }) {
  await size(1440, 900)
  await click('[data-menu=openMenu]:visible')
  await click('#lineOpen')
  await click('#linePause')
  await waitText('#lineState', '已暂停')
  await size(360, 720)
  assert.ok(await page.locator('#lineDialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await size(1440, 900)
  await page.selectOption('#lineSpeed', '16')
  await click('#linePause')
  await waitText('#lineState', '回放结束')
  for (const label of ['98.57%', '765', '199.2 Hz']) await waitText('#lineStats', label)
  const path = await save('#lineSave', 'strip.lsw.jsonl')
  await photograph('capture')
  await page.setInputFiles('#lineFile', {
    name: 'bad.lsw.jsonl',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from('[]\n'),
  })
  await waitText('#lineState', '未完成')
  assert.ok(await page.isDisabled('#lineAnalyse'))
  await page.setInputFiles('#lineFile', path)
  await waitText('#lineState', '回放结束')
  await click('#lineAnalyse')
  await waitText('#fileTitle', 'strip.lsw.jsonl')
  await page.waitForSelector('#loading', { state: 'hidden' })
  await page.waitForSelector('#panels[aria-busy=false]')
  await page.keyboard.press('c')
  await click('#syncTime')
  await waitText('#tName', '采集记录内置时序')
  await page.fill('#tScale', '.025')
  await click('#tRun')
  await waitText('#tList', '380 – 382')
  await waitText('#tList', '周期偏差')
  await waitText('#syncForm', '20')
  assert.equal(await visible('#tApply'), false)
  const rows = csvRows(await readFile(await save('#syncExport', 'stream-clock.csv'), 'utf8'))
  assert.equal(rows.length, 765)
  assert.equal(+rows[380].sensor_seq, 36223)
  assert.equal(+rows[380].line, 383)
  assert.equal(+rows[0].timestamp_us, 0)
  const saved = JSON.parse(await readFile(await save('#tSave', 'stream-check.lsw.json'), 'utf8'))
  assert.equal(saved.action.spec.native, 'us')
  await click('#syncClose')
  await page.setInputFiles('#planFile', 'docs/plans/recording.lsw.json')
  await click('#batchRun')
  await waitText('#batchGroups', '超限')
  const summary = csvRows(await readFile(await save('#batchCSV', 'stream-summary.csv'), 'utf8'))
  assert.deepEqual(
    summary.map(row => row.status),
    ['超限', '需复核', '超限'],
  )
  assert.equal(+summary[0].mean, 6)
  assert.equal(+summary[2].outside, 40)
  await click('#batchClose')
  console.log('Recorded scan, interrupted data, µs clock, encoder replay and width checks OK')
}

// The OS chooser requires user interaction. Supply only that choice, then
// exercise real FileSystemFileHandle snapshots in an isolated browser origin.
export async function exerciseFileHandle(browser, html) {
  const test = await browser.newPage()
  const errors = []
  test.on('pageerror', err => errors.push(err.message))
  test.setDefaultTimeout(8000)
  try {
    await test.context().setOffline(true)
    const url = 'https://lines.invalid/'
    await test.route('**/*', route =>
      route.request().url() === url
        ? route.fulfill({ path: html, contentType: 'text/html;charset=UTF-8' })
        : route.abort(),
    )
    await test.addInitScript(() => {
      window.showOpenFilePicker = async () => [window.source]
    })
    await test.goto(url)
    await test.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      window.source = await root.getFileHandle('sensor.lsw.jsonl', { create: true })
    })
    const lines = (await readFile('work/browser/strip.lsw.jsonl', 'utf8')).trimEnd().split('\n')
    const put = rows =>
      test.evaluate(
        async text => {
          const file = await window.source.getFile()
          const target = await window.source.createWritable({ keepExistingData: true })
          await target.seek(file.size)
          await target.write(text)
          await target.close()
        },
        rows.join('\n') + '\n',
      )
    const wait = n =>
      test.waitForFunction(v => document.querySelector('#lineStats b')?.textContent === String(v), n)
    await put(lines.slice(0, 100))
    await test.click('#landing [data-menu=openMenu]')
    await test.click('#lineOpen')
    await test.click('#lineFollow')
    await wait(99)
    assert.equal(await test.isDisabled('#lineAnalyse'), true)
    await put(lines.slice(100, 460))
    await wait(459)
    await put(lines.slice(460))
    await wait(765)
    await test.click('#lineAnalyse')
    await test.waitForSelector('#workspace')
    assert.match(await test.innerText('#issues'), /缺少 3 行/)
    assert.deepEqual(errors, [])
    console.log(
      'Following append-only FileSystemFileHandle snapshots and verifying the completed file OK',
    )
  } finally {
    await test.close()
  }
}
