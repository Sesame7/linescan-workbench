import { readFile, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

export function pairedFrame(files, key, w, h, z, img) {
  const frame = (header, array) =>
    new Uint8Array(Buffer.concat([Buffer.from(header), Buffer.from(array.buffer)]))
  files[key + '_height.pfm'] = frame(`Pf\n${w} ${h}\n-1.0\n`, z)
  files[key + '_gray.pgm'] = frame(`P5\n${w} ${h}\n255\n`, img)
}

export function profileSuite(ds, title, limits, spec, scale) {
  return suiteOf(
    title,
    limits.map(([name, metric, low, high]) => ({
      name,
      plan: makePlan(ds, { ...ds.defaults, step: scale.column, pitch: scale.pitch }, scale, {
        kind: 'series',
        spec: spec(),
        rule: { metric, low, high, minValid: 95, consecutive: 3 },
      }),
    })),
  )
}

export async function saveProfiles(base, files, truth, makeSuite) {
  const data = zipSync({ ...files, 'truth.json': new TextEncoder().encode(toJSON(truth)) }, { level: 5 })
  const path = process.argv[2] ?? 'work/' + base + '-scenes.zip'
  await writeFile(path, data)
  const e = new Engine()
  const index = await e.index([{ path: base + '.zip', file: new Blob([data]) }])
  const suite = makeSuite(await e.open({ id: 0 }))
  suite.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  for (const t of suite.tasks) t.plan.version = suite.version
  await writeFile(new URL('../docs/plans/' + base + '.lsw.json', import.meta.url), toJSON(suite))
  console.log(
    path,
    data.length,
    index.groups.map(g => g.caption),
  )
}
