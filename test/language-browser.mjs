import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync, strFromU8 } from 'fflate'
import { csvRows } from './process-browser.mjs'

export async function exerciseLanguage(
  page,
  { builtIn, click, content, waitText, loaded, settle, size, save, photograph },
) {
  const press = k => page.keyboard.press(k)
  async function locale(lang) {
    await page.goto(
      pathToFileURL(resolve('dist/LineScan-Workbench' + (lang === 'en' ? '-en' : '') + '.html')).href,
    )
    await page.waitForSelector('#openFirst')
    assert.ok((await page.locator('html').getAttribute('lang')).startsWith(lang))
    await size(1440, 900)
  }
  const ready = async title => {
    await loaded()
    await waitText('#fileTitle', title)
    await page.waitForSelector('#panels[aria-busy=false]')
    await settle()
  }
  const raw = {
    name: '高度 · 中文 & a.r16',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(256 * 64 * 2),
  }
  for (let i = 0; i < raw.buffer.length / 2; i++) raw.buffer.writeUInt16LE(100 + (i % 29), i * 2)
  async function series(lang, prev) {
    await page.setInputFiles('#fileDialog', raw)
    await page.waitForSelector('#rawWidth')
    if (lang === 'en') assert.doesNotMatch(await content('#rawType'), /\p{Script=Han}/u)
    if (prev) await page.setInputFiles('#rawPlanFile', prev)
    else await page.fill('#rawWidth', '256')
    await waitText('#rawResult', '256 × 64')
    await click('#rawAccept')
    await ready(raw.name)
    if (!prev) {
      await press('b')
      await click('#sStart')
    } else await click('#planApply')
    await waitText('#sVerdict', lang === 'en' ? 'No limits' : '未设限')
    const path = await save('#sSave', lang + '.lsw.json')
    const recipe = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(recipe.unit, '原始单位')
    if (prev) assert.deepEqual(recipe, JSON.parse(await readFile(prev, 'utf8')))
    await press('Escape')
    return path
  }
  const batch = async (title, lang, baseline) => {
    await press('a')
    await click('#batchRun')
    await waitText('#batchGroups', title)
    await waitText('[data-filter=over]', '1')
    await waitText('[data-filter=review]', '1')
    assert.equal(await page.locator('[data-group-index]').count(), 4)
    await size(390, 844)
    await size(1440, 900)
    if (lang === 'en') await photograph('english-batch')
    const zip = unzipSync(await readFile(await save('#batchZip', lang + '-bundle.zip')))
    const html = strFromU8(zip['report.html'])
    assert.ok(html.includes('<html lang="' + lang))
    assert.doesNotMatch(html, /<script|<img/i)
    assert.ok(html.includes(title))
    const history = JSON.parse(strFromU8(zip['run.json']))
    assert.equal(history.groups[2].name, '03 偏差件')
    assert.equal(history.groups[2].items[0].over, 40)
    if (lang === 'en') {
      const rows = csvRows(strFromU8(zip['details/0004-02.csv']))
      assert.equal(rows.filter(r => r.status === 'Unmeasurable').length, 7)
      assert.doesNotMatch(await page.locator('#batchDialog').innerText(), /\p{Script=Han}/u)
    }
    if (baseline) {
      await page.setInputFiles('#historyFile', baseline)
      await waitText('#batchGroups', 'Δ 0 mm')
      await click('#compareHistory')
      const historical = [0, 1].map(i => {
        const past = JSON.parse(baseline.buffer)
        past.time = new Date(Date.UTC(2025, 0, i + 1)).toISOString()
        return { ...baseline, name: i + '.json', buffer: Buffer.from(JSON.stringify(past)) }
      })
      await page.setInputFiles('#historyFile', historical)
      await waitText('#batchGroups', 'σ 0 · 2/2')
      if (lang === 'en')
        assert.doesNotMatch(await page.locator('#batchDialog').innerText(), /\p{Script=Han}/u)
    }
    await click('#batchClose')
    return { name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(zip['run.json']) }
  }
  await locale('zh')
  const zh = await series('zh')
  await builtIn('strip')
  await ready('03 偏差件')
  const history = await batch('03 偏差件', 'zh')
  await locale('en')
  await size(390, 844)
  await size(1440, 900)
  const en = await series('en', zh)
  await builtIn('strip')
  await ready('03 Deviations')
  await size(390, 844)
  for (const k of ['m', 'q', 'c', 'd', 'b']) {
    await press(k)
    if (k === 'q') await click('#criteria summary')
    await size(390, 844)
    assert.doesNotMatch(await page.locator('body').innerText(), /\p{Script=Han}/u)
    await press('Escape')
  }
  await size(1440, 900)
  await batch('03 Deviations', 'en', history)
  await press('Control+s')
  await waitText('#projectDialog .rawTitle', '03 Deviations')
  const project = await save('#projectAccept', 'en.lsw-project.json')
  const payload = JSON.parse(await readFile(project, 'utf8'))
  assert.equal(payload.source.name, '03 偏差件')
  await locale('zh')
  await series('zh', en)
  await page.setInputFiles('#fileDialog', project)
  await click('#projectAccept')
  await ready('03 偏差件')
  await page.waitForSelector('#projectDialog', { state: 'hidden' })
  assert.equal(await content('#fileTitle'), '03 偏差件')
  console.log(
    'Chinese ↔ English recipes, project, history, evidence, original names and mobile layout OK',
  )
}

