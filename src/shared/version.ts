export const releaseLevels = ['patch', 'minor', 'major'] as const
export type ReleaseLevel = (typeof releaseLevels)[number]

const stable = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/
export function versionParts(version: string) {
  const match = stable.exec(version)
  if (!match || match.slice(1).some(n => Number(n) > 65535)) throw Error('无效的 Windows 正式版本号')
  return match.slice(1).map(Number)
}

export function compareVersions(a: string, b: string) {
  const [x, y, z] = versionParts(a)
  const [u, v, w] = versionParts(b)
  return x - u || y - v || z - w
}

export function releaseMarker(level: ReleaseLevel) {
  return '<!-- tandem-release:' + level + ' -->\n\n'
}

// Only the workbench's first line is meaningful. Examples quoted later in the description are inert.
export type ReleaseSetting = { level: ReleaseLevel; source: 'label' | 'marker' | 'default' }
export function releaseSetting(labels: string[], body = ''): ReleaseSetting {
  const marked = labels.map(s => s.toLowerCase()).filter(s => s.startsWith('release:'))
  if (marked.length > 1) throw Error('发布标签冲突。请只保留一个 release: 标签。')
  if (marked.length) {
    const level = releaseLevels.find(l => marked[0] === 'release:' + l)
    if (!level) throw Error('发布标签应为 release:patch、release:minor 或 release:major')
    return { level, source: 'label' }
  }
  const first = body.split(/\r?\n/, 1)[0]
  const level = releaseLevels.find(l => first === releaseMarker(l).trim())
  if (level) return { level, source: 'marker' }
  if (/^\s*<!--\s*tandem-release\b/i.test(first))
    throw Error('PR 首行发布标记无效，请修正或在 GitHub 指定发布标签。')
  return { level: 'patch', source: 'default' }
}

export function planRelease(baseline: string, published: string[], labels: string[], body = '') {
  versionParts(baseline)
  const { level } = releaseSetting(labels, body)
  const base = published
    .filter(t => t.startsWith('v') && stable.test(t.slice(1)))
    .reduce((prev, tag) => (compareVersions(tag.slice(1), prev) > 0 ? tag.slice(1) : prev), baseline)
  let [major, minor, patch] = versionParts(base)
  if (level === 'major') {
    major++
    minor = 0
    patch = 0
  } else if (level === 'minor') {
    minor++
    patch = 0
  } else patch++
  const version = [major, minor, patch].join('.')
  versionParts(version)
  return { base, level, version }
}
