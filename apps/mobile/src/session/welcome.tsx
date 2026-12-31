/**
 * Before you are signed in: find your computer, then say who you are.
 *
 * Prisms runs on the user's own machine, so there is one step a hosted app does
 * not have. It is kept to a single line: the address is found by itself on a
 * home network, and only typed when that fails.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, View, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { SessionUser } from '@prisms/ui/model/session-boot';

import { readLink } from '../lib/link-target';
import { C, GUTTER } from '../theme';
import { Btn, FieldBox, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Notice } from '../ui/layout';
import { Mark } from '../ui/marks';
import { Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from '../ui/overlay';
import { Input, Txt } from '../ui/text';
import { displayAddress, parseAddress } from './address';
import { CodeError, enterCode, signIn } from './auth';
import { MAY_BE_BARRED } from './barred';
import { confirmComputer } from './confirm';
import { checkServer, findServer, pairedId, pairWith, useServer, useServerName, type Computer, type Search, type ServerCheck } from './server';

// ── finding the computer ─────────────────────────────────────────────────────

const LOOK_AGAIN_MS = 5_000;

/**
 * Ask an address that was typed. The first time ever, iOS asks the user whether
 * Prisms may use the local network, and turns everything down until they have
 * answered: so there it is asked for a little longer.
 */
async function reach(origin: string): Promise<ServerCheck> {
  // turned down at once, there is time for them to answer; a computer that is off is not waited for over and over
  const until = Date.now() + 7_000;
  let answer = await checkServer(origin);
  while (Platform.OS === 'ios' && answer.kind === 'unreachable' && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 1500));
    answer = await checkServer(origin);
  }
  return answer;
}

/**
 * Look around for as long as `on`, again and again: starting Prisms on the
 * computer, or joining its Wi-Fi, is then all there is to do. With `id` only that
 * very computer counts. Says whether it has looked once without luck.
 */
function useLooking(on: boolean, search: Search & { id: string | null }, onFound: (computer: Computer) => void): boolean {
  const [missed, setMissed] = useState(false);
  const latest = useRef({ onFound, search });
  latest.current = { onFound, search };
  const { id, everywhere } = search;
  useEffect(() => {
    if (!on) return;
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      // with the app in the background nobody waits for it
      const looked = AppState.currentState === 'active';
      const found = looked ? await findServer(over.signal, latest.current.search) : null;
      if (over.signal.aborted) return;
      if (found) {
        latest.current.onFound(found);
        return;
      }
      if (looked) setMissed(true);
      timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
    };
    void look();
    return () => {
      over.abort();
      clearTimeout(timer);
      setMissed(false);
    };
  }, [on, id, everywhere]);
  return missed;
}

