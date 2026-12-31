/**
 * Settings › Account: the password, two-step sign-in, and the devices signed in.
 *
 * Unlike the rest of Settings nothing here saves by itself. Each change is one the
 * account's owner makes on purpose, and the ones that weaken it ask for the password.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { qrPath } from '@prisms/ui/model/qr';

import { changePassword, confirmTwoStep, newBackupCodes, readAccount, signOutDevice, signOutOthers, startTwoStep, stopTwoStep, type AccountState, type TwoStepSetup } from '../account-security';

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Runs one request at a time and holds what it said. */
function useAsk(): { busy: boolean; error: string | null; ask: (run: () => Promise<void>) => void; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    run()
      .catch((e: unknown) => setError(e instanceof TypeError ? 'The server could not be reached. Try again.' : e instanceof Error ? e.message : 'That did not work. Try again.'))
      .finally(() => setBusy(false));
  };
  return { busy, error, ask, clear: () => setError(null) };
}

function Row({ title, hint, children, testId }: { title: string; hint: string; children: ReactNode; testId: string }) {
  return (
    <div className="px-set-row" data-testid={testId}>
      <div className="px-set-lbl">
        <b>{title}</b>
        <span>{hint}</span>
      </div>
      <div className="px-set-ctl px-acc">{children}</div>
    </div>
  );
}

const Trouble = ({ text }: { text: string | null }) => (text === null ? null : <div className="px-error" role="alert" data-testid="account-error">{text}</div>);

function Password({ onChanged }: { onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, ask } = useAsk();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    ask(async () => {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setDone(true);
      onChanged();
    });
  };
  return (
    <Row title="Password" hint="Changing it signs out every other device. AI assistants stay connected." testId="account-password">
      <form onSubmit={submit}>
        <input className="px-input" type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} required data-testid="password-current" />
        <input className="px-input" type="password" autoComplete="new-password" placeholder="New password" aria-label="New password" value={next} onChange={(e) => setNext(e.target.value)} required data-testid="password-new" />
        <Trouble text={error} />
        {done && <div className="px-set-hint" role="status" data-testid="password-done">Changed. Every other device has been signed out. If somebody else knew the old one, look at AI assistants too: what is connected there still is.</div>}
        <button className="px-btn" type="submit" disabled={busy || current === '' || next === ''} data-testid="password-change">Change password</button>
      </form>
    </Row>
  );
}

function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div data-testid="backup-codes">
      <p>Keep these somewhere safe, away from your phone. Each one signs you in once when you don&rsquo;t have your authenticator app. They are not shown again.</p>
      <ul className="px-acc-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="px-acc-btns">
        <button className="px-btn" type="button" onClick={() => void navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true), () => undefined)}>{copied ? 'Copied' : 'Copy'}</button>
        <button className="px-btn px-btn--primary" type="button" onClick={onDone} data-testid="backup-codes-done">I have saved them</button>
      </div>
    </div>
  );
}

function Setup({ setup, onOn, onCancel }: { setup: TwoStepSetup; onOn: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const { busy, error, ask } = useAsk();
  const { qr } = setup;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        ask(async () => {
          await confirmTwoStep(code);
          onOn();
        });
      }}
      data-testid="two-step-setup"
    >
      <p>Scan this with your authenticator app, or type the key into it.</p>
      <svg className="px-acc-qr" viewBox={`-4 -4 ${qr.length + 8} ${qr.length + 8}`} shapeRendering="crispEdges" role="img" aria-label="QR code for your authenticator app">
        <path d={qrPath(qr)} />
      </svg>
      <code className="px-acc-key" data-testid="two-step-key">{setup.key}</code>
      <a className="px-set-hint" href={setup.link}>Open it in an app on this device</a>
      <input className="px-input" inputMode="numeric" autoComplete="one-time-code" placeholder="The 6 digits it shows" aria-label="Code from your authenticator app" value={code} onChange={(e) => setCode(e.target.value)} data-testid="two-step-code" />
      <Trouble text={error} />
      <div className="px-acc-btns">
        <button className="px-btn px-btn--primary" type="submit" disabled={busy || !/^\s*(\d\s*){6}$/.test(code)} data-testid="two-step-confirm">Turn on</button>
        <button className="px-btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** What the password is asked for. */
type Wish = 'start' | 'stop' | 'codes';
const WISH: Record<Wish, string> = { start: 'Continue', stop: 'Turn off', codes: 'Make new codes' };

