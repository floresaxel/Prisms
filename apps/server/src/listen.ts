/** Opening the API's port, on every address or on some (local-dev.ts: this computer's only). */
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { serve, type ServerType } from '@hono/node-server';

type Fetch = Parameters<typeof serve>[0]['fetch'];

export interface Listening {
  port: number;
  close(): Promise<void>;
}

/**
 * Listen on `hosts`, or everywhere without any. `localhost` is two addresses, and which of
 * them a program tries first is its own business, so both are opened. A computer without
 * one of them (no IPv6, say) goes without; a port somebody else has is an error.
 */
export async function listen(fetch: Fetch, port: number, hosts: readonly string[] | null): Promise<Listening> {
  const open: ServerType[] = [];
  let bound = port;
  const close = async () => {
    await Promise.all(open.map((s) => new Promise<void>((done) => s.close(() => done()))));
  };
  for (const hostname of hosts ?? [undefined]) {
    const server = serve({ fetch, port: bound, ...(hostname !== undefined && { hostname }) });
    try {
      if (!server.listening) await once(server, 'listening');
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (hosts !== null && hosts.length > 1 && (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT')) continue;
      await close();
      throw error;
    }
    open.push(server);
    bound = (server.address() as AddressInfo).port;
  }
  if (open.length === 0) throw new Error(`none of ${hosts!.join(', ')} is an address of this computer`);
  return { port: bound, close };
}