/** Where the computer is: found on the home network, or typed. */
export function ConnectForm({ onConnected, autoFind = false }: { onConnected: (computer: Computer) => void; autoFind?: boolean }) {
  const server = useServer();
  const [text, setText] = useState(server ? displayAddress(server) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wanted, setWanted] = useState(autoFind);
  /** Asked for by hand: then every address of the network is tried (V-28). */
  const [everywhere, setEverywhere] = useState(false);
  /** One was found, and the user is looking whether it is theirs. */
  const [asking, setAsking] = useState(false);
  const turnedDown = useRef(new Set<string>());
  // whoever types an address knows better: no other computer jumps in meanwhile
  const looking = wanted && text.trim() === '' && !busy && !asking;
  /** The first time it is a stranger until its owner has compared the codes; the one this phone knows has shown who it is. */
  const offer = (computer: Computer, { onNo }: { onNo?: () => void } = {}) => {
    const take = () => {
      haptic.done();
      setAsking(false);
      setWanted(false);
      setText(displayAddress(computer.origin));
      onConnected(computer);
    };
    if (computer.id !== null && computer.id === pairedId()) return take();
    setAsking(true);
    void confirmComputer(computer, { onYes: take, onNo: () => (setAsking(false), onNo?.()) });
  };
  const missed = useLooking(looking, { id: null, not: turnedDown.current, everywhere }, (found) => offer(found, { onNo: () => turnedDown.current.add(found.id!) }));

  const connect = async () => {
    const parsed = parseAddress(text);
    if (!parsed.ok) {
      setError(parsed.reason);
      return;
    }
    setBusy(true);
    setError(null);
    const answer = await reach(parsed.origin);
    setBusy(false);
    if (answer.kind === 'ok') {
      haptic.bump();
      // an address on the internet was typed by hand, and its certificate is for that very name
      if (answer.computer.id === null) onConnected(answer.computer);
      else offer(answer.computer);
    } else {
      haptic.no();
      setError(
        answer.kind === 'other'
          ? `Something answered at ${displayAddress(parsed.origin)}, but it isn't Prisms. Check the address on your computer.`
          : `Nothing answered at ${displayAddress(parsed.origin)}. Check that Prisms is running on your computer and that this phone is on the same Wi-Fi.${MAY_BE_BARRED}`,
      );
    }
  };

  return (
    <View style={s.form}>
      <FieldBox error={error !== null}>
        <Input
          value={text}
          onChangeText={(t) => (setText(t), setError(null))}
          placeholder="192.168.1.20"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'url'}
          returnKeyType="go"
          onSubmitEditing={() => void connect()}
          accessibilityLabel="Your computer's address"
          testID="server-address"
        />
      </FieldBox>
      {error && <Notice text={error} tone="amber" icon="alert" testID="connect-error" />}
      <Btn title="Connect" kind="primary" busy={busy} disabled={busy || text.trim() === ''} onPress={() => void connect()} testID="connect" />
      {looking ? (
        <View style={s.finding} testID="finding">
          <ActivityIndicator size="small" color={C.accent} />
          <Txt v="small">Looking for your computer on this Wi-Fi…</Txt>
        </View>
      ) : null}
      {(!looking || (missed && !everywhere)) && (
        <Btn
          title="Find it for me"
          icon="search"
          onPress={() => {
            setText('');
            setError(null);
            setEverywhere(true);
            setWanted(true);
          }}
          disabled={busy}
          testID="find-server"
        />
      )}
      {looking && missed && (
        <Notice
          text={`Not found yet. Is Prisms running on your computer, and is this phone on the same Wi-Fi? You can also type the address its phone page shows.${MAY_BE_BARRED}`}
          tone="amber"
          icon="info"
          testID="not-found"
          action={MAY_BE_BARRED !== '' && <Btn title="Open Settings" small kind="ink" onPress={() => void Linking.openSettings()} testID="open-settings" />}
        />
      )}
    </View>
  );
}

/** The same, from Settings or the "can't reach" note. */
export function ConnectSheet({ onConnected, ...p }: SheetHandle & { onConnected?: () => void }) {
  return (
    <Sheet {...p} label="Your computer" testID="connect-sheet">
      <ConnectSheetBody onConnected={onConnected} />
    </Sheet>
  );
}

function ConnectSheetBody({ onConnected }: { onConnected?: () => void }) {
  const { close } = useSheet();
  return (
    <>
      <SheetHead title="Your computer" />
      <SheetScroll>
        <Txt v="body" color={C.dim}>
          Prisms keeps this phone in step with your own computer. The address is on the phone page there.
        </Txt>
        <ConnectForm
          onConnected={(computer) => {
            pairWith(computer);
            onConnected?.();
            close();
          }}
        />
      </SheetScroll>
    </>
  );
}

// ── who you are ──────────────────────────────────────────────────────────────

const EMAIL = /^\S+@\S+\.\S+$/;

