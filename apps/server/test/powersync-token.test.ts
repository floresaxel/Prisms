/**
 * V-19: the tokens the sync service checks. With EdDSA what it is given checks them and
 * cannot make one; with HS256 (the dev stack) nothing changes.
 */
import { createLocalJWKSet, decodeProtectedHeader, importJWK, jwtVerify, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { loadConfig, type PowersyncJwtConfig } from '../src/env';
import { createTokenSigner } from '../src/powersync-token';

const config: PowersyncJwtConfig = { secret: 'a secret of at least 32 bytes, or more', kid: 'dev', audience: 'prisms', ttlSeconds: 300, alg: 'EdDSA' };
const inFive = () => Math.floor(Date.now() / 1000) + 300;

describe('a sync token signed with EdDSA', () => {
  it('checks out against the published key', async () => {
    const signer = createTokenSigner(config);
    const token = await signer.sign('user-1', inFive());
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(signer.jwks!), { audience: 'prisms' });
    expect(payload.sub).toBe('user-1');
    expect(protectedHeader).toMatchObject({ alg: 'EdDSA', kid: signer.jwks!.keys[0]!.kid });
  });

  it('publishes the public half and nothing else', async () => {
    const [key, ...others] = createTokenSigner(config).jwks!.keys;
    expect(others).toEqual([]);
    expect(Object.keys(key!).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x']); // `d` would be the private one
    await expect(new SignJWT({}).setProtectedHeader({ alg: 'EdDSA' }).sign(await importJWK(key!, 'EdDSA'))).rejects.toThrow();
  });

  it('has the same key in every process, and another for another secret', async () => {
    const [a, again, b] = [config, { ...config }, { ...config, secret: `${config.secret}!` }].map((c) => createTokenSigner(c));
    expect(again!.jwks).toEqual(a!.jwks);
    expect(b!.jwks!.keys[0]!.kid).not.toBe(a!.jwks!.keys[0]!.kid);
    await expect(jwtVerify(await b!.sign('user-1', inFive()), createLocalJWKSet(a!.jwks!))).rejects.toThrow();
  });

  it('is not one signed with the shared secret, and the key does not give that away', async () => {
    const forged = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', kid: createTokenSigner(config).jwks!.keys[0]!.kid as string }).setSubject('victim').setAudience('prisms').setExpirationTime(inFive()).sign(new TextEncoder().encode(config.secret));
    await expect(jwtVerify(forged, createLocalJWKSet(createTokenSigner(config).jwks!))).rejects.toThrow();
  });
});

describe('a sync token signed with HS256', () => {
  it('is what it was, and publishes no key', async () => {
    const signer = createTokenSigner({ ...config, alg: undefined });
    expect(signer.jwks).toBeNull();
    const token = await signer.sign('user-1', inFive());
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256', kid: 'dev' });
    expect((await jwtVerify(token, new TextEncoder().encode(config.secret), { audience: 'prisms' })).payload.sub).toBe('user-1');
  });
});

describe('POWERSYNC_JWT_ALG', () => {
  const env = { BETTER_AUTH_SECRET: 'test-better-auth-secret-32-bytes-long', POWERSYNC_JWT_SECRET: 'test-powersync-secret-32-bytes-long!' };
  it('is HS256 unless said, and a typo stops the boot', () => {
    expect(loadConfig(env).powersync.alg).toBe('HS256');
    expect(loadConfig({ ...env, POWERSYNC_JWT_ALG: 'EdDSA' }).powersync.alg).toBe('EdDSA');
    expect(() => loadConfig({ ...env, POWERSYNC_JWT_ALG: 'none' })).toThrow(/POWERSYNC_JWT_ALG/);
  });

  it('a shared key that does not match only matters when there is one', () => {
    expect(() => loadConfig({ ...env, PS_JWT_K_B64URL: 'left-over' })).toThrow(/does not match/);
    expect(() => loadConfig({ ...env, PS_JWT_K_B64URL: 'left-over', POWERSYNC_JWT_ALG: 'EdDSA' })).not.toThrow();
  });
});
