import type { PullPreview } from './issues.ts'

// Group only complete patches. Caller can always display the raw diff on an unfamiliar format.
export function reviewFiles({ files, diff }: Pick<PullPreview, 'files' | 'diff'>) {
  const blocks = diff.split(/(?=^diff --git )/m)
  if (files.length !== blocks.length || !diff.startsWith('diff --git ')) return []
  return blocks.map((text, i) => {
    const start = text.search(/^@@ /m)
    const changes = start < 0 ? '' : text.slice(start)
    return {
      path: files[i],
      text,
      add: changes.match(/^\+/gm)?.length ?? 0,
      remove: changes.match(/^-/gm)?.length ?? 0,
    }
  })
}
