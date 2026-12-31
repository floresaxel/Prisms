/**
 * A task's checklist steps under its row (W3 task_steps): added on Enter, ticked,
 * deleted (hover button) and renamed in place by clicking their text, like a
 * task's title.
 *
 * Testids: substeps-<taskId>, step-add-<taskId>,
 * step-toggle-<stepId>, step-title-<stepId>, step-rename-input-<stepId>,
 * step-delete-<stepId>.
 */
import { initialSortOrder, sortOrderBetween, type TaskStep } from '@prisms/core';
import { Ic, type PrismsCommands } from '@prisms/ui';

import { usePersistedText } from '../drafts';
import { EditableText } from './TaskDetail';

export function SubstepPanel({ taskId, steps, commands }: { taskId: string; steps: readonly TaskStep[]; commands: PrismsCommands }) {
  const [draft, setDraft] = usePersistedText(`step-draft.${taskId}`);
  async function add() {
    const t = draft.trim();
    if (t === '') return;
    const last = steps.at(-1)?.sort_order ?? null;
    const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
    await commands.addStep({ taskId, title: t, sortOrder });
    setDraft('');
  }
  return (
    <div className="px-substeps" id={`substeps-${taskId}`} data-testid={`substeps-${taskId}`}>
      {steps.map((s) => (
        <SubstepRow key={s.id} step={s} commands={commands} />
      ))}
      <div className="px-addstep">
        <input
          data-testid={`step-add-${taskId}`}
          placeholder="Add a step — Enter to save"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void add();
            }
          }}
        />
      </div>
    </div>
  );
}

function SubstepRow({ step, commands }: { step: TaskStep; commands: PrismsCommands }) {
  return (
    <div className={`px-sstep${step.done ? ' px-sstep--done' : ''}`}>
      <button
        className={`px-ss-ck${step.done ? ' px-ss-ck--done' : ''}`}
        data-testid={`step-toggle-${step.id}`}
        aria-label="toggle step"
        onClick={() => void commands.toggleStep(step.id, !step.done)}
      >
        <Ic name="check" />
      </button>
      {/* click the text to rename it in place, as with a task's title */}
      <EditableText
        value={step.title}
        onSave={(t) => void commands.renameStep(step.id, t)}
        label="Step title"
        testId={`step-title-${step.id}`}
        inputTestId={`step-rename-input-${step.id}`}
        className="px-sstep-txt"
      />
      <button
        type="button"
        className="px-sstep-ed px-sstep-del"
        data-testid={`step-delete-${step.id}`}
        aria-label={`Delete step “${step.title}”`}
        title="Delete step"
        onClick={() => void commands.removeStep(step.id)}
      >
        <Ic name="x" />
      </button>
    </div>
  );
}
