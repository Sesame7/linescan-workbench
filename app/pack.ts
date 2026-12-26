import { Zip, ZipDeflate } from 'fflate'

/** Build stored or deflated downloads in small chunks. A throwing progress
 * callback (e.g. when the user cancels) aborts before the next chunk. */
export async function pack(
  files: [string, Blob][],
  progress?: (done: number, total: number) => void,
  mime = 'application/zip',
) {
  const parts: BlobPart[] = []
  let error: Error | null = null
  const zip = new Zip((err, bytes) => {
    if (err) error = err
    else parts.push(bytes as Uint8Array<ArrayBuffer>)
  })
  let last = performance.now(),
    n = 0
  for (const [name, file] of files) {
    const entry = new ZipDeflate(name, { level: 3 })
    zip.add(entry)
    for (let offset = 0; offset < file.size; offset += 256 * 1024) {
      entry.push(new Uint8Array(await file.slice(offset, offset + 256 * 1024).arrayBuffer()))
      if (error) throw error
      if (performance.now() - last > 32) {
        await new Promise<void>(r => setTimeout(r, 0))
        progress?.(n, files.length)
        last = performance.now()
      }
    }
    entry.push(new Uint8Array(), true)
    n++
  }
  zip.end()
  if (error) throw error
  progress?.(n, files.length)
  return new Blob(parts, { type: mime })
}
