import { planRelease } from '../src/shared/version.ts'

type Published = { tag_name: string; target_commitish: string; draft: boolean; prerelease: boolean }

export function releaseDecision(
  input: { baseline: string; sha: string; labels: string[]; body: string },
  releases: Published[],
  alreadyIncluded: (tag: string) => boolean,
) {
  const stable = releases.filter(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name))
  if (stable.some(r => r.target_commitish === input.sha)) return null
  const plan = planRelease(
    input.baseline,
    stable.map(r => r.tag_name),
    input.labels,
    input.body,
  )
  const latest = stable.find(r => r.tag_name === 'v' + plan.base)
  if (latest && alreadyIncluded(latest.tag_name)) return null
  const existing = releases.find(r => r.tag_name === 'v' + plan.version)
  if (existing && (!existing.draft || existing.target_commitish !== input.sha || existing.prerelease))
    throw Error('该版本已被其他发布占用，请在 GitHub 核对。')
  return plan
}
