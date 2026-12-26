import { lineSchema } from './line-stream.ts'
import { stripFiles } from './strip.ts'
import { portable } from './numeric.ts'

/** Use the same strip as the measurement fixture. The artificial events
 * below exercise dropped rows, sample timing, encoder stalls and no returns. */
export async function exampleLines() {
  const files = stripFiles(2)
  const first = 35840
  const lines: string[] = []
  let n = 0
  for (let i = 0; i < files.length; i += 2) {
    const image = portable(await files[i].file.arrayBuffer())
    const z = portable(await files[i + 1].file.arrayBuffer())
    const columns = image.width
    if (!i)
      lines.push(
        JSON.stringify({
          schema: lineSchema,
          first,
          columns,
          image: 8,
          height: true,
          timestamp_us: true,
          encoder: true,
        }),
      )
    for (let y = 0; y < image.height; y++, n++) {
      if (n >= 380 && n <= 382) continue
      const start = y * columns
      lines.push(
        JSON.stringify({
          seq: first + n,
          timestamp_us: 5000 * n + (n >= 256 ? 15000 : 0),
          encoder: 4 * (n === 550 ? n - 1 : n),
          image: Array.from(image.data.subarray(start, start + columns)),
          height:
            n >= 121 && n <= 128
              ? null
              : Array.from(z.data.subarray(start, start + columns), v => Math.round(v * 100) / 100),
        }),
      )
    }
  }
  lines.push(JSON.stringify({ end: first + n - 1 }))
  return new File([lines.join('\n') + '\n'], 'strip.lsw.jsonl', { type: 'application/x-ndjson' })
}
