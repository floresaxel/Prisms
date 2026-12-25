/** Today: the day as a list of what to do, and as hours on a clock. */
import { useEffect, useState } from 'react';

import { MONTHS_SHORT, weekdayLongOf } from '@prisms/ui/model/agenda-days';
import { tr } from '@prisms/ui/model/terms';

import type { TabProps } from '../nav';
import { useTaskFacts } from '../tasks/parts';
import { PagedScreen } from '../ui/page';
import { AgendaPage } from './agenda';
import { MyDayPage } from './my-day';

const PAGES = ['myday', 'agenda'] as const;

export function TodayTab({ route, navigation }: TabProps<'Today'>) {
  const { today } = useTaskFacts();
  const [page, setPage] = useState<string>('myday');
  const asked = route.params?.page;
  useEffect(() => {
    if (asked === undefined) return;
    if ((PAGES as readonly string[]).includes(asked)) setPage(asked);
    navigation.setParams({ page: undefined });
  }, [asked, navigation]);
  return (
    <PagedScreen
      title={weekdayLongOf(today)}
      dim={`${Number(today.slice(8))} ${MONTHS_SHORT[Number(today.slice(5, 7)) - 1]}`}
      page={page}
      onPage={setPage}
      pages={[
        { key: 'myday', label: tr('My Day'), render: () => <MyDayPage /> },
        { key: 'agenda', label: tr('Agenda'), render: () => <AgendaPage /> },
      ]}
      testID="today"
    />
  );
}
