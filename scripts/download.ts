/** Storage URLs use the public origin; inside Docker go through the service name. */
export async function download(url: string) {
  const target = new URL(url)
  if (process.env.CONVEX_URL) {
    const internal = new URL(process.env.CONVEX_URL)
    target.protocol = internal.protocol
    target.host = internal.host
  }
  const response = await fetch(target, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`PDF introuvable (HTTP ${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}
