/**
 * What the deployment files promise each other (V-03, V-14, V-22). A setting documented in
 * .env.example and never handed to the container is worse than one that does not exist:
 * PRISMS_DISABLE_SIGNUP=1 was in the file, and registration was open. (Reads the files;
 * no Docker needed.)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// @ts-expect-error a plain script, no types
import { newSince, sortAdvisories } from '../../../scripts/audit-deps.mjs';
// @ts-expect-error a plain script, no types
import { broughtIn, findingsOf } from '../../../scripts/audit-images.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const compose = read('docker-compose.prod.yml');
/** One service's part of the compose file, comments left out. */
const service = (name: string): string => {
  const part = new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  \\w[\\w-]*:\\n|\\n\\w)`).exec(compose)?.[1];
  if (part === undefined) throw new Error(`no service ${name}`);
  return part.replace(/^\s*#.*$/gm, '');
};
const SERVICES = ['postgres', 'migrate', 'powersync', 'api', 'web'];

describe('.env.example and docker-compose.prod.yml', () => {
  /** The settings under each `# --- heading ---` of the example file. */
  const documented = new Map<string, string[]>();
  let heading = '';
  for (const line of read('.env.example').split('\n')) {
    const title = /^# --- (.+?) ---/.exec(line)?.[1];
    if (title !== undefined) documented.set((heading = title), []);
    const name = /^# ([A-Z][A-Z0-9_]+)=/.exec(line)?.[1];
    if (name !== undefined) documented.get(heading)!.push(name);
  }

  it('every documented setting reaches a container', () => {
    const local = [...documented].filter(([title]) => title.startsWith('local dev'));
    expect(local).toHaveLength(1);
    for (const [title, names] of documented) {
      if (title.startsWith('local dev')) continue;
      expect(names.length, title).toBeGreaterThan(0);
      for (const name of names) expect(compose, `${name} (${title})`).toContain(`\${${name}`);
    }
  });

  it('the account policy and the token settings reach the api', () => {
    const wanted = [...documented].filter(([title]) => /^(account policy|PowerSync JWT|Better Auth)/.test(title)).flatMap(([, names]) => names);
    expect(wanted).toEqual(expect.arrayContaining(['PRISMS_DISABLE_SIGNUP', 'PRISMS_MIN_PASSWORD_LENGTH', 'AUTH_RATE_LIMIT', 'COMMAND_RATE_LIMIT', 'PS_JWT_SECRET', 'BETTER_AUTH_SECRET']));
    for (const name of wanted) expect(service('api'), name).toContain(`\${${name}`);
    expect(service('api')).toMatch(/TRUST_PROXY: '1'/);
  });

  it('no setting is asked for that the example file does not explain', () => {
    const all = [...documented.values()].flat();
    const used = [...new Set([...compose.matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!))];
    expect(used.filter((name) => !all.includes(name) && !name.endsWith('_MEM_LIMIT'))).toEqual([]);
  });
});

