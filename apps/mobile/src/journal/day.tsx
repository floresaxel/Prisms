/** Any note: a day's, or the one of a week, a month or a quarter, with the one before and after one tap away. */
import { useEffect, useState } from 'react';

import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { goBack, type PageProps } from '../nav';
import { useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { IconBtn, Segmented } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { PushedPage } from '../ui/page';
import { NoteOf } from './note';
import { dayIn, NOTE_SCALES, noteHeading, noteStart, stepNote, type NoteScale } from './scale';

export function DayScreen({ route }: PageProps<'day'>) {
  const { today } = useTaskFacts();
  const format = useWeekFormatPref();
  const { date: asked, scale: askedScale = 'day' } = route.params;
  const opened = () => ({ scale: askedScale, date: dayIn(askedScale, noteStart(askedScale, asked, format), today, format) });
  const [at, setAt] = useState<{ scale: NoteScale; date: string }>(opened);
  // a link to another note while this page is up
  useEffect(() => setAt(opened()), [asked, askedScale]);
  const { scale, date } = at;
  const move = (n: number) => {
    haptic.tick();
    setAt({ scale, date: stepNote(scale, date, n, today, format) });
  };
  return (
    <PushedPage
      {...noteHeading(scale, date, today, format)}
      onBack={goBack}
      right={
        <>
          <IconBtn name="chevl" label={`The ${scale} before`} color={C.ink} onPress={() => move(-1)} testID="day-prev" />
          <IconBtn name="chevr" label={`The ${scale} after`} color={C.ink} onPress={() => move(1)} testID="day-next" />
        </>
      }
      testID="day-page"
    >
      <Segmented options={NOTE_SCALES} value={scale} onChange={(next) => setAt({ scale: next, date })} testID="note-scale" />
      <NoteOf scale={scale} date={date} />
    </PushedPage>
  );
}
