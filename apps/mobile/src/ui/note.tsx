/**
 * Notes: drawn as a page, written as Markdown (which is what the web keeps). A
 * tap on the page starts writing; the tools appear with the keyboard.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View, type NativeSyntheticEvent, type TextInput, type TextInputSelectionChangeEventData, type TextStyle } from 'react-native';

import { C, F, R, T } from '../theme';
import { HOLDS_OTHERS, Press } from './controls';
import { haptic } from './haptics';
import { Ic, type IconName } from './icon';
import { continueList, readMarkdown, threeDashes, toggleCheck, toolLine, toolWrap, type Block, type Edit, type LineTool, type Span } from './markdown';
import { Input, MAX_SCALE, Txt } from './text';

// ── the page ─────────────────────────────────────────────────────────────────

function Spans({ spans, style }: { spans: readonly Span[]; style: TextStyle }) {
  return (
    <Text style={style} maxFontSizeMultiplier={MAX_SCALE}>
      {spans.map((x, i) => {
        const own: TextStyle = {};
        // a family per weight, so bold and italic are told by family and slant
        if (x.bold) own.fontFamily = F.semi;
        if (x.italic) own.fontStyle = 'italic';
        if (x.strike) own.textDecorationLine = 'line-through';
        if (x.code) {
          own.fontFamily = F.mono;
          own.fontSize = 14;
          own.color = C.slate;
        }
        if (x.link) {
          own.color = C.accent;
          own.textDecorationLine = 'underline';
        }
        return (
          <Text key={i} style={own} onPress={x.link ? () => void Linking.openURL(x.link!).catch(() => undefined) : undefined}>
            {x.text}
          </Text>
        );
      })}
    </Text>
  );
}

const HEADING: Record<1 | 2 | 3, TextStyle> = {
  1: { ...T.h1, marginTop: 8 },
  2: { ...T.h2, marginTop: 6 },
  3: { ...T.bodySemi, marginTop: 4 },
};
const BODY: TextStyle = { ...T.body, lineHeight: 24 };

export const Markdown = memo(function Markdown({ text, onToggle, color }: { text: string; onToggle?: (line: number) => void; color?: string }) {
  const tint: TextStyle = color === undefined ? BODY : { ...BODY, color };
  return (
    <View style={s.page}>
      {readMarkdown(text).map((b, i) => (
        <BlockView key={i} block={b} body={tint} onToggle={onToggle} />
      ))}
    </View>
  );
});

function BlockView({ block: b, body, onToggle }: { block: Block; body: TextStyle; onToggle?: (line: number) => void }) {
  switch (b.kind) {
    case 'heading':
      return <Spans spans={b.spans} style={HEADING[b.level]} />;
    case 'text':
      return <Spans spans={b.spans} style={body} />;
    case 'rule':
      return <View style={s.rule} />;
    case 'quote':
      return (
        <View style={s.quote}>
          <Spans spans={b.spans} style={{ ...body, color: C.dim }} />
        </View>
      );
    case 'check':
      return (
        <View style={[s.item, { marginLeft: b.depth * 18 }]}>
          <Press
            style={s.boxHit}
            disabled={!onToggle}
            onPress={() => (haptic.tick(), onToggle?.(b.line))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: b.done }}
            accessibilityLabel={b.spans.map((x) => x.text).join('')}
            testID={`note-check-${b.line}`}
          >
            <View style={[s.box, b.done && s.boxOn]}>{b.done && <Ic name="check" size={13} color="#fff" weight={2.8} />}</View>
          </Press>
          <View style={s.grow}>
            <Spans spans={b.spans} style={b.done ? { ...body, color: C.faint, textDecorationLine: 'line-through' } : body} />
          </View>
        </View>
      );
    default:
      return (
        <View style={[s.item, { marginLeft: b.depth * 18 }]}>
          <View style={s.bulletSpace}>{b.kind === 'number' ? <Txt style={[body, s.number]}>{b.n}.</Txt> : <View style={s.bullet} />}</View>
          <View style={s.grow}>
            <Spans spans={b.spans} style={body} />
          </View>
        </View>
      );
  }
}

// ── writing ──────────────────────────────────────────────────────────────────

const IOS = Platform.OS === 'ios';

const TOOLS: readonly { key: LineTool | 'bold' | 'italic'; icon: IconName | null; label: string }[] = [
  { key: 'checklist', icon: 'tasklist', label: 'Checklist' },
  { key: 'list', icon: 'list', label: 'List' },
  { key: 'heading', icon: null, label: 'Heading' },
  { key: 'bold', icon: null, label: 'Bold' },
  { key: 'italic', icon: null, label: 'Italic' },
  { key: 'quote', icon: null, label: 'Quote' },
];
const GLYPH: Record<string, { text: string; style: TextStyle }> = {
  heading: { text: 'H', style: { fontFamily: F.displaySemi, fontSize: 17 } },
  bold: { text: 'B', style: { fontFamily: F.bold, fontSize: 17 } },
  italic: { text: 'I', style: { fontFamily: F.medium, fontStyle: 'italic', fontSize: 17 } },
  quote: { text: '”', style: { fontFamily: F.displaySemi, fontSize: 26, lineHeight: 34 } },
};

/** How long after the last key a note is saved. Leaving it saves at once. */
const SAVE_MS = 900;

