/**
 * Completing an Inbox capture — shared by the Tasks Inbox and My Day's
 * "Captured for today". The capture's row wears the round check on its left
 * (InboxCheck); clicking it opens CompleteInboxDialog, because a capture has no
 * project yet: either give it one (promote, then check off — it becomes an
 * ordinary completed task) or complete it as it is, an unfocused task.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { Node } from '@prisms/core';
import { Modal, useNodeTree, type PrismsCommands, type PromoteTarget } from '@prisms/ui';

import { primeCompleteSound } from '../complete-sound';
import { projectPickGroups } from '../project-pick-groups';
import { markCompleted } from '../row-exit';
import { CheckFace } from './CheckFace';
import { ProjectPicker } from './ProjectPicker';
import type { NewProjectApi } from './useNewProject';
import { tr } from '../terms';

export function InboxCheck({ activity, onComplete, testId }: { activity: Node; onComplete: () => void; testId?: string }) {
  return (
    // The label leaves the title out: the row already names the item, and an
    // item called e.g. "Assign…" would otherwise share a name with that button.
    <button className="px-ckb" data-testid={testId ?? `inbox-check-${activity.id}`} aria-label="Complete this capture" title="Complete" onClick={onComplete}>
      <CheckFace />
    </button>
  );
}

/**
 * Give a capture its project and check it off in one go — the dialog's "Assign &
 * complete", and the Inbox row's check when a project is already picked there.
 */
export function assignAndComplete(commands: PrismsCommands, id: string, parentId: string) {
  primeCompleteSound();
  markCompleted(id); // before the assign: that already takes it out of Unassigned
  void commands.promoteActivity(id, { parentId }).then(() => commands.checkOff(id));
}

export function CompleteInboxDialog({ activity, targets, newProject, commands, onClose }: { activity: Node | null; targets: PromoteTarget[]; newProject: NewProjectApi | undefined; commands: PrismsCommands; onClose: () => void }) {
  // Like the Inbox row: nothing preselected, so the dialog opens on "Complete as unfocused task".
  const [parentId, setParentId] = useState('');
  const selected = targets.some((t) => t.id === parentId) ? parentId : '';
  const submittedRef = useRef(false);
  const tree = useNodeTree();
  const groups = useMemo(() => projectPickGroups(tree, targets), [tree, targets]);

  useEffect(() => {
    if (activity) submittedRef.current = false;
    else setParentId('');
  }, [activity]);

  function finish(withProject: boolean) {
    if (!activity || submittedRef.current) return;
    submittedRef.current = true;
    const id = activity.id;
    const targetParent = selected;
    setParentId('');
    onClose();
    if (withProject) {
      assignAndComplete(commands, id, targetParent);
    } else {
      primeCompleteSound();
      markCompleted(id);
      void commands.checkOff(id);
    }
  }

  return (
    <Modal
      open={activity !== null}
      title={`Complete “${activity?.title ?? ''}”`}
      onClose={onClose}
      actions={
        <>
          <button className="px-btn" onClick={onClose}>Cancel</button>
          {/* One button: unfocused until a project is picked, then the blue "Assign & complete". */}
          {selected === '' ? (
            <button className="px-btn" data-testid="inbox-complete-unfocused" onClick={() => finish(false)}>
              {tr('Complete as unfocused task')}
            </button>
          ) : (
            <button className="px-btn px-btn--primary" data-testid="inbox-complete-promote" onClick={() => finish(true)}>
              Assign &amp; complete
            </button>
          )}
        </>
      }
    >
      <div data-testid="inbox-complete-dialog">
        <p className="px-modal-sub">{tr("This capture isn't in a project yet. Pick one so the work counts toward that project, or just complete it as an unfocused task.")}</p>
        <div className="px-field">
          <span>{tr('Add to a project')}</span>
          <span className="px-promote px-promote--field">
            <ProjectPicker
              variant="field"
              groups={groups}
              targets={targets}
              value={selected}
              onChange={setParentId}
              testId="inbox-complete-target"
              emptyLabel={tr('No project to add it to')}
              newProject={newProject}
            />
          </span>
        </div>
      </div>
    </Modal>
  );
}