/** Email and password, and a code when the account asks for one. With `email` given it only asks for the password again. */
export function SignInForm({ origin, email: known, onSignedIn }: { origin: string; email?: string; onSignedIn: (user: SessionUser) => void }) {
  const [email, setEmail] = useState(known ?? '');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  /** What was typed for the second step; null until the password was right and one is asked for. */
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordBox = useRef<TextInput>(null);

  const submit = async () => {
    if (busy) return;
    if (code === null && !EMAIL.test(email.trim())) return setError('Type your email address.');
    if (code === null && password === '') return setError('Type your password.');
    if (code !== null && code.trim() === '') return setError('Type the code.');
    setBusy(true);
    setError(null);
    try {
      const answer = code === null ? await signIn(origin, email.trim(), password) : { kind: 'user' as const, user: await enterCode(origin, code) };
      if (answer.kind === 'user') {
        haptic.done();
        onSignedIn(answer.user);
        return;
      }
      haptic.bump();
      setCode('');
    } catch (e) {
      haptic.no();
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
      if (e instanceof CodeError) setCode(e.over ? null : '');
    }
    setBusy(false);
  };
  const edit = (set: (t: string) => void) => (t: string) => {
    set(t);
    setError(null);
  };

  if (code !== null) {
    return (
      <View style={s.form}>
        <Txt v="body" color={C.dim}>
          Type the 6 digits your authenticator app shows, or one of your backup codes.
        </Txt>
        <FieldBox error={error !== null}>
          <Input
            value={code}
            onChangeText={edit(setCode)}
            placeholder="Code"
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
            testID="auth-code"
            accessibilityLabel="Sign-in code"
          />
        </FieldBox>
        {error && <Notice text={error} tone="red" icon="alert" testID="auth-error" />}
        <Btn title="Sign in" kind="primary" busy={busy} onPress={() => void submit()} testID="auth-submit" />
        <Btn title="Back" kind="plain" onPress={() => (setCode(null), setError(null))} testID="auth-back" />
      </View>
    );
  }
  return (
    <View style={s.form}>
      {known === undefined && (
        <FieldBox>
          <Input
            value={email}
            onChangeText={edit(setEmail)}
            placeholder="Email"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            returnKeyType="next"
            onSubmitEditing={() => passwordBox.current?.focus()}
            testID="auth-email"
            accessibilityLabel="Email"
          />
        </FieldBox>
      )}
      <FieldBox style={s.password}>
        <Input
          ref={passwordBox}
          style={s.grow}
          value={password}
          onChangeText={edit(setPassword)}
          placeholder="Password"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          textContentType="password"
          secureTextEntry={!shown}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
          testID="auth-password"
          accessibilityLabel="Password"
        />
        <IconBtn name="eye" label={shown ? 'Hide password' : 'Show password'} color={shown ? C.accent : C.faint} onPress={() => setShown((v) => !v)} style={s.eye} />
      </FieldBox>
      {error && <Notice text={error} tone="red" icon="alert" testID="auth-error" />}
      <Btn title="Sign in" kind="primary" busy={busy} onPress={() => void submit()} testID="auth-submit" />
      {known === undefined && (
        <Txt v="small" center>
          The same account you use on your computer. New accounts are made there.
        </Txt>
      )}
    </View>
  );
}

/** The password again, after the server ended this sign-in. Nothing on the phone is lost. */
export function SignInAgainSheet({ origin, user, onSignedIn, ...p }: SheetHandle & { origin: string; user: SessionUser; onSignedIn: (user: SessionUser) => void }) {
  return (
    <Sheet {...p} label="Sign in again" testID="signin-again">
      <SignInAgainBody origin={origin} user={user} onSignedIn={onSignedIn} />
    </Sheet>
  );
}

function SignInAgainBody({ origin, user, onSignedIn }: { origin: string; user: SessionUser; onSignedIn: (user: SessionUser) => void }) {
  const { close } = useSheet();
  return (
    <>
      <SheetHead title="Sign in again" />
      <SheetScroll>
        <Txt v="body" color={C.dim}>
          Your computer needs the password for {user.email} before it takes changes from this phone. Everything you did here is kept.
        </Txt>
        <SignInForm origin={origin} email={user.email} onSignedIn={(u) => (close(), onSignedIn(u))} />
      </SheetScroll>
    </>
  );
}

