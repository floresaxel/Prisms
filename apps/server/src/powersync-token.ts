/**
 * The short-lived tokens a device shows the sync service (§13): what signs them, and what
 * the sync service checks them with.
 *
 * HS256 is one shared secret: whoever can check a token can make one, for any account. So
 * the sync service, a third party's program open to the network, held a key to everyone's
 * rows. With EdDSA (V-19, and the default in docker-compose.prod.yml) it asks this server
 * for a PUBLIC key instead, at /.well-known/jwks.json, and can only check.
 *
 * The key pair is derived from the secret the API has anyway, so there is no file to keep
 * and no table to fill, and every instance of the API has the same one. Changing the secret
 * changes the key and its id: the sync service meets an id it does not know, and asks again.
 *
 * The dev stack stays with HS256 and the key in infra/powersync/powersync.yaml.
 */
import { createHash, createPrivateKey, createPublicKey, hkdfSync, type KeyObject } from 'node:crypto';

import { SignJWT, type JWK } from 'jose';

import type { PowersyncJwtConfig } from './env';

export interface TokenSigner {
  sign(userId: string, expiresAtSeconds: number): Promise<string>;
  /** The keys anyone may have; null when the only key is a shared secret. */
  jwks: { keys: JWK[] } | null;
}

/** An Ed25519 private key is 32 bytes behind this fixed PKCS #8 header (RFC 8410). */
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

function ed25519From(secret: string): KeyObject {
  const seed = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'prisms powersync ed25519 v1', 32));
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: 'der', type: 'pkcs8' });
}

export function createTokenSigner(config: PowersyncJwtConfig): TokenSigner {
  const claims = (userId: string, expiresAtSeconds: number) => new SignJWT({}).setSubject(userId).setAudience(config.audience).setIssuedAt().setExpirationTime(expiresAtSeconds);

  if ((config.alg ?? 'HS256') === 'HS256') {
    const key = new TextEncoder().encode(config.secret);
    return { jwks: null, sign: (userId, expires) => claims(userId, expires).setProtectedHeader({ alg: 'HS256', kid: config.kid }).sign(key) };
  }

  const key = ed25519From(config.secret);
  const { kty, crv, x } = createPublicKey(key).export({ format: 'jwk' });
  // RFC 7638: the key's own fingerprint, so a new key never goes by an old one's name
  const kid = createHash('sha256').update(JSON.stringify({ crv, kty, x })).digest('base64url');
  return {
    jwks: { keys: [{ kty, crv, x, kid, alg: 'EdDSA', use: 'sig' }] },
    sign: (userId, expires) => claims(userId, expires).setProtectedHeader({ alg: 'EdDSA', kid }).sign(key),
  };
}
