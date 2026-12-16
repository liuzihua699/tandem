import { createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { releaseKey, signedPayload, type Release } from '../src/shared/release.ts'

export function signRelease(release: Release, secret: string, expected = releaseKey) {
  const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' })
  const actual = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
  if (actual !== expected || key.asymmetricKeyType !== 'ed25519')
    throw Error('Unexpected release signing key')
  return sign(null, signedPayload(release), key)
}
