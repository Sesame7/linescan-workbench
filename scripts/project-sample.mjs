import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Engine } from '../app/data.ts'
import { projectIdentity } from '../app/evidence.ts'
import { originOf } from '../app/notes.ts'
import { projectSchema, checkedProject, projectFile } from '../app/project.ts'
import { packProject } from '../app/project-pack.ts'
import { version, lineCount } from '../app/model.ts'
import { jointSample, jointSuite } from './joint-sample.mjs'

export async function projectSample() {
  const engine = new Engine()
  const files = Object.entries(jointSample()).map(([path, data]) => ({
    path,
    file: new File([data], path.split('/').at(-1)),
  }))
  const { groups } = await engine.index(files)
  const args = { id: 1 }
  const ds = await engine.open(args)
  const batch = jointSuite(ds),
    plan = batch.tasks[0].plan
  // Projects preserve their editable labels across languages. Let the viewer
  // show the translated metric beside each stable drawing symbol.
  batch.name = 'Panel 01–03'
  for (const task of batch.tasks)
    task.name = { gap: 'W', flush: 'Δh', angle: 'α' }[task.plan.action.rule.metric]
  const p = checkedProject(
    {
      schema: projectSchema,
      version,
      source: originOf(ds, args),
      digest: await projectIdentity(engine),
      settings: { ...ds.defaults, ...plan.settings },
      scale: plan.scale,
      mode: 'height',
      plan,
      batch,
      grid: { line: lineCount(ds) / 2, col: ds.cols / 2, zoom: 1, mix: 'split', amount: 0.5 },
      notes: [],
    },
    ds,
  )
  return packProject(
    engine,
    projectFile(p),
    groups.map(g => g.id),
  )
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const zip = await projectSample()
  await mkdir('work', { recursive: true })
  await writeFile('work/panel.lsw-project.zip', zip.stream())
  console.log('work/panel.lsw-project.zip', zip.size)
}
