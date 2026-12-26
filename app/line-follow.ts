import { check } from './model.ts'
import { LineStream, RecordText, streamSizeLimit, type SensorRow } from './line-stream.ts'

type Handle = Pick<FileSystemFileHandle, 'getFile'>
const stride = 512 * 1024
const changed = '记录被截短或改写，请重新选择文件'
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
export const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

/** The user must choose an append-only file. Browser snapshots can become
 * unreadable while the writer is active. Never advance on a failed read. */
export async function followFile(
  handle: Handle,
  signal: AbortSignal,
  stream: LineStream,
  accept: (row: SensorRow) => void,
  refresh: () => void,
  interval = 180,
) {
  const reader = new RecordText()
  const seen: Blob[] = []
  let tail = new Uint8Array(),
    failures = 0
  while (true) {
    signal.throwIfAborted()
    const pos = reader.size
    let file: File, bytes: Uint8Array<ArrayBuffer>
    try {
      file = await handle.getFile()
      check(file.size >= pos, changed)
      check(file.size <= streamSizeLimit, '采集记录超过 256 MiB，请分段记录')
      if (file.size === pos) {
        if (stream.end === undefined) {
          await pause(interval)
          continue
        }
        bytes = new Uint8Array()
      } else {
        const block = file.slice(pos - tail.length, pos + stride)
        const data = new Uint8Array(await block.arrayBuffer())
        check(data.length === block.size && same(tail, data.subarray(0, tail.length)), changed)
        bytes = data.subarray(tail.length)
        tail = data.slice(-128)
      }
      failures = 0
    } catch (e) {
      if (!(e instanceof DOMException) || e.name !== 'NotReadableError' || ++failures > 20) throw e
      await pause(interval)
      continue
    }
    signal.throwIfAborted()
    if (bytes.length) seen.push(new Blob([bytes]))
    if (seen.length > 512) seen.splice(0, seen.length, new Blob(seen))
    for (const line of reader.push(bytes)) {
      const row = stream.accept(line)
      if (row) accept(row)
    }
    if (file.size === reader.size && reader.hasFooter)
      for (const line of reader.push(new Uint8Array(), true)) stream.accept(line)
    refresh()
    if (stream.end !== undefined) {
      check(file.size === reader.size, '结束标记后仍有数据')
      for (const line of reader.push(new Uint8Array(), true)) stream.accept(line)
      stream.finish()
      // Verify all previewed bytes against one final file snapshot before
      // handing it off for full-resolution analysis. Avoid a second full buffer.
      const history = new Blob(seen)
      const final = await handle.getFile()
      check(final.size === history.size, changed)
      for (let start = 0; start < final.size; start += stride) {
        signal.throwIfAborted()
        const read = async (f: Blob) =>
          new Uint8Array(await f.slice(start, start + stride).arrayBuffer())
        const [a, b] = await Promise.all([read(history), read(final)])
        check(same(a, b), changed)
      }
      return final
    }
    if (file.size === reader.size) await pause(interval)
    else await pause(0)
  }
}
