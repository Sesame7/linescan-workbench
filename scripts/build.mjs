import { build, transform } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { signatures, ranges, alignment } from './manifest.mjs'
import { sampleData } from './sample-data.mjs'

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
const bundle = async entry => {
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
    define,
    supported: { 'inline-script': true },
    metafile: true,
  })
  if (entry === 'main') {
    const decoder = Object.keys(result.metafile.inputs).find(file =>
      /^app\/(?:data|catalog|laz|images)\.ts$/.test(file),
    )
    if (decoder) throw Error('Decoder must stay in the worker: ' + decoder)
  }
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
}
const [app, worker] = await Promise.all([bundle('main'), bundle('worker')])
const styles = await transform(
  (
    await Promise.all(
      ['style', 'controls', 'tools', 'process', 'series', 'batch', 'line', 'registration'].map(name =>
        read('app/' + name + '.css'),
      ),
    )
  ).join('\n'),
  {
    loader: 'css',
    minify: !debug,
  },
)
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
const layout = await read('app/index.html')
const icon = layout
  .match(/<svg\b[^>]*>[\s\S]*?<\/svg>/)?.[0]
  .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
if (!icon) throw Error('Missing application icon')
const fields = {
  VERSION: version,
  ICON: Buffer.from(icon).toString('base64'),
  APP: app,
  WORKER: worker,
  SAMPLE: demo.packed.toString('base64'),
  CSS: styles.code,
  LICENSES: licenses.join('\n').replaceAll('--', '- -'),
}
const html = layout.replace(/@@([A-Z]+)@@/g, (_, name) => {
  if (!Object.hasOwn(fields, name)) throw Error('Unknown template field ' + name)
  return fields[name]
})
const dest = 'dist/LineScan-Workbench.html'
await mkdir('dist', { recursive: true })
await writeFile(dest, html)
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
  target: 'node22',
  charset: 'utf8',
  legalComments: 'none',
  define,
})
const program =
  cli.outputFiles[0].text + '\n/*\n' + licenses.join('\n').replaceAll('*/', '* /') + '\n*/\n'
await writeFile(tool, program)
const sums = [
  [dest, html],
  [tool, program],
].map(([path, body]) => {
  const digest = createHash('sha256').update(body).digest('hex')
  console.log(path, (Buffer.byteLength(body) / 1e6).toFixed(2) + ' MB', digest)
  return digest + '  ' + path.slice(5) + '\n'
})
await writeFile('dist/SHA256SUMS.txt', sums.join(''))