// ── the screen ───────────────────────────────────────────────────────────────

type Reach = 'checking' | 'ok' | 'no';

export function Welcome({ onSignedIn }: { onSignedIn: (user: SessionUser) => void }) {
  const insets = useSafeAreaInsets();
  const server = useServer();
  const name = useServerName();
  /** "Change" was pressed. Without a computer the form is there anyway, and goes the moment there is one, whoever paired it. */
  const [connecting, setConnecting] = useState(false);
  const [reach, setReach] = useState<Reach>('checking');

  useEffect(() => {
    if (server === null || connecting) return;
    let live = true;
    setReach('checking');
    void checkServer(server).then((r) => {
      if (live) setReach(r.kind === 'ok' ? 'ok' : 'no');
    });
    return () => {
      live = false;
    };
  }, [server, connecting]);

  // the computer this phone knows may have another address by now (one it only has an address of can't be told from others)
  const id = pairedId();
  useLooking(server !== null && !connecting && reach === 'no' && id !== null, { id }, pairWith);

  // "Open it here" on the computer's phone page
  useEffect(() => {
    const open = (url: string | null) => {
      const target = url ? readLink(url) : null;
      if (target?.kind !== 'connect') return;
      // V-08: any web page can open such a link, and what is typed next is a password. So it is
      // always asked, the first time too, with the code to compare
      void checkServer(target.origin).then((r) => {
        if (r.kind !== 'ok') return;
        void confirmComputer(r.computer, {
          onYes: () => {
            pairWith(r.computer);
            setConnecting(false);
          },
        });
      });
    };
    void Linking.getInitialURL().then(open, () => undefined);
    const sub = Linking.addEventListener('url', (e) => open(e.url));
    return () => sub.remove();
  }, []);

  let body: ReactNode;
  if (server === null || connecting) {
    body = (
      <>
        <Txt v="title" center>
          Connect to your computer
        </Txt>
        <Txt v="body" color={C.dim} center style={s.lead}>
          Prisms lives on your own computer. Join the same Wi-Fi, and this phone will find it.
        </Txt>
        <ConnectForm
          autoFind={server === null}
          onConnected={(computer) => {
            pairWith(computer);
            setConnecting(false);
          }}
        />
        {server !== null && <Btn title="Back" kind="plain" onPress={() => setConnecting(false)} testID="connect-back" />}
      </>
    );
  } else {
    body = (
      <>
        <Txt v="title" center>
          Prisms
        </Txt>
        <Txt v="body" color={C.dim} center style={s.lead}>
          Your vision, down to the hour.
        </Txt>
        <SignInForm origin={server} onSignedIn={onSignedIn} />
        {reach === 'no' && <Notice text={`Can't reach your computer at ${displayAddress(server)} right now.`} tone="amber" icon="alert" testID="server-unreachable" />}
        <Press style={s.server} onPress={() => setConnecting(true)} testID="change-server" accessibilityLabel="Change the computer this phone connects to">
          <Ic name="link" size={16} color={reach === 'ok' ? C.green : C.faint} />
          <Txt v="small">{name ?? displayAddress(server)}</Txt>
          <Txt v="smallMedium" color={C.accent}>
            Change
          </Txt>
        </Press>
      </>
    );
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={s.screen}>
      <ScrollView contentContainerStyle={[s.body, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + 28 }]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} overScrollMode="never">
        <View style={s.mark}>
          <Mark size={84} form="full" />
        </View>
        {body}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  grow: { flex: 1 },
  body: { flexGrow: 1, paddingHorizontal: GUTTER + 6, maxWidth: 520, width: '100%', alignSelf: 'center' },
  mark: { alignItems: 'center', marginBottom: 20 },
  lead: { marginTop: 6, marginBottom: 26 },
  form: { gap: 12 },
  password: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  eye: { marginVertical: 3 },
  finding: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 46 },
  server: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, marginTop: 14 },
});
