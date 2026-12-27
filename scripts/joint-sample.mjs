import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pairedFrame, profileSuite, saveProfiles } from './profile-fixture.mjs'

export const jointScale = { column: 0.1, pitch: 0.15, z: 1 }
export const jointSpec = () => ({
  tool: 'joint',
  channel: 'height',
  pins: [16, 48, 144, 176],
  seam: { sign: 1, level: 0.2 },
  start: 0,
  end: 512,
})
export const jointLimits = [
  ['板间间隙', 'gap', 2.9, 3.5],
  ['右板面差', 'flush', -0.25, 0.25],
  ['两侧夹角', 'angle', null, 2],
]
export const jointTruth = {
  '01-fit': {},
  '02-shift': {
    wide: [111, 145],
    raised: [201, 241],
    narrow: [286, 332],
    low: [358, 387],
    tilt: [431, 475],
    brief: [489, 489],
  },
  '03-review': { missing: [61, 83], split: [198, 211], flat: [279, 300], dirty: [370, 383] },
}

// Construct the two sensor returns independently of the measurement code.
// Their nominal lip positions are at ±gap/2 when the depth is 0.2 mm.
export function jointSample() {
  const files = {},
    w = 192,
    h = 128
  for (const [name, events] of Object.entries(jointTruth)) {
    for (let f = 0; f < 4; f++) {
      const image = new Uint8Array(w * h),
        z = new Float32Array(w * h)
      for (let k = 0; k < h; k++) {
        const line = f * h + k
        const event = key => events[key] && line >= events[key][0] && line <= events[key][1]
        const gap = event('narrow') ? 2.55 : event('wide') || event('brief') ? 3.85 : 3.2
        const flush = event('raised') ? 0.61 : event('low') ? -0.53 : 0.07
        const tilt = event('tilt') ? 0.04 : 0.001
        const mean = 0.02 * Math.cos(line / 126)
        const center = 9.6 + 0.42 * Math.sin(line / 55) + 0.035
        for (let j = 0; j < w; j++) {
          const x = 0.1 * j - center,
            side = x < 0 ? -1 : 1,
            slope = mean + side * tilt
          let recess = Math.max(0, Math.min(2, 0.2 + 2 * (gap / 2 - Math.abs(x))))
          if (event('split') && Math.abs(x) < 0.4) recess = 0
          if (event('flat')) recess = 0
          const dirt = event('dirty') && j === 32 ? 0.55 : 0
          const surface = 12 + slope * x + (side * flush) / 2
          z[(h - k - 1) * w + j] =
            event('missing') && j >= 92 && j < 97 ? NaN : surface - recess * Math.hypot(1, slope) + dirt
          image[k * w + j] = Math.round(159 + side * 16 - 55 * recess + 5 * Math.sin(0.25 * j + 0.3 * k))
        }
      }
      pairedFrame(files, name + '/panel_' + (51 + f), w, h, z, image)
    }
  }
  return files
}
export const jointSuite = ds => profileSuite(ds, '板件接缝', jointLimits, jointSpec, jointScale)
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await saveProfiles('joint', jointSample(), jointTruth, jointSuite)