function TwoStep({ on, onChanged }: { on: boolean; onChanged: () => void }) {
  const [wish, setWish] = useState<Wish | null>(null);
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<TwoStepSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, error, ask, clear } = useAsk();
  const want = (w: Wish | null) => {
    setWish(w);
    setPassword('');
    clear();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(async () => {
      if (wish === 'start') setSetup(await startTwoStep(password));
      else if (wish === 'codes') setCodes(await newBackupCodes(password));
      else {
        await stopTwoStep(password);
        onChanged();
      }
      want(null);
    });
  };

  let body: ReactNode;
  if (codes !== null) body = <BackupCodes codes={codes} onDone={() => setCodes(null)} />;
  else if (setup !== null) {
    body = (
      <Setup
        setup={setup}
        onCancel={() => setSetup(null)}
        onOn={() => {
          setCodes(setup.backupCodes);
          setSetup(null);
          onChanged();
        }}
      />
    );
  } else if (wish !== null) {
    body = (
      <form onSubmit={submit}>
        <input className="px-input" type="password" autoComplete="current-password" placeholder="Your password" aria-label="Your password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus data-testid="two-step-password" />
        <Trouble text={error} />
        <div className="px-acc-btns">
          <button className={`px-btn${wish === 'stop' ? ' px-btn--danger' : ' px-btn--primary'}`} type="submit" disabled={busy || password === ''} data-testid="two-step-go">{WISH[wish]}</button>
          <button className="px-btn" type="button" onClick={() => want(null)}>Cancel</button>
        </div>
      </form>
    );
  } else {
    body = (
      <>
        <p data-testid="two-step-state">{on ? 'On. Signing in takes your password and a code.' : 'Off. Your password alone signs in.'}</p>
        <div className="px-acc-btns">
          {on ? (
            <>
              <button className="px-btn" onClick={() => want('codes')} data-testid="two-step-codes">New backup codes</button>
              <button className="px-btn px-btn--danger" onClick={() => want('stop')} data-testid="two-step-stop">Turn off</button>
            </>
          ) : (
            <button className="px-btn" onClick={() => want('start')} data-testid="two-step-start">Turn on</button>
          )}
        </div>
      </>
    );
  }
  return (
    <Row title="Two-step sign-in" hint="A code from an authenticator app after your password, on every new sign-in." testId="account-two-step">
      {body}
    </Row>
  );
}

function Devices({ state, onChanged }: { state: AccountState; onChanged: () => void }) {
  const { busy, error, ask } = useAsk();
  const end = (run: () => Promise<unknown>) =>
    ask(async () => {
      await run();
      onChanged();
    });
  const others = state.devices.filter((d) => !d.current);
  return (
    <Row title="Signed-in devices" hint="One you sign out keeps what it has offline, but gets and sends nothing until somebody signs in there again." testId="account-devices">
      <ul className="px-acc-devices">
        {state.devices.map((d) => (
          <li key={d.id} data-testid="account-device">
            <span>
              <b>{d.name}</b>
              <small>{d.current ? 'This device' : `Active ${day(d.active)}`}, signed in {day(d.since)}</small>
            </span>
            {!d.current && (
              <button className="px-btn px-btn--sm" disabled={busy} aria-label={`Sign out ${d.name}`} onClick={() => end(() => signOutDevice(d.token))}>Sign out</button>
            )}
          </li>
        ))}
      </ul>
      <Trouble text={error} />
      {others.length > 1 && <button className="px-btn" disabled={busy} onClick={() => end(signOutOthers)} data-testid="devices-sign-out-others">Sign out all other devices</button>}
    </Row>
  );
}

export function AccountSecurity() {
  const [state, setState] = useState<AccountState | null>(null);
  const { error, ask } = useAsk();
  const load = useCallback(() => ask(async () => setState(await readAccount())), []); // `ask` only sets state, so the first one will do
  useEffect(load, [load]);

  return (
    <div className="px-set-sections">
      <section className="px-card">
        <div className="px-set-grid">
          {state === null ? (
            <Row title="Account" hint="Needs the server: this is not kept on the device." testId="account-waiting">
              {error === null ? <p>…</p> : <><Trouble text={error} /><button className="px-btn" onClick={load}>Try again</button></>}
            </Row>
          ) : (
            <>
              <Password onChanged={load} />
              <TwoStep on={state.twoStep} onChanged={load} />
              <Devices state={state} onChanged={load} />
            </>
          )}
          <Row title="Signing out" hint="From the sidebar." testId="account-sign-out">
            <p>It wipes this account&rsquo;s data from this device, so nothing is left for whoever signs in next.</p>
          </Row>
        </div>
      </section>
    </div>
  );
}
