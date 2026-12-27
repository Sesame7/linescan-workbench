// Avoid Array.from on multi-megabyte strings: decode directly into a single buffer.
export function binaryBytes(encoded: string) {
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