/**
 * A note you can read and write. `onSave` gets the whole text, a moment after
 * the typing stops and when it is left.
 */
export function NoteField({
  text: stored,
  placeholder,
  onSave,
  editable = true,
  minHeight = 96,
  autoFocus = false,
  onEditing,
  testID,
}: {
  text: string;
  placeholder: string;
  onSave: (text: string) => void;
  editable?: boolean;
  minHeight?: number;
  autoFocus?: boolean;
  onEditing?: (editing: boolean) => void;
  testID?: string;
}) {
  const [editing, setEditing] = useState(autoFocus);
  const [draft, setDraft] = useState(stored);
  const box = useRef<TextInput>(null);
  const sel = useRef({ start: stored.length, end: stored.length });
  /** A caret position set by a tool or a carried-on list, for one render. */
  const [caret, setCaret] = useState<{ start: number; end: number } | undefined>(undefined);
  /** iOS tells where the caret was before a text was changed in here, and nothing of where it was put: that word is passed over. */
  const outdated = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ draft, stored, onSave });
  latest.current = { draft, stored, onSave };

  // a change from another device shows, unless this one is being written in
  useEffect(() => {
    if (!editing) setDraft(stored);
  }, [stored, editing]);

  const save = useCallback(() => {
    clearTimeout(timer.current);
    const { draft: now, stored: was, onSave: write } = latest.current;
    if (now !== was) write(now);
  }, []);
  // leaving the page mid-sentence keeps the sentence
  useEffect(() => () => save(), [save]);

  const change = (next: string) => {
    latest.current.draft = next;
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_MS);
  };
  const apply = (e: Edit) => {
    sel.current = { start: e.at, end: e.at };
    setCaret({ start: e.at, end: e.at });
    change(e.text);
  };
  const typed = (next: string) => {
    const before = latest.current.draft;
    // the caret after this key: where it was, moved by what was typed
    const at = sel.current.end + (next.length - before.length);
    const carried = continueList(before, next, at) ?? (IOS ? threeDashes(next, at) : null);
    outdated.current = IOS && carried !== null;
    if (carried) apply(carried);
    else change(next);
  };
  const open = () => {
    if (!editable) return;
    // the caret starts at the end; Android says so, iOS doesn't
    const end = latest.current.draft.length;
    sel.current = { start: end, end };
    outdated.current = false;
    setCaret(undefined);
    setEditing(true);
    onEditing?.(true);
    requestAnimationFrame(() => box.current?.focus());
  };
  const leave = () => {
    save();
    setEditing(false);
    onEditing?.(false);
  };
  const use = (key: (typeof TOOLS)[number]['key']) => {
    haptic.tick();
    const { start, end } = sel.current;
    apply(key === 'bold' ? toolWrap(latest.current.draft, start, end, '**') : key === 'italic' ? toolWrap(latest.current.draft, start, end, '*') : toolLine(latest.current.draft, start, key));
    box.current?.focus();
  };

  if (!editing) {
    return (
      <Press onPress={open} dim={editable ? 0.8 : 1} disabled={false} style={{ minHeight }} {...(/\[[ xX]\]/.test(draft) && HOLDS_OTHERS)} testID={testID} accessibilityLabel={draft === '' ? placeholder : 'Edit the note'}>
        {draft.trim() === '' ? (
          <Txt v="body" color={C.faint} style={BODY_LINE}>
            {placeholder}
          </Txt>
        ) : (
          <Markdown
            text={draft}
            onToggle={
              editable
                ? (line) => {
                    const next = toggleCheck(latest.current.draft, line);
                    latest.current.draft = next;
                    setDraft(next);
                    save();
                  }
                : undefined
            }
          />
        )}
      </Press>
    );
  }
  return (
    <View>
      <View style={[s.tools, IOS && s.toolsWide]}>
        {TOOLS.map((t) => (
          <Press key={t.key} style={[s.tool, IOS && s.toolWide]} onPress={() => use(t.key)} accessibilityLabel={t.label} testID={`note-tool-${t.key}`}>
            {t.icon ? (
              <Ic name={t.icon} size={19} color={C.dim} weight={2} />
            ) : (
              <Text style={[s.glyph, GLYPH[t.key]!.style]} allowFontScaling={false}>
                {GLYPH[t.key]!.text}
              </Text>
            )}
          </Press>
        ))}
        {/* Return makes a new line, and an iPhone has no key that puts the keyboard away */}
        {IOS && (
          <Press style={[s.tool, s.toolWide]} onPress={() => box.current?.blur()} accessibilityLabel="Done writing" testID="note-done">
            <Ic name="check" size={20} color={C.accent} weight={2.4} />
          </Press>
        )}
      </View>
      <Input
        ref={box}
        value={draft}
        onChangeText={typed}
        placeholder={placeholder}
        multiline
        scrollEnabled={false}
        autoFocus={autoFocus}
        textAlignVertical="top"
        style={[s.input, { minHeight }]}
        selection={caret}
        onSelectionChange={(e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
          if (outdated.current) {
            outdated.current = false;
            return;
          }
          sel.current = e.nativeEvent.selection;
          // the forced caret is used up: let the finger and the keyboard have it again
          if (caret) setCaret(undefined);
        }}
        onBlur={leave}
        testID={testID && `${testID}-input`}
      />
    </View>
  );
}

