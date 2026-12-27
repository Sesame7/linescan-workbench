import { Engine, type Signatures } from './data.ts'
import { inventory } from './inventory.ts'
import { packProject, unpackProject } from './project-pack.ts'
import { previewPair } from './point-pair.ts'
import { register } from './registration.ts'
import { differenceFile } from './registration-output.ts'
import { train } from './training.ts'
import { inspectMasks } from './masks.ts'
import { inspectFlat } from './flat-field.ts'
import { evidence, verifyNote, projectIdentity } from './evidence.ts'
import { makeCloud } from './cloud.ts'
import { extract } from './extract.ts'
import { organizedPCD } from './pcd-output.ts'
import { scanCSV } from './scan-output.ts'
import { simulation } from './simulation.ts'
import { originals } from './ply-output.ts'
import { makeMesh } from './mesh.ts'
import { transect } from './transect.ts'
import { slice } from './slice.ts'
import { check, localPoint, message, readPoint, type RequestMessage, type Points } from './model.ts'
import { acquiredPoint } from './provenance.ts'
import { pixels } from './pixels.ts'
import { getRegion } from './analysis.ts'
import { inspectScan } from './inspection.ts'
import { sweep } from './sweep.ts'
import { contourReference } from './contour-reference.ts'
import { inspectSurface } from './surface.ts'
import { learnFeature, locateFeatures } from './feature.ts'
import { traceLaser } from './laser.ts'
import { fitLaser } from './laser-standard.ts'
import { runGroup, regenerate } from './batch.ts'
import { alignChannels } from './alignment.ts'
import { inspectTiming } from './timing.ts'
import { refine } from './refine.ts'
import { planeInBox } from './plane.ts'
import { processPoints } from './processing.ts'
import type { Calibration } from './register.ts'

