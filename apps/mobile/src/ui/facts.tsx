/** What a sheet or a page says about its thing: the name you can edit in place, and one fact a line. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { MAX_TITLE_LENGTH } from '@prisms/core';

import { C, T } from '../theme';
import { Press } from './controls';
import { Card } from './layout';
import { Input, Txt } from './text';

export function Facts({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <Card style={[s.facts, style]} testID={testID}>
      {children}
    </Card>
  );
}

/** One fact: what it is called on the left, what it says after it. Tapping it changes it. */
export function Fact({ label, children, onPress, testID }: { label: string; children: ReactNode; onPress?: () => void; testID?: string }) {
  return (
    <Press style={s.fact} onPress={onPress} dim={onPress ? 0.55 : 1} testID={testID} accessibilityRole={onPress ? 'button' : 'text'} accessibilityLabel={label}>
      <Txt v="body" color={C.dim} style={s.label}>
        {label}
      </Txt>
      <View style={s.value}>{children}</View>
    </Press>
  );
}

/** What a fact says, and under it a remark when there is one. */
export const Value = ({ text, sub, dim = false, color, lines = 2 }: { text: string; sub?: string | null; dim?: boolean; color?: string; lines?: number }) => (
  <View style={s.shrink}>
    <Txt v="body" color={color ?? (dim ? C.faint : C.ink)} numberOfLines={lines}>
      {text}
    </Txt>
    {sub ? <Txt v="small">{sub}</Txt> : null}
  </View>
);

/** The name is the text itself: tap and type. Empty is never saved. */
export function TitleField({
  title,
  onSave,
  v = 'h1',
  dim = false,
  editable = true,
  label,
  placeholder,
  style,
  testID,
}: {
  title: string;
  onSave: (t: string) => void;
  v?: keyof typeof T;
  dim?: boolean;
  editable?: boolean;
  label: string;
  placeholder?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
}) {
  const [draft, setDraft] = useState(title);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(title);
  }, [title, editing]);
  const latest = useRef({ draft, title, onSave });
  latest.current = { draft, title, onSave };
  const save = () => {
    const { draft: d, title: was, onSave: write } = latest.current;
    const t = d.replace(/\s+/g, ' ').trim();
    if (t !== '' && t !== was) write(t);
    else setDraft(was);
  };
  // leaving with the keyboard up keeps what was typed
  useEffect(() => () => save(), []);
  return (
    <Input
      v={v}
      style={[dim && { color: C.dim }, style]}
      value={draft}
      onChangeText={(t) => setDraft(t.replace(/\n/g, ' '))}
      multiline
      scrollEnabled={false}
      editable={editable}
      maxLength={MAX_TITLE_LENGTH}
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      placeholder={placeholder}
      onFocus={() => setEditing(true)}
      onBlur={() => (setEditing(false), save())}
      accessibilityLabel={label}
      testID={testID}
    />
  );
}

const s = StyleSheet.create({
  shrink: { flexShrink: 1 },
  facts: { paddingVertical: 4 },
  fact: { flexDirection: 'row', alignItems: 'center', minHeight: 46, paddingVertical: 8 },
  label: { width: 94, paddingRight: 6 },
  value: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 },
});
