/** Small, deliberate taps of the phone: a choice made, something finished, something picked up. */
import * as Haptics from 'expo-haptics';

const quietly = (p: Promise<unknown>) => void p.catch(() => undefined);

export const haptic = {
  /** A choice moved: a tab, a chip, a step of a slider. */
  tick: () => quietly(Haptics.selectionAsync()),
  /** Something started or was picked up. */
  bump: () => quietly(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  /** Something is done. */
  done: () => quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** It didn't go through. */
  no: () => quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
};
