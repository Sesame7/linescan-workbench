import { chromium } from 'playwright-core'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'
import { exerciseViewer } from './viewer-browser.mjs'
import { exerciseLifetime } from './lifetime-browser.mjs'
import { exerciseSample } from './sample-browser.mjs'
import { exerciseTools } from './tools-browser.mjs'
import { exerciseSeries } from './series-browser.mjs'
import { exercisePins } from './pins-browser.mjs'
import { exerciseAdvanced } from './advanced-browser.mjs'
import { exerciseBatch } from './batch-browser.mjs'
import { exerciseCommission } from './commission-browser.mjs'
import { exerciseMotion } from './motion-browser.mjs'
import { exerciseRawLines } from './raw-lines-browser.mjs'
import { exercisePipeline } from './pipeline-browser.mjs'
import { exerciseSeams } from './seam-browser.mjs'
import { exercisePatterns } from './pattern-browser.mjs'
import { exerciseRegister } from './register-browser.mjs'
import { exerciseTexture } from './texture-browser.mjs'
import { exerciseLaser } from './laser-browser.mjs'
import { exerciseLaserStandards } from './laser-standard-browser.mjs'
import { exerciseMap } from './map-browser.mjs'
import { exerciseContour } from './contour-browser.mjs'
import { exerciseMesh } from './mesh-browser.mjs'
import { exerciseNotes } from './notes-browser.mjs'
import { exerciseMasks } from './masks-browser.mjs'
import { exerciseFeatures } from './feature-browser.mjs'
import { exerciseLive, exerciseFileHandle } from './live-browser.mjs'
import { exerciseStandard } from './standard-browser.mjs'
import { exerciseFlat } from './flat-browser.mjs'
import { exerciseProject } from './project-browser.mjs'
import { exerciseLanguage, exerciseSynthetic } from './language-browser.mjs'
import { exerciseSimulation } from './simulation-browser.mjs'
import { exerciseProcessing } from './process-browser.mjs'

const cases = {
  viewer: exerciseViewer,
  tools: exerciseTools,
  processing: exerciseProcessing,
  series: exerciseSeries,
  pins: exercisePins,
  strip: async (page, ui) => {
    await exerciseAdvanced(page, ui)
    await exerciseBatch(page, ui)
  },
  commission: exerciseCommission,
  motion: exerciseMotion,
  rawlines: exerciseRawLines,
  seams: exerciseSeams,
  contour: exerciseContour,
  pipeline: exercisePipeline,
  patterns: exercisePatterns,
  mesh: exerciseMesh,
  map: exerciseMap,
  notes: exerciseNotes,
  masks: exerciseMasks,
  features: exerciseFeatures,
  live: async (page, ui) => {
    await exerciseLive(page, ui)
    await exerciseFileHandle(page.context().browser(), resolve('dist/LineScan-Workbench.html'))
  },
  standard: exerciseStandard,
  flat: exerciseFlat,
  laser: exerciseLaser,
  texture: exerciseTexture,
  register: exerciseRegister,
  planes: exerciseLaserStandards,
  project: exerciseProject,
  language: exerciseLanguage,
  synthetic: exerciseSynthetic,
  simulation: exerciseSimulation,
  lifetime: exerciseLifetime,
  sample: exerciseSample,
}
const flags = process.argv.slice(2)
const only = flags.find(a => a.startsWith('--only='))
const selected = only
  ? Array.from(new Set(only.slice(7).split(',')))
  : Object.keys(cases).filter(k => k !== 'synthetic' && (k !== 'sample' || flags.includes('--sample')))
for (const name of selected)
  assert.ok(
    Object.hasOwn(cases, name),
    'Unknown browser test ' + name + ' · use --only=' + Object.keys(cases).join(','),
  )
const work = resolve('work/browser')
await mkdir(work, { recursive: true })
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
        '#planesDialog',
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

  async function photograph(name) {
    await page.mouse.move(490, 18)
    await page.waitForTimeout(290)
    await page.screenshot({ path: resolve(work, name + '.jpg'), type: 'jpeg', quality: 92 })
  }

  async function builtIn(key) {
    if (key === 'demo' && (await visible('#trySample'))) return click('#trySample')
    await click('[data-menu=openMenu]:visible')
    await click('#openMenu [data-open=' + key + ']')
  }
  const ui = {
    builtIn,
    work,
    click,
    content,
    visible,
    waitText,
    loaded,
    settle,
    shot,
    save,
    open,
    info,
    size,
    photograph,
  }
  for (const name of selected) {
    page.setDefaultTimeout(name === 'sample' ? 45000 : 15000)
    if ((name === 'viewer' || name === 'synthetic') && !(await visible('#openFirst')))
      await page.reload()
    console.log('Browser test · ' + name)
    await cases[name](page, ui)
  }
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log(gpu ? 'Hardware-capable browser OK' : 'Software renderer OK')
} finally {
  await browser.close()
}
