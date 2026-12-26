import { readFile } from 'node:fs/promises'
import * as data from './manifest.mjs'
globalThis.__WORKBENCH_VERSION__ = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
).version
const { cli } = await import('./cli.mjs')
await cli(data)
