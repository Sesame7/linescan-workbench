/** SHA-256 over exactly the supplied bytes (including any typed-array offset). */
export async function sha256(bytes: Uint8Array | ArrayBuffer) {
  const sum = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(sum), b => b.toString(16).padStart(2, '0')).join('')
}
