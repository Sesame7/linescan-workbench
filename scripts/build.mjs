import { build, transform } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { signatures, ranges, alignment } from './manifest.mjs'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const read = p => readFile(p, 'utf8')
const { version } = JSON.parse(await read('package.json'))
const data = await readFile('assets/bogie.bin')
const demo = JSON.parse(await read('assets/bogie.json'))
if (createHash('sha256').update(data).digest('hex') !== demo.sha256)
  throw Error('Example checksum failed')
const define = {
  __WORKBENCH_VERSION__: JSON.stringify(version),
  __ALIGNMENT__: JSON.stringify(alignment),
  __LR_SIGNATURES__: JSON.stringify(signatures),
  __LR_RANGES__: JSON.stringify(ranges),
  __EXAMPLE_WIDTH__: JSON.stringify(demo.width),
  __EXAMPLE_HEIGHT__: JSON.stringify(demo.height),
}
const debug = process.argv.includes('--debug')
const bundle = async entry => {
  const result = await build({
    entryPoints: ['app/' + entry + '.ts'],
    bundle: true,
    minify: !debug,
    write: false,
    format: 'iife',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    define,
    supported: { 'inline-script': true },
  })
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
}
const [app, worker] = await Promise.all([bundle('main'), bundle('worker')])
const styles = await transform(
  (
    await Promise.all(
      ['style', 'controls', 'tools', 'process', 'series'].map(name => read('app/' + name + '.css')),
    )
  ).join('\n'),
  {
    loader: 'css',
    minify: !debug,
  },
)
const licenses = await Promise.all(
  ['tiff', 'fast-png', 'iobuffer', 'fflate'].map(
    async pkg => pkg + '\n' + (await read('node_modules/' + pkg + '/LICENSE')),
  ),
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
  SAMPLE: data.toString('base64'),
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
const digest = createHash('sha256').update(html).digest('hex')
await writeFile('dist/SHA256SUMS.txt', digest + '  LineScan-Workbench.html\n')
console.log(dest, (Buffer.byteLength(html) / 1e6).toFixed(2) + ' MB', digest)
