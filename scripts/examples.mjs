// Only the named fixtures and checked-in plans below enter the public bundle.
// Keep working captures, training files and the original camera data separate.
import { readFile, writeFile } from 'node:fs/promises'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { version } from '../app/model.ts'
import { toJSON } from '../app/suite.ts'
import { exampleLines } from '../app/line-example.ts'
import { simulateFiles } from '../app/simulation.ts'
import { simulate } from './simulate.mjs'
import { projectSample } from './project-sample.mjs'
import { jointSample, jointTruth } from './joint-sample.mjs'
import { seamSample, weldTruth } from './seam-sample.mjs'
import { profileSet } from './extrusion.mjs'
import { rawFeed } from './raw-sample.mjs'
import { motionSample } from './motion-sample.mjs'
import { flatSample } from './flat-sample.mjs'
import { laserSample } from './laser.mjs'
import { planeFrames } from './laser-standards.mjs'
import { cloudSample } from './cloud-sample.mjs'
import { flange } from './map-sample.mjs'
import { flangeSet, flangePCD } from './maps.mjs'
import { textureSample } from './texture-sample.mjs'

const archive = (files, level = 4) => zipSync(files, { level, mtime: new Date(2024, 0, 1) })
const bytes = async blob => new Uint8Array(await blob.arrayBuffer())
const profiles = (files, truth) => archive({ ...files, 'truth.json': strToU8(toJSON(truth)) })

export async function writeExamples(release) {
  if (version !== release) throw Error('Unexpected sample version ' + version)
  const panel = archive(unzipSync(await bytes(await projectSample())))
  const record = await exampleLines()
  const capture = await simulate()
  const e = new Engine()
  await e.index([], false, false, false, true)
  await e.open({ id: 0 })
  const job = await readFile('docs/plans/strip.lsw-sim.json')
  const { files } = await simulateFiles(e, JSON.parse(job))
  const injected = {}
  for (const [name, blob] of files) injected[name] = await bytes(blob)
  const set = {
    'README.md': await readFile('docs/examples.md'),
    'NOTICE.md': await readFile('NOTICE.md'),
    LICENSE: await readFile('LICENSE'),
    'panel.lsw-project.zip': panel,
    'samples/scan-table.csv': await readFile('docs/samples/scan-table.csv'),
    ['samples/' + record.name]: await bytes(record),
    'samples/acquisition.zip': capture['acquisition.zip'],
    'samples/acquisition-truth.json': strToU8(capture['truth.json']),
    'samples/strip-simulation.zip': archive(injected),
    'samples/variable-feed.raw': rawFeed(),
    'samples/variable-feed.zip': archive(motionSample()),
    'samples/flat-field.zip': archive(flatSample()),
    'samples/laser-scenes.zip': archive(laserSample()),
    'samples/laser-standards.zip': archive(planeFrames()),
    'samples/joint-scenes.zip': profiles(jointSample(), jointTruth),
    'samples/weld-scenes.zip': profiles(seamSample(), weldTruth),
    'samples/extrusion.zip': archive(unzipSync(profileSet())),
    'samples/cloud-scenes.zip': archive(await cloudSample()),
    'samples/texture-scenes.zip': archive(textureSample()),
    'samples/flange_xyz.tiff': flange(),
    'samples/flange-pair.zip': archive(unzipSync(flangeSet())),
    'samples/flange.pcd': flangePCD(),
    'projects/strip.lsw-project.json': await readFile('docs/projects/strip.lsw-project.json'),
    'plans/strip.lsw-sim.json': job,
    'plans/commission.lsw.json': strToU8(capture['commission.lsw.json']),
    'plans/extrusion.csv': await readFile('docs/plans/extrusion.csv'),
  }
  for (const name of [
    'strip',
    'groove',
    'straight',
    'recording',
    'variable-feed',
    'encoder-cloud',
    'feed-holes',
    'raw-feed',
    'laser',
    'laser-standards',
    'laser-steps',
    'joint',
    'weld',
    'extrusion',
    'fixture',
    'flange',
    'flatness',
    'flatness-pcd',
  ]) {
    const path = 'plans/' + name + '.lsw.json'
    set[path] = await readFile('docs/' + path)
  }
  for (const [name, data] of Object.entries(set)) {
    if (!(data instanceof Uint8Array) || !data.length) throw Error('Empty sample ' + name)
  }
  const examples = archive(set)
  const outputs = [
    ['dist/panel.lsw-project.zip', panel],
    ['dist/LineScan-Examples.zip', examples],
  ]
  for (const [path, data] of outputs) await writeFile(path, data)
  return outputs
}
