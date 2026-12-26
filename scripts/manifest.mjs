import { readFile } from 'node:fs/promises'

// The checked-in filenames do not contain CSV quoting or commas.
const csv = await readFile(new URL('../datasets/20240301/files.csv', import.meta.url), 'utf8')
export const files = csv
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map(row => row.split(','))
export const signatures = Object.fromEntries(
  files
    .filter(row => row[2] === 'gray')
    .map(([dir, , , , , sha, path]) => [path.split('/').at(-1), [dir, sha]]),
)
export const ranges = Object.fromEntries(
  files.filter(row => row[2] === 'R').map(([dir, frame, , , , sha]) => [sha, [dir, frame]]),
)
if (Object.keys(signatures).length !== 202 || Object.keys(ranges).length !== 203 || files.length !== 608)
  throw Error('Unexpected LR manifest')
export const alignment = JSON.parse(
  await readFile(new URL('../assets/registration.json', import.meta.url), 'utf8'),
)