describe('docker-compose.prod.yml (V-22, V-19)', () => {
  it.each(SERVICES)('%s starts with nothing it does not need, and within limits', (name) => {
    expect(service(name)).toContain('<<: *hardened');
    expect(service(name)).toMatch(/mem_limit:/);
    expect(service(name)).toMatch(/pids_limit:/);
    const added = /cap_add: \[(.*)\]/.exec(service(name))?.[1] ?? '';
    expect(added).not.toMatch(/SYS_|ALL|NET_ADMIN|NET_RAW/);
    expect(service(name)).not.toMatch(/privileged|network_mode/);
  });

  it('the shared part drops every capability', () => {
    expect(compose).toMatch(/x-hardened: &hardened\n(.*\n)*? {2}security_opt: \['no-new-privileges:true'\]\n {2}cap_drop: \['ALL'\]/);
  });

  it('only the web server is reachable, and from this machine', () => {
    expect(SERVICES.filter((name) => /\n {4}ports:/.test(service(name)))).toEqual(['web']);
    expect(service('web')).toContain("'${WEB_BIND:-127.0.0.1}:${WEB_PORT:-8088}:80'");
  });

  it('nothing that answers the network is the superuser, or holds its password', () => {
    for (const name of ['api', 'powersync', 'web']) expect(service(name), name).not.toMatch(/POSTGRES_USER|POSTGRES_PASSWORD/);
    expect(service('api')).toContain('postgresql://prisms_app:');
    expect(service('powersync')).toContain('postgresql://powersync_repl:');
  });

  it('the sync service gets no key that could sign a token', () => {
    expect(service('powersync')).not.toMatch(/SECRET|K_B64URL/);
    const config = read('infra/powersync/powersync.prod.yaml').replace(/^\s*#.*$/gm, '');
    expect(config).toContain('jwks_uri: http://api:3001/.well-known/jwks.json');
    expect(config).not.toMatch(/HS256|kty: oct/);
  });

  it('images are the ones named, whatever their tag is moved to', () => {
    const images = [...compose.matchAll(/^ {4}image: (\S+)$/gm)].map((m) => m[1]!).filter((image) => image !== 'prisms-prod-api');
    const bases = ['apps/server/Dockerfile', 'apps/web/Dockerfile'].flatMap((f) => [...read(f).matchAll(/^FROM (\S+)/gm)].map((m) => m[1]!)).filter((image) => image !== 'deps');
    expect(images).toHaveLength(2);
    expect(bases.length).toBeGreaterThan(2);
    for (const image of [...images, ...bases]) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('the first boot does not count on what the superuser is called', () => {
    for (const file of readdirSync(path.join(root, 'infra/postgres/init'))) {
      const text = read(`infra/postgres/init/${file}`).replace(/^\s*(#|--).*$/gm, '');
      expect(text, file).not.toMatch(/OWNER\s+prisms/i);
    }
  });
});

describe('nginx (V-14)', () => {
  const conf = read('infra/nginx/web.conf').replace(/^\s*#.*$/gm, '');
  const locations = [...conf.matchAll(/\n {2}location ([^{]+) \{([\s\S]*?)\n {2}\}/g)].map((m) => ({ path: m[1]!, body: m[2]! }));
  const HEADERS = 'include /etc/nginx/prisms/headers.conf;';

  it('sends the security headers from everywhere', () => {
    const headers = read('infra/nginx/headers.conf');
    for (const name of ['X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"', 'Permissions-Policy "camera=(), microphone=(), geolocation=(self)"', 'Strict-Transport-Security', 'Referrer-Policy', 'Content-Security-Policy']) expect(headers).toContain(`add_header ${name}`);
    expect(headers).toMatch(/connect-src 'self';/);
    expect(conf.split('location')[0]).toContain(HEADERS);
    expect(locations.length).toBeGreaterThan(7);
    // one add_header in a location drops all of the server's
    for (const { path: at, body } of locations) if (body.includes('add_header')) expect(body, at).toContain(HEADERS);
    expect(read('apps/web/Dockerfile')).toContain('COPY infra/nginx/headers.conf /etc/nginx/prisms/headers.conf');
  });

  it('tells the servers behind it who is calling and how, from everywhere', () => {
    const FORWARDED = ['Host $host', 'X-Real-IP $remote_addr', 'X-Forwarded-For $remote_addr', 'X-Forwarded-Proto $prisms_proto'].map((h) => `proxy_set_header ${h};`);
    for (const header of FORWARDED) expect(conf.split('location')[0]).toContain(header);
    // and one proxy_set_header in a location likewise
    for (const { path: at, body } of locations) if (body.includes('proxy_set_header')) for (const header of FORWARDED) expect(body, `${at} ${header}`).toContain(header);
    expect(conf).toMatch(/map \$http_x_forwarded_proto \$prisms_proto \{\s*https\s+https;\s*default \$scheme;/);
    expect(conf).not.toContain('$proxy_add_x_forwarded_for');
  });

  it('keeps no session, token or export, and lets through what the API takes', () => {
    const at = (p: string) => locations.find((l) => l.path === p)!.body;
    for (const p of ['/api/', '/sync/', '= /sync/upload', '= /sync/import']) expect(at(p), p).toContain('add_header Cache-Control "no-store, private" always;');
    expect(at('= /sync/upload')).toContain('client_max_body_size 2m;');
    expect(at('= /sync/import')).toContain('client_max_body_size 32m;');
    expect(conf.split('location')[0]).toContain('client_max_body_size 1m;');
  });
});

describe('scripts/backup.sh (V-22)', () => {
  it('writes for its owner alone, and never half a file under the real name', () => {
    const script = read('scripts/backup.sh');
    expect(script.indexOf('umask 077')).toBeGreaterThan(0);
    expect(script.indexOf('umask 077')).toBeLessThan(script.indexOf('mkdir'));
    expect(script).toMatch(/chmod 600 "\$PART"\nmv "\$PART" "\$OUT"/);
  });
});

describe('what nginx passes on', () => {
  const nginx = read('infra/nginx/web.conf').replace(/^\s*#.*$/gm, '');

  it('of the sync service only what the apps use, never what is for its operator', () => {
    const passed = [...nginx.matchAll(/location ([^{]*?)\s*\{[^}]*?proxy_pass http:\/\/powersync:8080([^;]*);/g)].map((m) => [m[1]!, m[2]!]);
    expect(passed).toEqual([
      ['= /powersync/sync/stream', '/sync/stream'],
      ['= /powersync/write-checkpoint.json', '/write-checkpoint.json'],
      ['= /powersync/write-checkpoint2.json', '/write-checkpoint2.json'],
    ]);
    expect(nginx).toMatch(/location \/powersync\/ \{ return 404; \}/);
  });

  it('an AI assistant’s calls whole, and as they are answered', () => {
    const mcp = /location = \/api\/mcp \{([^}]*)\}/.exec(nginx)![1]!;
    expect(mcp).toContain('client_max_body_size 2m;'); // createMcp's own limit
    expect(mcp).toContain('proxy_buffering off;');
  });
});

describe('the promotional site (V-29)', () => {
  const pages = readdirSync(path.join(root, 'apps/landing')).filter((f) => f.endsWith('.html'));

  it('has no inline script, asks nobody else for anything, and says so to the browser', () => {
    expect(pages).toContain('index.html');
    for (const page of pages) {
      const html = read(`apps/landing/${page}`);
      for (const tag of html.match(/<script\b[^>]*>/gi)!) expect(tag, page).toMatch(/ src="[\w.-]+"/);
      expect(html, page).not.toMatch(/\son\w+=/);
      // what a page loads by itself; links people click are another matter
      expect(html.match(/<(?:link|script|img|iframe|source)\b[^>]*(?:src|href)="(?:https?:)?\/\//g), page).toBeNull();
      const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'self';");
      expect(html).toContain('<meta name="referrer" content="strict-origin-when-cross-origin" />');
    }
    for (const css of ['site.css', 'fonts.css']) expect(read(`apps/landing/${css}`)).not.toMatch(/@import|url\(['"]?(https?:)?\/\//);
  });

  it('has the fonts it names', () => {
    const files = [...read('apps/landing/fonts.css').matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]!);
    expect(files).toHaveLength(3);
    for (const file of files) expect(readFileSync(path.join(root, 'apps/landing', file)).subarray(0, 4).toString()).toBe('wOF2');
  });
});

describe('the web app (V-26)', () => {
  it('hands its database only to who asked before the page’s own code ran, on this computer', () => {
    const app = read('apps/web/src/App.tsx');
    const before = app.slice(0, app.indexOf('__db = db')).trimEnd();
    expect(before.slice(before.lastIndexOf('if ('))).toMatch(/^if \(import\.meta\.env\.DEV \|\| TEST_WANTS_DB\)/);
    // read once, as the file loads (not in a component, which runs again), and never off localhost
    expect(app).toMatch(/^const TEST_WANTS_DB =\n {2}\['localhost', '127\.0\.0\.1'\]\.includes\(window\.location\.hostname\) && /m);
    expect(app.match(/__PRISMS_TEST__ === true/g)).toHaveLength(1);
  });
});

const dir = '.github/workflows';
const workflows = readdirSync(path.join(root, dir)).map((f) => [f, read(`${dir}/${f}`)] as const);

describe('CI (section 5)', () => {
  it('runs actions by commit, not by a name somebody else can move', () => {
    const used = workflows.flatMap(([file, text]) => [...text.matchAll(/uses:\s*(\S+)(.*)/g)].map((m) => ({ file, action: m[1]!, note: m[2]! })));
    expect(used.length).toBeGreaterThan(10);
    for (const { file, action, note } of used) {
      expect(action, file).toMatch(/^[\w.-]+(\/[\w.-]+)+@[0-9a-f]{40}$/);
      expect(note, `${action}: which version that is, for people and Dependabot`).toMatch(/# v\d/);
    }
  });

  it('gives its jobs no more than they need', () => {
    for (const [file, text] of workflows) {
      expect(text, file).toMatch(/^permissions:\n {2}contents: read\n/m);
      expect(text, file).not.toMatch(/pull_request_target|write-all/);
      // text from a pull request in a script would be run as one
      expect(text, file).not.toMatch(/run:[^\n]*\$\{\{\s*github\.(event|head_ref)/);
      expect(text.match(/persist-credentials: false/g), file).toHaveLength(text.match(/actions\/checkout@/g)!.length);
    }
  });

  it('audits, scans the code and the images, and moves what is pinned', () => {
    const security = workflows.find(([file]) => file === 'security.yml')![1];
    for (const gate of ['node scripts/audit-deps.mjs', 'codeql-action/analyze', 'trivy-action', "exit-code: '1'", 'schedule:']) expect(security).toContain(gate);
    const kinds = [...read('.github/dependabot.yml').matchAll(/package-ecosystem: (\S+)/g)].map((m) => m[1]);
    expect(kinds).toEqual(expect.arrayContaining(['npm', 'docker', 'docker-compose', 'github-actions']));
  });
});

describe('the audit gate (scripts/audit-deps.mjs)', () => {
  const advisory = (severity: string, ...paths: string[]) => ({ severity, module_name: 'x', title: 't', patched_versions: '>=2', github_advisory_id: `GHSA-${severity}-${paths[0]}`, findings: [{ paths }] });
  const sort = (accepted: object[] = [], today = '2027-01-10') =>
    sortAdvisories(
      { advisories: { 1: advisory('high', 'apps__mobile>expo>x', 'apps__server>hono>x'), 2: advisory('critical', 'apps__mobile>expo>x'), 3: advisory('moderate', 'apps__web>x'), 4: advisory('critical', 'packages__core>x') } },
      { accepted, today },
    ) as Record<'failing' | 'accepted' | 'elsewhere', { id: string; path: string }[]>;

  it('stops on what is deployed, by any way it gets there, and only lists the phone’s build tools', () => {
    const out = sort();
    expect(out.failing.map((a) => a.path)).toEqual(['apps__server>hono>x', 'packages__core>x']);
    expect(out.elsewhere).toHaveLength(1);
  });

  it('stops a pull request for what it brings in, and not for what was there', () => {
    const [server, core] = sort().failing;
    expect(newSince([server, core], [core])).toEqual([server]);
    expect(newSince([core], [server, core])).toEqual([]);
    const security = workflows.find(([file]) => file === 'security.yml')![1];
    expect(security).toMatch(/if: github\.event_name == 'pull_request'\n\s+run: node scripts\/audit-deps\.mjs --new-since HEAD\^1/);
    expect(security).toMatch(/if: github\.event_name != 'pull_request'\n\s+run: node scripts\/audit-deps\.mjs\n/);
  });

  it('an accepted one is one only until its day', () => {
    const ok = [{ id: 'GHSA-critical-packages__core>x', why: 'no fix yet', until: '2027-01-31' }];
    expect(sort(ok).accepted).toHaveLength(1);
    expect(sort(ok).failing).toHaveLength(1);
    expect(sort(ok, '2027-02-01').failing).toHaveLength(2);
  });

  it('includes apps/waitlist as deployed', () => {
    const out = sortAdvisories({ advisories: { 1: advisory('high', 'apps__waitlist>hono>x') } }) as Record<'failing', { path: string }[]>;
    expect(out.failing.map((a) => a.path)).toEqual(['apps__waitlist>hono>x']);
  });
});

describe('nginx streaming & restore script', () => {
  it('disables proxy buffering and maps Connection header on /powersync/sync/stream', () => {
    const nginx = read('infra/nginx/web.conf');
    expect(nginx).toContain('map $http_upgrade $prisms_connection_upgrade');
    expect(nginx).toContain('proxy_set_header Connection $prisms_connection_upgrade;');
    expect(nginx).toContain('proxy_buffering off;');
  });

  it('stops powersync, passes --no-privileges, and checks for migrate service in restore.sh', () => {
    const restore = read('scripts/restore.sh');
    expect(restore).toContain('--no-privileges');
    expect(restore).toContain('has_service powersync');
    expect(restore).toContain('has_service migrate');
  });
});

describe('the images', () => {
  const server = read('apps/server/Dockerfile').replace(/^#.*$/gm, '');

  it('the server image gets every manifest and patch its lockfile names', () => {
    const workspaces = ['apps', 'packages'].flatMap((d) => readdirSync(path.join(root, d)).map((n) => `${d}/${n}`)).filter((d) => existsSync(path.join(root, d, 'package.json')));
    expect(workspaces.length).toBeGreaterThan(6);
    for (const w of workspaces) expect(server, w).toMatch(new RegExp(`^COPY ${w}(/package\\.json)? ${w}/?$`, 'm'));
    // the patches are read by the first thing pnpm does
    expect(server).toMatch(/^COPY patches patches$/m);
    expect(server.indexOf('COPY patches')).toBeLessThan(server.indexOf('RUN pnpm fetch'));
  });

  it('the server image ships what the server runs on, and nothing that builds or installs', () => {
    expect(server).toMatch(/rm -rf node_modules && pnpm install --prod --frozen-lockfile/);
    const runtime = server.split(' AS runtime')[1]!;
    expect(runtime).not.toMatch(/\b(pnpm|npx|npm install)\b(?!\s*\/)/m);
    expect(service('migrate')).not.toContain('pnpm');
    // both are started with it, so a production install has to bring it
    for (const file of ['apps/server/package.json', 'packages/db/package.json']) expect(JSON.parse(read(file)).dependencies, file).toHaveProperty('tsx');
  });

  it('are built and scanned for a pull request too, which is stopped for what it brings in', () => {
    const images = workflows.find(([file]) => file === 'security.yml')![1].split('\n  images:\n')[1]!;
    expect(images.split('steps:')[0]).not.toMatch(/\bif:/);
    expect(images).toMatch(/if: github\.event_name == 'pull_request'\n\s+run: node scripts\/audit-images\.mjs found\.json before\.json/);

    const report = { Results: [{ Target: 'os', Vulnerabilities: [{ VulnerabilityID: 'CVE-1', PkgName: 'a', Severity: 'HIGH' }, { VulnerabilityID: 'CVE-1', PkgName: 'b', Severity: 'HIGH' }] }, { Target: '/app/k', Secrets: [{ RuleID: 'key', Severity: 'CRITICAL' }] }, { Target: 'd', Misconfigurations: [{ ID: 'M', Status: 'PASS' }] }, {}] };
    const found = findingsOf(report) as { id: string; where: string }[];
    expect(found.map((f) => `${f.id} ${f.where}`)).toEqual(['CVE-1 a', 'CVE-1 b', 'key /app/k']);
    expect(broughtIn(found, found.slice(0, 1))).toEqual(found.slice(1));
    expect(broughtIn(found, found)).toEqual([]);
    expect(findingsOf({})).toEqual([]);
  });
});
