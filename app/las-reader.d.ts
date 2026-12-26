declare module '@qgustavor/las-reader/laz' {
  export function decodeChunkTable(
    data: Uint8Array,
    options: { variableChunks: boolean },
  ): {
    sizes: number[]
    counts: number[] | null
  }
  export function lazPerfBackend(options: { module: object }): Promise<{
    decodeChunk(chunk: {
      bytes: Uint8Array
      pointCount: number
      pointFormat: number
      recordLength: number
    }): Uint8Array
    close(): void
  }>
}
