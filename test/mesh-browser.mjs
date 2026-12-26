import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pgm } from './helpers.mjs'
import { ply } from '../app/points.ts'

export async function exerciseMesh(
  page,
  { click, open, waitText, visible, content, save, size, photograph },
) {
  const w = 400,
    h = 240,
    n = w * h
  const field = pgm(w, h, (x, y) => {
    if ((x === w / 2 && y === h / 2) || (x === 38 && y < 80)) return 0
    const u = x - w / 2,
      v = y - h / 2,
      t = Math.hypot(u, v)
    const wave = 12 * Math.sin(x / 29) * Math.cos(y / 17)
    return Math.round(
      45 +
        wave +
        34 * Math.exp(-(((t - 60) / 15) ** 2)) +
        40 * Math.exp(-((t * t) / 580)) +
        4 * Math.cos(v / 4),
    )
  })
  await open(
    { name: 'press_height.pgm', mimeType: 'image/x-portable-graymap', buffer: Buffer.from(field) },
    'press_height.pgm',
  )
  await click('#display')
  const missing = 'input[data-param=missing]'
  await page.fill(missing, '0')
  await page.locator(missing).press('Enter')
  await click('#display')
  await click('[data-menu=saveMenu]')
  const cut = await save('#saveNative', 'stamp.npz')
  await open(cut, 'stamp.npz')
  await click('#display')
  assert.equal(await page.inputValue(missing), '0')
  await click('#display')
  await page.keyboard.press('g')
  await waitText('#cloudStats', '面')
  await click('#display')
  assert.equal(await page.inputValue('#meshChoice'), 'mesh')
  await page.fill('#meshJump', '20')
  await page.locator('#meshJump').press('Tab')
  await page.waitForSelector('#scene[aria-busy=false]')
  await page.selectOption('#meshSmooth', 'bilateral')
  await waitText('#cloudStats', '平滑')
  await click('#meshFill')
  await waitText('#cloudStats', '补点 1')
  await size(390, 844)
  await size(1440, 900)
  await click('#display')
  await photograph('surface-mesh')
  await click('[data-menu=saveMenu]')
  assert.ok((await content('#saveCloud')).includes('三角网'))
  const output = await save('#saveCloud', 'stamp.ply')
  const file = await readFile(output)
  const mesh = ply(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
  assert.equal(mesh.mesh.edits.filled, 1)
  assert.ok(mesh.mesh.edits.smoothed > 100)
  await open(output, 'stamp.ply')
  await waitText('#cloudStats', '补点 1')
  await click('#ruler')
  await waitText('#cloudStats', (n - 81).toLocaleString('en-US') + ' 点')
  assert.ok(!(await page.isEnabled('#cloudStats')))
  await click('#rulerClose')
  await click('#cloudStats')
  await waitText('#cloudStats', '面')
  await click('[data-menu=saveMenu]')
  const data = await readFile(await save('#saveNative', 'originals.ply'))
  const original = ply(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
  const raw = field.slice(-n).filter(z => z > 0)
  assert.equal(raw.length, original.total)
  for (let i = 0; i < raw.length; i++) assert.equal(original.xyz[i * 3 + 2], raw[i])
  await open(cut, 'stamp.npz')
  await page.keyboard.press('r')
  await waitText('#plotStats', '有效')
  await click('[data-menu=saveMenu]')
  await waitText('#saveNative', '选区')
  const roi = await save('#saveNative', 'native-region.npz')
  await open(roi, 'native-region.npz')
  await page.keyboard.press('i')
  await waitText('#drawerBody', '原始行列')
  assert.ok(!(await visible('#viewError')))
  await click('#info')
  console.log(
    'Native NPZ, cut mapping, surface mesh, PLY faces, original-only measurement and export OK',
  )
}
