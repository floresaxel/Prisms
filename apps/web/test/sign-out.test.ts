// @vitest-environment jsdom
/**
 * V-17: signing out when something goes wrong. The server cannot be told, or the local
 * database will not clear: neither may leave someone's data behind a sign-in form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const A = '01a2a953-8ac6-76a3-895d-5822a5240b98';

/** What the databases were told to do, in order. */
const did: string[] = [];
const dbs = { pending: 0, clears: true };
vi.mock('@powersync/web', () => ({
  PowerSyncDatabase: class {
    readonly name: string;
    constructor(opts: { database: { dbFilename: string } }) {
      this.name = opts.database.dbFilename;
    }
    getAll = async () => [{ n: dbs.pending }];
    disconnectAndClear = async () => {
      did.push(`clear ${this.name}`);
      if (!dbs.clears) throw new Error('the file is in use');
    };
    close = async () => void did.push(`close ${this.name}`);
  },
}));
vi.mock('@prisms/ui', async (original) => ({ ...(await original<object>()), readWholeTables: (db: unknown) => db, watchTablesFromSql: (db: unknown) => db }));

import { bootSession, signIn, signOut } from '../src/auth';
import { dbFor, dropDb } from '../src/powersync';
import { installMemoryStorage } from './util/memory-storage';

const requests: string[] = [];
let answer: (path: string) => Response | Promise<Response>;
beforeEach(() => {
  did.length = 0;
  requests.length = 0;
  Object.assign(dbs, { pending: 0, clears: true });
  installMemoryStorage();
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url.replace(/^.*\/api\/auth\//, ''));
    return answer(url);
  });
  answer = (url) => Response.json(url.endsWith('get-session') ? { user: { id: A, email: 'a@prisms.test', name: 'A' } } : { user: { id: A, email: 'a@prisms.test', name: 'A' } });
});
afterEach(() => vi.unstubAllGlobals());

describe('telling the server', () => {
  it('counts only when it has heard', async () => {
    expect(await signOut()).toBe(true);
    answer = () => new Response('no', { status: 500 });
    expect(await signOut()).toBe(false);
    answer = () => Promise.reject(new TypeError('offline'));
    expect(await signOut()).toBe(false);
    answer = () => new Response(null, { status: 401 }); // there was no session left to end
    expect(await signOut()).toBe(true);
  });

  it('is made up for on the next visit, and until then nobody is signed in', async () => {
    answer = () => Promise.reject(new TypeError('offline'));
    await signOut();
    // the cookie is still good, and the page is loaded again
    expect(await bootSession()).toEqual({ kind: 'signed-out' });
    requests.length = 0;
    let ended = false;
    answer = (url) => {
      if (url.endsWith('sign-out')) ended = true;
      return Response.json(ended ? null : { user: { id: A, email: 'a@prisms.test', name: 'A' } });
    };
    expect(await bootSession()).toEqual({ kind: 'signed-out' });
    expect(requests).toEqual(['sign-out', 'get-session']);
    // and from then on it is an ordinary visit
    requests.length = 0;
    await bootSession();
    expect(requests).toEqual(['get-session']);
  });

  it('is over once somebody signs in', async () => {
    answer = () => Promise.reject(new TypeError('offline'));
    await signOut();
    answer = () => Response.json({ user: { id: A, email: 'a@prisms.test', name: 'A' } });
    await signIn('a@prisms.test', 'x');
    expect(await bootSession()).toMatchObject({ kind: 'user' });
  });
});

describe('the database of an account that is not the one signed in', () => {
  it('is cleared and closed when the server has everything in it', async () => {
    dbFor(A);
    await dropDb(A);
    expect(did).toEqual([`clear prisms-${A}.db`, `close prisms-${A}.db`]);
    await dropDb(A); // gone already
    expect(did).toHaveLength(2);
  });

  it('keeps what has not been sent, for the account it belongs to', async () => {
    dbs.pending = 3;
    dbFor(A);
    await dropDb(A);
    expect(did).toEqual([`close prisms-${A}.db`]);
  });

  it('is closed even when it will not clear', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    dbs.clears = false;
    dbFor(A);
    await dropDb(A);
    expect(did.at(-1)).toBe(`close prisms-${A}.db`);
  });
});
