/** Text in one of the app's styles. Grows with the phone's own text size, up to where rows still hold. */
import { forwardRef, useState } from 'react';
import { PixelRatio, StyleSheet, Text, TextInput, type TextInputProps, type TextProps, type TextStyle } from 'react-native';

import { C, T } from '../theme';

export type TextVariant = keyof typeof T;

export const MAX_SCALE = 1.35;

export function Txt({ v = 'body', color, center, style, ...rest }: TextProps & { v?: TextVariant; color?: string; center?: boolean }) {
  const extra: TextStyle = {};
  if (color !== undefined) extra.color = color;
  if (center) extra.textAlign = 'center';
  return <Text maxFontSizeMultiplier={MAX_SCALE} {...rest} style={[T[v], extra, style]} />;
}

/**
 * Digits that change every second. A screen reader would announce each change, so
 * they are left out for it; the control they are in says what it is.
 */
export function Ticking(props: Parameters<typeof Txt>[0]) {
  return <Txt {...props} importantForAccessibility="no" accessibilityElementsHidden />;
}

/**
 * A text input with no box of its own: the row or card it sits in is the box.
 * One that takes several lines is as tall as its text. That height is Android's
 * own (`onContentSizeChange`): React Native's measuring of a filled input comes
 * out as nothing on newer Androids.
 */
export const Input = forwardRef<TextInput, TextInputProps & { v?: TextVariant }>(function Input({ v = 'body', style, onContentSizeChange, ...rest }, ref) {
  const [content, setContent] = useState(0);
  const line = Math.ceil(T[v].fontSize * 1.5 * Math.min(MAX_SCALE, PixelRatio.getFontScale()));
  const asked = StyleSheet.flatten(style)?.minHeight;
  const least = Math.max(line, typeof asked === 'number' ? asked : 0, rest.multiline ? content : 0);
  return (
    <TextInput
      ref={ref}
      maxFontSizeMultiplier={MAX_SCALE}
      placeholderTextColor={C.faint}
      selectionColor={C.blueBrd}
      cursorColor={C.accent}
      underlineColorAndroid="transparent"
      {...rest}
      onContentSizeChange={(e) => {
        setContent(Math.ceil(e.nativeEvent.contentSize.height));
        onContentSizeChange?.(e);
      }}
      // a fixed line height clips descenders in Android's own text input
      style={[T[v], { lineHeight: undefined, padding: 0, margin: 0 }, style, { minHeight: least }]}
    />
  );
});
