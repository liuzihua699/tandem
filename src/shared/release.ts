import { versionParts } from './version.ts'

// The private counterpart is held only by the main-branch GitHub release environment.
export const releaseKey = 'MCowBQYDK2VwAyEA0Pe1J4JHe/pL3H5qOgm4JHwALhCqm/haMCTQ+8sfIbE='
export const releaseRepo = 'liuzihua699/tandem'
export const releaseURL = 'https://github.com/' + releaseRepo + '/releases'
export type Release = { version: string; sha256: string; size: number }
export function zipName(version: string) {
  versionParts(version)
  return 'Tandem-' + version + '-win-x64.zip'
}
export function signedPayload({ version, sha256, size }: Release) {
  return Buffer.from([releaseRepo, 'v' + version, zipName(version), String(size), sha256, ''].join('\n'))
}
