// The order matters: gestures first, then what the shared code expects of a browser, then the app.
import 'react-native-gesture-handler';
import 'react-native-get-random-values';
import './src/boot/install';
import './src/crypto-setup';

import { registerRootComponent } from 'expo';

import { App } from './App';

registerRootComponent(App);