declare const __LR_SIGNATURES__: Signatures
declare const __ALIGNMENT__: Calibration
declare const __LR_RANGES__: Signatures
let engine = new Engine(__LR_SIGNATURES__, __ALIGNMENT__, __LR_RANGES__)
const prepared = new Map<number, Engine>()
// Track live jobs, not cancellation messages. A late cancel for an already
// completed request must never evict the cancellation of a different one.
const live = new Set<number>()
async function handle(req: RequestMessage) {
  const { id } = req
  function send(value: unknown, transfer: Transferable[] = []) {
    if (!live.has(id)) {
      if (value instanceof ImageBitmap) value.close()
      return
    }
    self.postMessage({ id, value }, { transfer })
  }
  function progress(done: number, total: number) {
    if (!live.has(id)) throw new Error('已取消')
    self.postMessage({ id, progress: [done, total] })
  }
  switch (req.kind) {
    case 'inventory':
      return send(await inventory(engine, req.args, progress))
    case 'identity':
      return send(await projectIdentity(engine, progress))
    case 'packProject':
      return send(await packProject(engine, req.args.project, req.args.groups, progress))
    case 'unpackProject':
      return send(await unpackProject(engine, req.args.file, progress))
    case 'flat': {
      const r = await inspectFlat(engine, req.args, progress)
      return send(r, [r.data.buffer])
    }
    case 'pairPreview': {
      const pair = await previewPair(engine, req.args.reference)
      return send(pair, [
        pair.current.xyz.buffer,
        pair.current.ids.buffer,
        pair.reference.xyz.buffer,
        pair.reference.ids.buffer,
      ])
    }
    case 'register': {
      const result = await register(engine, req.args, progress)
      return send(
        result,
        [result.current.view!, result.reference.view!].flatMap(v => Object.values(v).map(a => a.buffer)),
      )
    }
    case 'differenceFile':
      return send(await differenceFile(engine, req.args, progress))
    case 'train':
      return send(await train(engine, req.args.ids, progress))
    case 'masks': {
      const masks = await inspectMasks(engine, req.args.all, progress)
      return send(masks, masks.current ? [masks.current.buffer] : [])
    }
    case 'evidence':
      return send(await evidence(engine, req.args, progress))
    case 'slice': {
      check(engine.points, '剖切需要独立三维文件')
      const s = await slice(engine.points, req.args, progress)
      return send(s, [s.xyz.buffer, s.ids.buffer])
    }
    case 'originals':
      check(engine.points, '没有原始点云')
      return send(originals(engine.points))
    case 'extract':
      return send(await extract(engine, req.args, progress))
    case 'scanCSV':
      return send(await scanCSV(engine, req.args, progress))
    case 'pcd':
      return send(await organizedPCD(engine, req.args, progress))
    case 'simulation':
      return send(await simulation(engine, req.args, progress))
    case 'timing':
      return send(await inspectTiming(engine, req.args, progress))
    case 'align':
      return send(await alignChannels(engine, req.args, progress))
    case 'batch':
      return send(await runGroup(engine, req.args, progress))
    case 'regenerate':
      return send(await regenerate(engine, req.args, progress))
    case 'learnFeature':
      return send(await learnFeature(engine, req.args, progress))
    case 'fitLaser':
      return send(await fitLaser(engine, req.args, progress))
    case 'laser': {
      const r = await traceLaser(engine, req.args, progress)
      return send(r, [r.positions.buffer, r.peaks.buffer, r.widths.buffer, r.flags.buffer])
    }
    case 'locateFeatures':
      return send(await locateFeatures(engine, req.args, progress))
    case 'surface': {
      const result = await inspectSurface(engine, req.args, progress)
      return send(result, [
        result.delta.buffer,
        result.mask.buffer,
        ...(result.overlap ? [result.overlap.map.buffer] : []),
      ])
    }
    case 'refine': {
      const result = await refine(engine, req.args, progress)
      return send(result, result.mask ? [result.mask.buffer] : [])
    }
    case 'contourReference':
      return send(await contourReference(engine, req.args, progress))
    case 'sweep': {
      const series = await sweep(engine, req.args, progress)
      return send(series, [
        series.coverage.buffer,
        series.failure.buffer,
        ...[
          series.offsets,
          series.matches,
          series.leftEdges,
          series.rightEdges,
          series.extremeCols?.low,
          series.extremeCols?.high,
        ].flatMap(a => (a ? [a.buffer] : [])),
        ...series.values.map(v => v.buffer),
      ])
    }
    case 'process': {
      const result = await processPoints(req.args, progress, true)
      return send(result, [result.xyz.buffer, result.labels.buffer])
    }
    case 'plane': {
      return send(await planeInBox(engine, req.args, progress))
    }
    case 'inspect': {
      const { settings, criteria } = req.args
      return send(await inspectScan(engine, settings, criteria, progress))
    }
    case 'index':
      return send(
        await engine.index(
          req.args.items,
          req.args.demo,
          req.args.reference,
          req.args.gauge,
          req.args.strip,
        ),
      )
    case 'rawPreview': {
      const preview = await engine.previewRaw(req.args.id, req.args.layout)
      return send(preview, preview ? [preview.values.buffer] : [])
    }
    case 'open': {
      const next = await engine.select(req.args)
      const locatedPoint =
        req.args.locatePoint === undefined ? undefined : pointReading(next.points, req.args.locatePoint)
      if (req.args.verifyNote) await verifyNote(next, req.args.verifyNote, progress)
      if (req.args.verifyProject !== undefined) {
        check(
          (await projectIdentity(next, progress)) === req.args.verifyProject,
          '工程与当前数据内容不一致',
        )
      }
      if (!live.has(id)) return
      // Keep the previous source until the UI acknowledges this exact, uncanceled selection.
      prepared.set(id, next)
      return send(locatedPoint ? { ...next.active, locatedPoint } : next.active)
    }
    case 'readings':
      check(req.args.ids.length <= 256, '一次最多选择 256 个点')
      return send(req.args.ids.map(i => pointReading(engine.points, i)))
    case 'probe':
      return send(await engine.probe(req.args.at, req.args.settings, req.args.other))
    case 'tile': {
      const { job, settings } = req.args
      const raster = job.other
        ? await engine.registered(job.frame)
        : await engine.layer(job.frame, job.channel)
      check(raster, '缺少对应帧')
      const p = pixels(raster, job, settings)
      const img = await createImageBitmap(new ImageData(p.data, p.width, p.height))
      return send(img, [img])
    }
    case 'transect':
    case 'section': {
      const out =
        req.kind === 'transect'
          ? await transect(engine, req.args, progress)
          : await engine.section(req.args.line, req.args.channel, req.args.settings)
      return send(out, [
        out.values.buffer,
        out.valid.buffer,
        ...[out.x, out.y, out.path?.sourceX, out.path?.frame, out.path?.row].flatMap(a =>
          a ? [a.buffer] : [],
        ),
      ])
    }
    case 'region': {
      const result = await getRegion(engine, req.args)
      return send(result, [result.data.buffer, result.counts.buffer])
    }
    case 'cloud': {
      const { area, settings, mesh } = req.args
      const cloud = mesh
        ? await makeMesh(engine, area, settings, mesh, progress)
        : await makeCloud(engine, area, settings, (n, t) => {
            if (t > 1 || !live.has(id)) progress(n, t)
          })
      const transfer: Transferable[] = [cloud.xyz.buffer]
      if (cloud.mesh) {
        transfer.push(cloud.mesh.faces.buffer)
        if (cloud.mesh.edits) transfer.push(cloud.mesh.edits.raw.buffer, cloud.mesh.edits.codes.buffer)
      }
      if (cloud.origin) transfer.push(cloud.origin.buffer)
      if (cloud.trace) transfer.push(cloud.trace.pixels.buffer, cloud.trace.pulses.buffer)
      if (cloud.sourceIds) transfer.push(cloud.sourceIds.buffer)
      if (cloud.rgb) transfer.push(cloud.rgb.buffer)
      if (cloud.intensity) transfer.push(cloud.intensity.buffer)
      if (cloud.light) transfer.push(cloud.light.buffer)
      if (cloud.texture) transfer.push(cloud.texture.samples.buffer)
      return send(cloud, transfer)
    }
  }
}
// Serialize changes of active set with reads. The UI only keeps one current view job in flight.
let pending = Promise.resolve()
self.onmessage = ({ data }: { data: RequestMessage | { cancel: number } | { accept: number } }) => {
  if ('cancel' in data) {
    prepared.delete(data.cancel)
    live.delete(data.cancel)
    return
  }
  if ('accept' in data) {
    pending = pending.then(() => {
      const next = prepared.get(data.accept)
      if (next) {
        engine = next
        prepared.delete(data.accept)
      }
    })
    return
  }
  live.add(data.id)
  const run = async () => {
    try {
      if (live.has(data.id)) await handle(data)
    } catch (error) {
      if (live.has(data.id)) self.postMessage({ id: data.id, error: message(error) })
    } finally {
      live.delete(data.id)
    }
  }
  // An inspection retains its own Engine reference and yields regularly. Do not queue
  // interaction or a new selection behind a long read of the previous recording.
  if (
    [
      'inspect',
      'inventory',
      'plane',
      'process',
      'sweep',
      'contourReference',
      'refine',
      'surface',
      'batch',
      'regenerate',
      'align',
      'flat',
      'masks',
      'pairPreview',
      'register',
      'differenceFile',
      'train',
      'extract',
      'scanCSV',
      'pcd',
      'simulation',
      'timing',
      'learnFeature',
      'locateFeatures',
      'laser',
      'fitLaser',
      'slice',
      'transect',
      'evidence',
    ].includes(data.kind)
  )
    void pending.then(run)
  else pending = pending.then(run)
}

function pointReading(p: Points | undefined, id: number) {
  const point = readPoint(p, id)
  if (p?.trace) point.acquisition = acquiredPoint(p.trace, localPoint(p, id))
  return point
}
