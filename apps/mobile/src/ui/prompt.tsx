/** One line of text, asked for in a small sheet: a name, an address. */
import { useState } from 'react';

import { MAX_TITLE_LENGTH } from '@prisms/core';

import { Btn, FieldBox } from './controls';
import { openSheet, Sheet, SheetHead, SheetScroll, useSheet } from './overlay';
import { Input, Txt } from './text';

interface AskSpec {
  title: string;
  text?: string;
  value?: string;
  placeholder?: string;
  yes: string;
  max?: number;
  multiline?: boolean;
  /** Let an empty answer through (it clears what was there). */
  empty?: boolean;
  keyboard?: 'default' | 'url';
  /** A password: dots, no suggestions. */
  secure?: boolean;
  onDone: (text: string) => void;
}

export const askText = (spec: AskSpec): void => {
  openSheet((p) => (
    <Sheet {...p} label={spec.title} testID="ask-sheet">
      <Body {...spec} />
    </Sheet>
  ));
};

function Body({ title, text, value = '', placeholder, yes, max = MAX_TITLE_LENGTH, multiline = false, empty = false, keyboard = 'default', secure = false, onDone }: AskSpec) {
  const { close } = useSheet();
  const [draft, setDraft] = useState(value);
  const ready = empty || draft.trim() !== '';
  const done = () => {
    if (!ready) return;
    close();
    onDone(secure ? draft : draft.trim());
  };
  return (
    <>
      <SheetHead title={title} />
      <SheetScroll>
        {text && <Txt v="small">{text}</Txt>}
        <FieldBox style={multiline && { minHeight: 96, justifyContent: 'flex-start', paddingVertical: 13 }}>
          <Input
            value={draft}
            onChangeText={setDraft}
            placeholder={placeholder}
            autoFocus
            maxLength={max}
            multiline={multiline}
            keyboardType={keyboard}
            autoCapitalize={keyboard === 'url' || secure ? 'none' : 'sentences'}
            autoCorrect={keyboard !== 'url' && !secure}
            secureTextEntry={secure}
            returnKeyType="done"
            onSubmitEditing={multiline ? undefined : done}
            testID="ask-text"
          />
        </FieldBox>
        <Btn title={yes} kind="primary" disabled={!ready} onPress={done} testID="ask-done" />
      </SheetScroll>
    </>
  );
}
