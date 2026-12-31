/**
 * Settings › AI assistants: connect Claude (or any MCP client) to this account, see
 * what is connected, and revoke it. A new token is shown here once, with what to
 * paste where; leaving the tab forgets it.
 */
import { useCallback, useEffect, useState } from 'react';

import { Ic } from '@prisms/ui';

import {
  ASSISTANT_APPS,
  createConnection,
  endpointUrl,
  listConnections,
  revokeConnection,
  setupFor,
  type AssistantApp,
  type McpAccess,
  type McpConnection,
} from '../mcp-connections';

const ACCESS: readonly { value: McpAccess; label: string; hint: string }[] = [
  { value: 'write', label: 'Read and change', hint: 'It can see everything and change it, as you can.' },
  { value: 'read', label: 'Read only', hint: 'It can see everything and change nothing.' },
];

const when = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** How long ago a connection was used, coarsely: the server notes it once a minute. */
export function lastUsed(iso: string | null, now = Date.now()): string {
  if (iso === null) return 'Not used yet';
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 2) return 'Used just now';
  if (minutes < 60) return `Used ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Used ${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `Used ${when(iso)}`;
}

const message = (e: unknown): string => (e instanceof TypeError ? 'The server is not answering. Connections need it.' : e instanceof Error ? e.message : 'Something went wrong.');

export function AssistantConnections() {
  const [connections, setConnections] = useState<McpConnection[] | null>(null);
  const [name, setName] = useState('');
  const [access, setAccess] = useState<McpAccess>('write');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<{ token: string; connection: McpConnection } | null>(null);
  const [app, setApp] = useState<AssistantApp>('claude-code');
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setConnections(await listConnections());
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const next = await createConnection({ name: name.trim() || 'My assistant', access });
      setMade(next);
      setCopied(false);
      setName('');
      setConnections((list) => [next.connection, ...(list ?? [])]);
    });
  const revoke = (id: string) =>
    run(async () => {
      await revokeConnection(id);
      setAsking(null);
      setConnections((list) => (list ?? []).filter((c) => c.id !== id));
      setMade((m) => (m?.connection.id === id ? null : m));
    });

  const setup = made ? setupFor(app, endpointUrl(), made.token) : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(setup!.copy);
      setCopied(true);
    } catch {
      setError('The browser did not allow copying. Select the text and copy it by hand.');
    }
  };

  return (
    <div className="px-set-sections" data-testid="settings-assistants">
      <section className="px-card" aria-labelledby="settings-assistants-heading">
        <div className="px-card-h">
          <Ic name="chain" />
          <span id="settings-assistants-heading">Connect an assistant</span>
        </div>
        <div className="px-set-grid">
          <div className="px-set-row">
            <div className="px-set-lbl">
              <b>New connection</b>
              <span>Let Claude, or another assistant that speaks MCP, work with your plan, Agenda, time, habits and journal. What it reads goes to the company that runs it.</span>
            </div>
            <form
              className="px-set-ctl"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) void connect();
              }}
            >
              <input className="px-input" aria-label="connection name" placeholder="Name, for example Claude on my laptop" maxLength={80} value={name} data-testid="assistant-name" onChange={(e) => setName(e.target.value)} />
              <div className="px-mcp-line">
                <div className="px-seg" role="group" aria-label="access">
                  {ACCESS.map((o) => (
                    <button key={o.value} type="button" className={`px-seg-btn${access === o.value ? ' px-seg-btn--on' : ''}`} aria-pressed={access === o.value} data-testid={`assistant-access-${o.value}`} onClick={() => setAccess(o.value)}>
                      {o.label}
                    </button>
                  ))}
                </div>
                <button type="submit" className="px-btn px-btn--primary" disabled={busy} data-testid="assistant-connect">
                  Create
                </button>
              </div>
              <div className="px-set-hint">{ACCESS.find((o) => o.value === access)!.hint}</div>
              {error && (
                <div className="px-mcp-error" role="alert" data-testid="assistant-error">
                  {error}
                </div>
              )}
            </form>
          </div>

          {made && setup && (
            <div className="px-set-row" data-testid="assistant-setup">
              <div className="px-set-lbl">
                <b>Set it up</b>
                <span>This is the only time the token is shown. Anyone who has it can open your account this way, so keep it to yourself.</span>
              </div>
              <div className="px-set-ctl">
                <div className="px-seg" role="group" aria-label="assistant">
                  {ASSISTANT_APPS.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      className={`px-seg-btn${app === o.value ? ' px-seg-btn--on' : ''}`}
                      aria-pressed={app === o.value}
                      data-testid={`assistant-app-${o.value}`}
                      onClick={() => {
                        setApp(o.value);
                        setCopied(false);
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                <div className="px-set-hint">{setup.how}</div>
                <pre className="px-mcp-code" data-testid="assistant-code">{setup.copy}</pre>
                <div className="px-mcp-line">
                  <button type="button" className="px-btn" data-testid="assistant-copy" onClick={() => void copy()}>
                    {copied ? <><Ic name="check" size={12} /> Copied</> : 'Copy'}
                  </button>
                  <button type="button" className="px-btn" data-testid="assistant-done" onClick={() => setMade(null)}>
                    Done
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="px-card" aria-labelledby="settings-connected-heading">
        <div className="px-card-h">
          <Ic name="list" />
          <span id="settings-connected-heading">Connected</span>
        </div>
        <div className="px-set-grid">
          {connections?.length === 0 && <div className="px-set-row px-muted px-mcp-none">Nothing is connected.</div>}
          {connections === null && !error && <div className="px-set-row px-muted px-mcp-none">Loading…</div>}
          {connections?.map((c) => (
            <div key={c.id} className="px-set-row px-mcp-row" data-testid={`assistant-${c.id}`}>
              <div className="px-set-ctl">
                <b>{c.name}</b>
                <div className="px-set-hint">
                  {c.access === 'read' ? 'Read only' : 'Read and change'} · {lastUsed(c.last_used_at)} · Made {when(c.created_at)} · Ends in {c.hint}
                </div>
              </div>
              {asking === c.id ? (
                <div className="px-mcp-line">
                  <button type="button" className="px-btn px-btn--sm px-btn--danger" disabled={busy} data-testid="assistant-revoke-yes" onClick={() => void revoke(c.id)}>
                    Revoke now
                  </button>
                  <button type="button" className="px-btn px-btn--sm" onClick={() => setAsking(null)}>
                    Keep
                  </button>
                </div>
              ) : (
                <button type="button" className="px-btn px-btn--sm" aria-label={`Revoke ${c.name}`} data-testid="assistant-revoke" onClick={() => setAsking(c.id)}>
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
