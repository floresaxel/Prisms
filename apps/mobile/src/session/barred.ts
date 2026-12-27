/**
 * An iPhone lets an app on the local network only once its owner has said so, and
 * tells nobody when they have not: the computer just seems to be off. So wherever
 * that is said, this is added.
 */
import { Platform } from 'react-native';

export const MAY_BE_BARRED = Platform.OS === 'ios' ? " If all of that is so, allow Local Network for Prisms in this iPhone's Settings." : '';