const BODY_LINE = { lineHeight: 24 };

const s = StyleSheet.create({
  page: { gap: 9 },
  grow: { flex: 1 },
  rule: { height: 1, backgroundColor: C.border, marginVertical: 6 },
  quote: { borderLeftWidth: 3, borderLeftColor: C.border2, paddingLeft: 13 },
  item: { flexDirection: 'row', alignItems: 'flex-start' },
  boxHit: { width: 34, minHeight: 28, paddingTop: 2.5, marginVertical: -2 },
  box: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.7, borderColor: C.focus, backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: C.ink, borderColor: C.ink },
  bulletSpace: { width: 24, minHeight: 24 },
  bullet: { width: 5.5, height: 5.5, borderRadius: 3, backgroundColor: C.dim, marginTop: 9.5, marginLeft: 6 },
  number: { color: C.dim },
  tools: { flexDirection: 'row', gap: 2, alignSelf: 'flex-start', backgroundColor: C.fillSoft, borderRadius: R.md, marginBottom: 10 },
  tool: { width: 46, height: 42, alignItems: 'center', justifyContent: 'center' },
  // one more of them than fits the narrowest iPhone at full width: they share the line
  toolsWide: { alignSelf: 'stretch' },
  toolWide: { flex: 1, width: undefined },
  glyph: { color: C.dim, includeFontPadding: false },
  input: { fontSize: 16, lineHeight: 24 },
});
