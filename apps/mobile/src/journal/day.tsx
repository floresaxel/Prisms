/** Any day's note, with the day before and after one tap away. */
import { useEffect, useState } from 'react';

import { addDays } from '@prisms/core';
import { MONTHS, weekdayLongOf } from '@prisms/ui/model/agenda-days';

import { goBack, type PageProps } from '../nav';
import { useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { IconBtn } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { PushedPage } from '../ui/page';
import { DayNote } from './note';

export function DayScreen({ route }: PageProps<'day'>) {
  const { today } = useTaskFacts();
  const [date, setDate] = useState(route.params.date);
  useEffect(() => setDate(route.params.date), [route.params.date]);
  const move = (n: number) => {
    haptic.tick();
    setDate((d) => addDays(d, n));
  };
  const year = date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`;
  return (
    <PushedPage
      title={date === today ? 'Today' : weekdayLongOf(date)}
      dim={`${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]!.slice(0, 3)}${year}`}
      onBack={goBack}
      right={
        <>
          <IconBtn name="chevl" label="The day before" color={C.ink} onPress={() => move(-1)} testID="day-prev" />
          <IconBtn name="chevr" label="The day after" color={C.ink} onPress={() => move(1)} testID="day-next" />
        </>
      }
      testID="day-page"
    >
      <DayNote key={date} date={date} />
    </PushedPage>
  );
}
