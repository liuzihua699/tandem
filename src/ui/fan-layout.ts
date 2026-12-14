import type { Step } from '../shared/types.ts'

type Point = { x: number; y: number }
export const smallCard = { width: 216, height: 98 }
const maxColumns = 3,
  gap = 26,
  row = 48
// Wrap a wide fan of sibling nodes into rows, leaving unrelated or custom wiring to ELK.
// Apply this only to a stage that consists of these siblings and a single chain of decisions.
export function fanLayout(steps: Step[]) {
  const documents = steps.filter(s => s.document)
  const withSpec = !!documents.length
  const parallel = withSpec
    ? documents
    : steps.filter(s => ['read', 'repository', 'meeting'].includes(s.kind))
  if (parallel.length < 3 || (!withSpec && !parallel.some(s => s.kind === 'repository'))) return
  const ids = new Set(steps.map(s => s.id))
  const local = (s: Step) => s.deps.filter(id => ids.has(id))
  const head = withSpec ? steps.find(s => s.id === 'spec') : undefined
  if (withSpec && (!head || local(head).length)) return
  if (
    parallel.some(s => (withSpec ? local(s).length !== 1 || local(s)[0] !== head!.id : local(s).length > 0))
  )
    return
  const tail = steps.filter(s => s !== head && !parallel.includes(s))
  const sink = tail.find(s => parallel.every(n => s.deps.includes(n.id)))
  if (!sink || local(sink).some(id => id !== head?.id && !parallel.some(n => n.id === id))) return
  const chain = [sink]
  while (chain.length < tail.length) {
    const next = tail.filter(
      s => !chain.includes(s) && local(s).length === 1 && local(s)[0] === chain.at(-1)?.id,
    )
    if (next.length !== 1) return
    chain.push(next[0])
  }
  const columns = parallel.length === 4 ? 2 : maxColumns
  const rows = Math.ceil(parallel.length / columns)
  const { width, height } = smallCard
  const pitch = height + row
  const center = ((columns - 1) * (width + gap)) / 2
  const points: Record<string, Point> = {}
  const routes: Record<string, { via: number }> = {}
  if (head) points[head.id] = { x: center, y: 0 }
  let start = 0
  for (let i = 0; i < rows; i++) {
    const count = Math.ceil((parallel.length - start) / (rows - i))
    // Keep document research and meeting notes together above the repository readers.
    const n =
      !head &&
      parallel.length === 5 &&
      i === 0 &&
      parallel[0]?.kind === 'read' &&
      parallel[1]?.kind === 'meeting'
        ? 2
        : count
    for (let j = 0; j < n; j++) {
      const id = parallel[start++].id
      const x = center + (j - (n - 1) / 2) * (width + gap)
      points[id] = { x, y: (Number(!!head) + i) * pitch }
      if (head && i > 0) routes[head.id + '__' + id] = { via: -19 }
      if (i < rows - 1) routes[id + '__' + sink.id] = { via: 2 * center + width + 19 }
    }
  }
  chain.forEach((s, i) => {
    points[s.id] = { x: center, y: (Number(!!head) + rows + i) * pitch }
  })
  return {
    points,
    routes,
    head: head?.id,
    sink: sink.id,
    last: chain.at(-1)!.id,
    portal: { x: center, y: (Number(!!head) + rows + chain.length) * pitch },
  }
}
