/** V-26: the desktop app may talk to the server it was built for, and to nobody else. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// @ts-expect-error a plain script, no types
import { serverSources, withServers } from '../scripts/build.mjs';

const conf = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src-tauri/tauri.conf.json'), 'utf8')) as {
  app: { withGlobalTauri: boolean; security: { csp: string; devCsp: string } };
};
const directive = (csp: string, name: string) => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(csp)?.[1];
const env = { VITE_API_URL: 'https://prisms.example.com', VITE_POWERSYNC_URL: 'https://sync.example.com/powersync' };

describe('the content security policy', () => {
  it('names no server by itself, and lets no whole scheme in', () => {
    expect(directive(conf.app.security.csp, 'connect-src')).toBe("'self' ipc: http://ipc.localhost");
    expect(conf.app.withGlobalTauri).toBe(false);
  });

  it('is built with the two servers in it', () => {
    const csp = withServers(conf.app.security.csp, serverSources(env)) as string;
    expect(directive(csp, 'connect-src')).toBe("'self' ipc: http://ipc.localhost https://prisms.example.com wss://prisms.example.com https://sync.example.com wss://sync.example.com");
    // and is otherwise the one in the file
    expect(csp.replace(/connect-src [^;]*/, '')).toBe(conf.app.security.csp.replace(/connect-src [^;]*/, ''));
  });

  it('is not built without knowing them, or for one that is not encrypted', () => {
    expect(() => serverSources({})).toThrow(/VITE_API_URL is not set/);
    expect(() => serverSources({ ...env, VITE_POWERSYNC_URL: undefined })).toThrow(/VITE_POWERSYNC_URL is not set/);
    expect(() => serverSources({ ...env, VITE_API_URL: 'http://prisms.example.com' })).toThrow(/https/);
    expect(serverSources({ VITE_API_URL: 'http://localhost:3001', VITE_POWERSYNC_URL: 'http://localhost:8080' })).toContain('ws://localhost:8080');
  });

  it('is as strict about frames and forms while developing', () => {
    for (const csp of Object.values(conf.app.security)) {
      expect(directive(csp, 'frame-ancestors')).toBe("'none'");
      expect(directive(csp, 'form-action')).toBe("'self'");
      expect(directive(csp, 'object-src')).toBe("'none'");
    }
  });
});
