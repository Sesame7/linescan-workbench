import type { Input, Methods, Task } from './model.ts'
type Pending = {
  opening: boolean
  validate?: (value: any) => void
  resolve: (value: any) => void
  reject: (reason: Error) => void
  progress?: (done: number, total: number) => void
  cleanup?: () => void
}
export const canceled = () => new DOMException('已取消', 'AbortError')
export const aborted = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'
export class Client {
  private worker: Worker
  private next = 0
  private pending = new Map<number, Pending>()
  private stopped = false
  constructor(demo = false) {
    const data = demo ? document.getElementById('example')!.textContent!.trim() : ''
    const code = `const __EXAMPLE__="${data}";\n` + document.getElementById('engine')!.textContent
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    this.worker = new Worker(url)
    URL.revokeObjectURL(url)
    this.worker.onerror = () => this.close(new Error('读取进程已停止，请重新打开数据'))
    this.worker.onmessage = ({ data }) => {
      const handler = this.pending.get(data.id)
      if (!handler) {
        if (data.value instanceof ImageBitmap) data.value.close()
        return
      }
      if (data.progress) {
        handler.progress?.(data.progress[0], data.progress[1])
        return
      }
      this.pending.delete(data.id)
      handler.cleanup?.()
      if (data.error) handler.reject(new Error(data.error))
      else {
        if (handler.opening) {
          try {
            handler.validate?.(data.value)
          } catch (error) {
            this.worker.postMessage({ cancel: data.id })
            handler.reject(error as Error)
            return
          }
          this.worker.postMessage({ accept: data.id })
        }
        handler.resolve(data.value)
      }
    }
  }
  call<K extends Task>(
    kind: K,
    args: Methods[K]['args'],
    signal?: AbortSignal,
    progress?: Pending['progress'],
    validate?: (result: Methods[K]['result']) => void,
  ) {
    return new Promise<Methods[K]['result']>((resolve, reject) => {
      if (this.stopped || signal?.aborted) {
        reject(canceled())
        return
      }
      const id = ++this.next
      const cancel = () => {
        this.pending.delete(id)
        this.worker.postMessage({ cancel: id })
        reject(canceled())
      }
      signal?.addEventListener('abort', cancel, { once: true })
      this.pending.set(id, {
        opening: kind === 'open',
        validate,
        resolve,
        reject,
        progress,
        cleanup: () => signal?.removeEventListener('abort', cancel),
      })
      try {
        this.worker.postMessage({ id, kind, args })
      } catch (err) {
        this.pending.delete(id)
        signal?.removeEventListener('abort', cancel)
        reject(err)
      }
    })
  }
  close(error: Error = canceled()) {
    this.stopped = true
    for (const p of this.pending.values()) {
      p.cleanup?.()
      p.reject(error)
    }
    this.pending.clear()
    this.worker.terminate()
  }
}

export function fromPicker(input: HTMLInputElement): Input[] {
  return Array.from(input.files ?? [], file => ({ file, path: file.webkitRelativePath || file.name }))
}
export async function readDrop(data: DataTransfer, signal: AbortSignal) {
  const result: Input[] = []
  const stack = Array.from(data.items, item => item.webkitGetAsEntry?.()).filter(
    (v): v is FileSystemEntry => !!v,
  )
  if (!stack.length) return Array.from(data.files, file => ({ file, path: file.name }))
  while (stack.length) {
    if (signal.aborted) throw canceled()
    const node = stack.pop()!
    if (node.name.startsWith('.') || node.name === '__MACOSX' || node.name === 'node_modules') continue
    if (node.isDirectory) {
      const dir = (node as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, error) => dir.readEntries(ok, error))
        if (!batch.length) break
        stack.push(...batch)
      }
    } else {
      const file = await new Promise<File>((ok, error) => (node as FileSystemFileEntry).file(ok, error))
      result.push({ file, path: node.fullPath.replace(/^\/+/, '') })
      if (result.length > 30000) throw new Error('文件太多，请选择更小的目录')
    }
  }
  return result
}
