/**
 * The other end of the sync: what the server holds for the test's account, and
 * changes made there by "another device", as the web app would.
 */
import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

const { env } = process;
const API = env.PRISMS_API_URL ?? 'http://localhost:3001';
const ORIGIN = env.PRISMS_WEB_ORIGIN ?? 'http://localhost:5173';

/** What an authenticator app shows right now for a base32 key (RFC 6238). */
export function codeNow(key) {
  const bits = [...key].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(step).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export class Web {
  #cookie = '';
  #clock = Date.now();

  /** An account of its own for every run, like the web's end-to-end tests make. */
  static async withNewAccount() {
    const web = new Web();
    web.email = `phone-e2e-${Date.now().toString(36)}@prisms.test`;
    web.password = randomBytes(12).toString('hex');
    const res = await web.#post('/api/auth/sign-up/email', { email: web.email, password: web.password, name: 'Phone Test' });
    web.#cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return web;
  }

  async #post(path, body) {
    const res = await globalThis.fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: this.#cookie }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  }

  /** Two-step sign-in, as in Settings › Account. Resolves with the key an authenticator app would have. */
  async turnOnTwoStep() {
    const { totpURI } = await (await this.#post('/api/auth/two-factor/enable', { password: this.password })).json();
    const key = new globalThis.URL(totpURI).searchParams.get('secret');
    const res = await this.#post('/api/auth/two-factor/verify-totp', { code: codeNow(key) });
    // turning it on starts a new session
    this.#cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return key;
  }

  /** Sign this account out everywhere else, the phone included. */
  async endOtherSessions() {
    await this.#post('/api/auth/revoke-other-sessions', {});
  }

  /** Send changes: `[name, payload]` each, in order. */
  async change(...commands) {
    const list = commands.map(([name, payload]) => {
      this.#clock = Math.max(this.#clock + 1, Date.now());
      return { id: randomUUID(), name, hlc: `${this.#clock.toString(16).padStart(12, '0')}-0000-web`, payload, schema_version: 1 };
    });
    const { results } = await (await this.#post('/sync/upload', { device_id: 'web', commands: list })).json();
    const no = results.find((r) => r.result === 'rejected');
    if (no) throw new Error(`the server turned down ${list.find((c) => c.id === no.id).name}: ${no.reject_code} ${no.reject_reason ?? ''}`);
  }

  /** A vision with a roadmap and a project on it; resolves with their ids. */
  async plan(vision, project) {
    const id = { vision: randomUUID(), roadmap: randomUUID(), project: randomUUID() };
    await this.change(
      ['node.create', { id: id.vision, node_type: 'vision', title: vision, description: 'Because it is worth it.', sort_order: 'a5', attributes: { color: 'teal' } }],
      ['node.create', { id: id.roadmap, node_type: 'roadmap', title: vision, parent_id: id.vision, sort_order: 'a1' }],
      ['node.create', { id: id.project, node_type: 'project', title: project, parent_id: id.roadmap, sort_order: 'a1' }],
    );
    return id;
  }

  async task(parent, title, more = {}) {
    const id = randomUUID();
    await this.change(['node.create', { id, node_type: 'task', title, parent_id: parent, sort_order: 'a1', ...more }]);
    return id;
  }

  async all() {
    let res;
    // "asked too often" is no answer yet: the server wants a pause
    for (let i = 0; i < 12; i++) {
      res = await globalThis.fetch(`${API}/sync/export`, { headers: { cookie: this.#cookie } });
      if (res.status !== 429) break;
      await sleep(5000);
    }
    if (!res.ok) throw new Error(`/sync/export answered ${res.status}`);
    const body = await res.json();
    return body.tables ?? body.data ?? body;
  }

  /** Wait until the server holds what `pick` looks for; resolves with it. */
  async has(what, pick, ms = 20_000) {
    const end = Date.now() + ms;
    for (let wait = 500; ; wait = Math.min(2500, wait * 1.3)) {
      const found = pick(await this.all());
      if (found) return found;
      if (Date.now() > end) throw new Error(`the server never got ${what}`);
      await sleep(wait);
    }
  }
}
