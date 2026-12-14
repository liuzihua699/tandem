import type { Viewport, XYPosition } from '@xyflow/react'

type Card = { id: string; position: XYPosition; width?: number; height?: number }
type Size = { width: number; height: number }
export type Camera = Viewport & Size & { anchor: string; point: XYPosition }

export function readCamera(raw: string | null, maxZoom: number): Camera | undefined {
  if (!raw) return
  try {
    const c = JSON.parse(raw)
    if (
      typeof c?.anchor === 'string' &&
      [c.x, c.y, c.zoom, c.width, c.height, c.point?.x, c.point?.y].every(Number.isFinite) &&
      c.width > 0 &&
      c.height > 0 &&
      c.zoom >= 0.1 &&
      c.zoom <= maxZoom
    )
      return c
  } catch {
    /* An unreadable preference is equivalent to first use. */
  }
}

const center = (n: Card) => ({ x: n.position.x + (n.width ?? 0) / 2, y: n.position.y + (n.height ?? 0) / 2 })

// Keep a reference card so ELK can move a whole branch without losing the user's place.
export function rememberView(nodes: Card[], size: Size, v: Viewport): Camera | undefined {
  if (!nodes.length || !size.width || !size.height) return
  const x = (size.width / 2 - v.x) / v.zoom,
    y = (size.height / 2 - v.y) / v.zoom
  const distance = (n: Card) => (center(n).x - x) ** 2 + (center(n).y - y) ** 2
  const closest = nodes.reduce((a, b) => (distance(a) <= distance(b) ? a : b))
  return { ...v, ...size, anchor: closest.id, point: center(closest) }
}

export function restoreView(nodes: Card[], size: Size, saved?: Camera): Viewport | undefined {
  if (!saved) return
  const card = nodes.find(n => n.id === saved.anchor)
  if (!card) return
  const current = center(card)
  return {
    zoom: saved.zoom,
    x: saved.x + (size.width - saved.width) / 2 + (saved.point.x - current.x) * saved.zoom,
    y: saved.y + (size.height - saved.height) / 2 + (saved.point.y - current.y) * saved.zoom,
  }
}
