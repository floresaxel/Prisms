/** The palette every vision takes its colour from. */
import { StyleSheet, View } from 'react-native';

import { VISION_PALETTE, type VisionColor } from '@prisms/ui';

import { C } from '../theme';
import { Touch } from './controls';
import { haptic } from './haptics';
import { Ic } from './icon';
import { Txt } from './text';

export function Swatches({ value, onPick, taken, auto, testID }: { value: VisionColor | null; onPick: (c: VisionColor | null) => void; taken?: ReadonlySet<string>; /** Offer "no colour of its own": the colour it wears then. */ auto?: string; testID: string }) {
  return (
    <View style={s.wrap} accessibilityRole="radiogroup">
      {auto !== undefined && (
        <Touch onPress={() => (haptic.tick(), onPick(null))} style={s.hit} accessibilityRole="radio" accessibilityState={{ selected: value === null }} accessibilityLabel="Its usual colour" testID={`${testID}-auto`}>
          <View style={[s.dot, { backgroundColor: auto }, value === null && { borderColor: C.surface, boxShadow: `0px 0px 0px 2.5px ${auto}` }]}>
            <Txt v="smallMedium" color="#fff">
              A
            </Txt>
          </View>
        </Touch>
      )}
      {VISION_PALETTE.map((c) => {
        const used = taken?.has(c.id) ?? false;
        const on = c.id === value;
        return (
          <Touch
            key={c.id}
            disabled={used}
            onPress={() => (haptic.tick(), onPick(c.id))}
            style={s.hit}
            accessibilityRole="radio"
            accessibilityState={{ selected: on, disabled: used }}
            accessibilityLabel={used ? `${c.label}, taken` : c.label}
            testID={`${testID}-${c.id}`}
          >
            <View style={[s.dot, { backgroundColor: c.hex, opacity: used ? 0.16 : 1 }, on && { borderColor: C.surface, boxShadow: `0px 0px 0px 2.5px ${c.hex}` }]}>{on && <Ic name="check" size={16} color="#fff" weight={2.8} />}</View>
          </Touch>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  hit: { width: '10%', minWidth: 32, height: 46, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
});
