/**
 * Prisms on a phone. Opens on the account it was last signed in as, from the
 * phone's own database, without waiting for a network; the server is asked in
 * the background who is signed in (src/session/sync.ts).
 */
import { useCallback, useEffect, useState } from 'react';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { claimAccountClientState } from '@prisms/ui/model/account-state';
import { readCachedUser, rememberUser, type SessionUser } from '@prisms/ui/model/session-boot';

import { loadDeviceId } from './src/device';
import { loadServer, useServer } from './src/session/server';
import { Welcome } from './src/session/welcome';
import { SignedIn } from './src/shell';
import { C } from './src/theme';
import { Boundary } from './src/ui/boundary';
import { Btn } from './src/ui/controls';
import { Empty } from './src/ui/layout';
import { OverlayHost } from './src/ui/overlay';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export function App() {
  const server = useServer();
  const [user, setUser] = useState<SessionUser | null>(readCachedUser);
  const [device, setDevice] = useState<'loading' | 'ready' | 'failed'>('loading');

  const load = useCallback(() => {
    setDevice('loading');
    Promise.all([loadDeviceId(), loadServer()]).then(
      () => setDevice('ready'),
      () => setDevice('failed'),
    );
  }, []);
  useEffect(load, [load]);

  const signedIn = useCallback((next: SessionUser) => {
    claimAccountClientState(next.id); // what somebody else left here goes first (V-17)
    rememberUser(next);
    setUser(next);
  }, []);
  const signedOut = useCallback(() => setUser(null), []);

  return (
    <GestureHandlerRootView style={s.root}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        {device !== 'loading' && (
          <View style={s.root} onLayout={() => void SplashScreen.hideAsync().catch(() => undefined)}>
            {device === 'failed' ? (
              <View style={s.centre}>
                <Empty title="Prisms couldn't start" text="This phone's secure storage did not answer. Try again, or restart the phone." action={<Btn title="Try again" kind="primary" onPress={load} />} />
              </View>
            ) : user !== null && server !== null ? (
              <Boundary where="app">
                <SignedIn key={user.id} user={user} origin={server} onSwitch={signedIn} onSignedOut={signedOut} />
              </Boundary>
            ) : (
              <>
                <Welcome onSignedIn={signedIn} />
                <OverlayHost toastBottom={24} />
              </>
            )}
          </View>
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  centre: { flex: 1, justifyContent: 'center' },
});
