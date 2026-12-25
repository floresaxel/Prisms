/**
 * Finishing something that was never given a project. Saying which one it moved
 * forward keeps the chain whole; "nothing in particular" is a fair answer too.
 */
import type { Node } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';
import { tr } from '@prisms/ui/model/terms';

import { haptic } from '../ui/haptics';
import { showToast } from '../ui/overlay';
import { attempt, finishTask } from './parts';
import { openProjectPick } from './project-pick';

export function completeCapture(commands: PrismsCommands, task: Node, then?: () => void): void {
  openProjectPick({
    title: 'What was it for?',
    text: tr('Say which project it moved forward, and it counts towards that.'),
    none: 'Nothing in particular',
    onPick: (parentId) => {
      then?.();
      if (parentId === null) {
        finishTask(commands, task);
        return;
      }
      haptic.done();
      void attempt(async () => {
        await commands.promoteActivity(task.id, { parentId });
        await commands.checkOff(task.id);
      }).then((ok) => {
        if (ok) showToast({ text: `Done: ${task.title}`, icon: 'check', tone: 'good', action: { label: 'Undo', onPress: () => void attempt(() => commands.uncheck(task.id)) } });
      });
    },
  });
}
