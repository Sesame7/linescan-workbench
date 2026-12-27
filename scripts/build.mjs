import { build, transform } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { signatures, ranges, alignment } from './manifest.mjs'
import { sampleData } from './sample-data.mjs'
import { english } from './english.mjs'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const read = p => readFile(p, 'utf8')
const { version } = JSON.parse(await read('package.json'))
const demo = await sampleData()
const define = {
  __LAZ_WASM__: JSON.stringify(
    (await readFile('node_modules/laz-perf/lib/worker/laz-perf.wasm')).toString('base64'),
  ),
  __WORKBENCH_VERSION__: JSON.stringify(version),
  __STRIP_SUITE__: JSON.stringify(await read('docs/plans/strip.lsw.json')),
  __ALIGNMENT__: JSON.stringify(alignment),
  __LR_SIGNATURES__: JSON.stringify(signatures),
  __LR_RANGES__: JSON.stringify(ranges),
  __EXAMPLE_WIDTH__: JSON.stringify(demo.width),
  __EXAMPLE_HEIGHT__: JSON.stringify(demo.height),
  __EXAMPLE_SIZE__: JSON.stringify(demo.size),
}
const debug = process.argv.includes('--debug')
// esbuild has already erased type-only imports here. Check the actual runtime graph.
function checkImports({ inputs }) {
  const seen = new Set()
  const path = []
  function visit(file) {
    if (!file.startsWith('app/') || seen.has(file)) return
    if (path.includes(file))
      throw Error('Import cycle: ' + [...path.slice(path.indexOf(file)), file].join(' → '))
    path.push(file)
    for (const edge of inputs[file].imports) if (!edge.external) visit(edge.path)
    path.pop()
    seen.add(file)
  }
  for (const file of Object.keys(inputs)) visit(file)
}
const bundle = async (entry, locale) => {
  const result = await build({
    entryPoints: ['app/' + entry + '.ts'],
    bundle: true,
    minify: !debug,
    write: false,
    format: 'iife',
    alias: { 'laz-perf': 'laz-perf/lib/worker/index.js' },
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    define: locale ? { ...define, ...locale.define } : define,
    plugins: locale ? [locale.plugin] : [],
    supported: { 'inline-script': true },
    metafile: true,
  })
  checkImports(result.metafile)
  if (entry === 'main') {
    const decoder = Object.keys(result.metafile.inputs).find(file =>
      /^app\/(?:data|catalog|laz|images)\.ts$/.test(file),
    )
    if (decoder) throw Error('Decoder must stay in the worker: ' + decoder)
  }
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
}
const sourceCSS = (
  await Promise.all(
    ['style', 'controls', 'tools', 'process', 'series', 'batch', 'line', 'registration'].map(name =>
      read('app/' + name + '.css'),
    ),
  )
).join('\n')
const styles = async source =>
  transform(source, {
    loader: 'css',
    minify: !debug,
  })
const licenses = await Promise.all(
  ['tiff', 'fast-png', 'iobuffer', 'fflate', '@qgustavor/las-reader', 'jpeg-js'].map(
    async pkg => pkg + '\n' + (await read('node_modules/' + pkg + '/LICENSE')),
  ),
)
licenses.push(
  'jpeg-js decoder · Copyright 2011 notmasteryet · Apache License 2.0 · bundled and minified',
)
licenses.push(
  'laz-perf · https://github.com/hobuinc/laz-perf · JavaScript bundled and minified\n' +
    (await read('docs/laz-perf-LICENSE.txt')),
)
const notice = await read('NOTICE.md')
const [chinese, englishScope] = notice.split('## English')
const own = await read('LICENSE')
const scope = text =>
  text
    .replace(/^#.*\n/gm, '')
    .replace(/\[([^\]]+)\]\(LICENSE\)/g, '$1')
    .trim()
const legal = (en = false) =>
  [
    'LineScan Workbench',
    scope(en ? englishScope : chinese),
    own,
    'Third-party software licenses',
    ...licenses,
  ].join('\n\n')
const layout = await read('app/index.html')
const icon = layout
  .match(/<svg\b[^>]*>[\s\S]*?<\/svg>/)?.[0]
  .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
if (!icon) throw Error('Missing application icon')
async function render(layout, locale) {
  const [app, worker, css] = await Promise.all([
    bundle('main', locale),
    bundle('worker', locale),
    styles(locale ? locale.css(sourceCSS) : sourceCSS),
  ])
  const fields = {
    VERSION: version,
    ICON: Buffer.from(icon).toString('base64'),
    APP: app,
    WORKER: worker,
    SAMPLE: demo.packed.toString('base64'),
    CSS: css.code,
    LICENSES: legal(!!locale).replace(/<\/script/gi, '<\\/script'),
  }
  return layout.replace(/@@([A-Z]+)@@/g, (_, name) => {
    if (!Object.hasOwn(fields, name)) throw Error('Unknown template field ' + name)
    return fields[name]
  })
}
const html = await render(layout)
const locale = await english()
const translated = await render(locale.html(layout), locale)
const unused = locale.audit()
if (unused.length) throw Error('Unused English phrases in scripts/en.tsv — ' + unused.join(', '))
const dest = 'dist/LineScan-Workbench.html'
const enDest = 'dist/LineScan-Workbench-en.html'
await mkdir('dist', { recursive: true })
await writeFile(dest, html)
await writeFile(enDest, translated)
const tool = 'dist/LineScan-CLI.mjs'
const cli = await build({
  stdin: {
    contents: `import {cli} from './scripts/cli.mjs';await cli({signatures:__LR_SIGNATURES__,alignment:__ALIGNMENT__,ranges:__LR_RANGES__})`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  banner: {
    js: "import { createRequire } from 'node:module'; const require=createRequire(import.meta.url), __dirname=import.meta.dirname;",
  },
  bundle: true,
  write: false,
  minify: !debug,
  format: 'esm',
  metafile: true,
  target: 'node22',
  charset: 'utf8',
  legalComments: 'none',
  define,
})
checkImports(cli.metafile)
const program = cli.outputFiles[0].text + '\n/*\n' + legal(true).replaceAll('*/', '* /') + '\n*/\n'
await writeFile(tool, program)
const artifacts = [
  [dest, html],
  [enDest, translated],
  [tool, program],
]
if (process.argv.includes('--examples')) {
  globalThis.__WORKBENCH_VERSION__ = version
  const { writeExamples } = await import('./examples.mjs')
  artifacts.push(...(await writeExamples(version)))
}
const sums = artifacts.map(([path, body]) => {
  const digest = createHash('sha256').update(body).digest('hex')
  console.log(path, (Buffer.byteLength(body) / 1e6).toFixed(2) + ' MB', digest)
  return digest + '  ' + path.slice(5) + '\n'
})
await writeFile('dist/SHA256SUMS.txt', sums.join(''))