// The release bundle includes a smaller edition without any real capture.
export async function exerciseSynthetic(page, { click, save, loaded, waitText, content }) {
  const home = page.url()
  await click('#trySample')
  await loaded()
  await waitText('#fileTitle', '示例')
  await page.keyboard.press('Control+s')
  const old = await save('#projectAccept', 'demo.lsw-project.json')
  for (const lang of ['zh', 'en']) {
    const file = 'dist/synthetic/LineScan-Workbench' + (lang === 'en' ? '-en' : '') + '.html'
    await page.goto(pathToFileURL(resolve(file)).href)
    await page.waitForSelector('#openFirst')
    assert.equal(await page.locator('[data-open=demo]').count(), 0)
    assert.equal((await content('#example')).trim(), '')
    await click('#trySample')
    await loaded()
    await waitText('#fileTitle', lang === 'en' ? 'Step gauge' : '模拟样件')
    const title = await content('#fileTitle')
    await page.setInputFiles('#fileDialog', old)
    await click('#projectAccept')
    await waitText('#toast', lang === 'en' ? 'rail vehicle sample' : '带车体示例')
    assert.equal(await content('#fileTitle'), title)
    await page.setInputFiles('#fileDialog', resolve('dist/panel.lsw-project.zip'))
    await click('#projectAccept')
    await loaded()
    await waitText('#fileTitle', '02-shift')
    await page.waitForSelector('#panels[aria-busy=false]')
    await waitText('#sOver', lang === 'en' ? '82 lines' : '82 行')
    assert.equal(await content('#sShort b'), lang === 'en' ? '1 line' : '1 行')
    await page.keyboard.press('a')
    for (const metric of lang === 'en'
      ? ['Gap ·', 'Flush ·', 'Panel angle ·']
      : ['间隙 ·', '面差 ·', '基面夹角 ·'])
      await waitText('#batchItems', metric)
    await click('#batchRun')
    await waitText('#batchGroups', lang === 'en' ? '73 unmeasurable lines' : '73 行无法测量')
    if (lang === 'en') {
      const text = await content('#batchGroups')
      assert.match(text, /1 line in short runs/)
      assert.doesNotMatch(text, /\p{Script=Han}/u)
    }
  }
  await page.goto(home)
  await page.waitForSelector('#openFirst')
  console.log('Both synthetic editions: sample, rollback, project restore and panel checks OK')
}
