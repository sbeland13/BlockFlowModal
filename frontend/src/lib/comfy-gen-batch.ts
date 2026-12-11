/**
 * Split `count` batch items across Modal workers. Each worker gets one
 * contiguous run of item indices, and worker loads differ by at most one.
 * One worker means one cold start: ComfyUI loads the models once and runs
 * the items one after another.
 */
export function splitBatch(count: number, workers: number): number[][] {
  if (count <= 0) return []
  const wanted = Number.isFinite(workers) ? Math.floor(workers) : 1
  const used = Math.min(count, Math.max(1, wanted))
  const base = Math.floor(count / used)
  const extra = count % used
  const chunks: number[][] = []
  let next = 0
  for (let w = 0; w < used; w++) {
    const size = base + (w < extra ? 1 : 0)
    chunks.push(Array.from({ length: size }, (_, k) => next + k))
    next += size
  }
  return chunks
}
