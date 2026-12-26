/** Chips in one line that slides sideways, out to both edges of the screen. */
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { GUTTER } from '../theme';

export function ChipStrip({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      overScrollMode="never"
      // chips that all fit stay put, and a swipe over them turns the page
      alwaysBounceHorizontal={false}
      keyboardShouldPersistTaps="handled"
      // it slides on its own, inside pages that slide too
      nestedScrollEnabled
      style={[s.out, style]}
      contentContainerStyle={s.in}
      testID={testID}
    >
      {children}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  out: { marginHorizontal: -GUTTER, flexGrow: 0 },
  in: { paddingHorizontal: GUTTER, gap: 8, paddingVertical: 4 },
});
