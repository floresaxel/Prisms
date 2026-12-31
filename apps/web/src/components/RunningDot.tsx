/**
 * The pulsing "this task's timer is live" dot, for task lists (Tasks, Agenda): the
 * same mark as the top bar's timer and the task card, small, in front of the title.
 */
import { RunMark } from './RunMark';

export { useRunningTaskIds } from '@prisms/ui/model/running-tasks';

export function RunningDot({ running }: { running: boolean }) {
  if (!running) return null;
  return (
    <span className="px-rdot" title="Clocked in" data-testid="running-dot">
      <RunMark tone="blue" size={10} wave={false} />
    </span>
  );
}
