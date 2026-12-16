/**
 * Task templates (Plan › Projects only): a task kept to be made again, in any
 * project. This file holds
 *
 *   TaskTemplatesDialog  every template, side by side like a project's details
 *                        card: the list on the left, the one picked on the right
 *                        to edit, delete or add to a project;
 *   AddFromTemplate      the button that drops the templates open and adds the one
 *                        picked to a project (Outline, List and project details);
 *   SaveAsTemplate       the quiet button on a task's row.
 *
 * Every task made from a template carries its number: "#T3-144" is from T3
 * (core domain/task-ref.ts).
 */
import { useMemo, useRef, useState, type FormEvent } from 'react';

import { MAX_TITLE_LENGTH } from '@prisms/core';
import { Ic, Modal, type PrismsCommands, type TaskTemplate } from '@prisms/ui';

import { formatMinutes } from '../format';
import type { ProjectOverview } from '../projects-model';
import { article, lower, tr, useTerms } from '../terms';
import { AnchorPop } from './AnchorPop';
import { CommitField, Field, HoursInput, StepsField } from './ProjectFields';
import { ProjectEmblem } from './ProjectEmblem';
import { SearchPick } from './SearchPick';
import { useScrollFade } from './useScrollFade';

/** What the Projects tab hands its views so they can use templates. Left out where there are none (the roadmap, the archive). */
export interface TemplateTools {
  readonly templates: readonly TaskTemplate[];
  readonly add: (templateId: string, projectId: string) => Promise<unknown>;
  /** Keeps a task as a template; resolves to the template's id. */
  readonly save: (taskId: string) => Promise<string>;
  /** Opens the templates dialog, on one of them if given. */
  readonly manage: (templateId?: string) => void;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "1h 30m · 3 steps": what a template holds, in a few words. */
export function templateSummary(t: TaskTemplate): string {
  return [
    t.estimateMinutes !== null ? formatMinutes(t.estimateMinutes) : '',
    t.steps.length > 0 ? `${t.steps.length} ${t.steps.length === 1 ? 'step' : 'steps'}` : '',
    t.location,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A template's own number; a dash until it has synced. */
export function TemplateRef({ template }: { template: TaskTemplate }) {
  return (
    <span className="px-ref" title={template.ref ? tr(`Tasks made from it are numbered #${template.ref}-…`) : 'Numbered once it syncs'}>
      {template.ref ?? 'T–'}
    </span>
  );
}

export function AddFromTemplate({
  tools,
  projectId,
  testId,
  className = 'px-btn px-btn--sm px-btn--ghost',
}: {
  tools: TemplateTools;
  projectId: string;
  testId: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setError(null);
          setOpen((o) => !o);
        }}
      >
        <Ic name="layers" /> Add from template
      </button>
      {error && (
        <span className="px-error" role="alert">
          {error}
        </span>
      )}
      {open && (
        <AnchorPop anchor={button} onClose={close} width={300} label={tr('Add a task from a template')} className="px-pjf-pop px-tpl-pop" testId={`${testId}-pop`}>
          {tools.templates.length > 0 ? (
            <div ref={host} className="px-td-fade px-tpl-opts">
              <TemplateOptions
                templates={tools.templates}
                host={host}
                onPick={(id) => {
                  close(true);
                  tools.add(id, projectId).catch((e: unknown) => setError(messageOf(e)));
                }}
              />
            </div>
          ) : (
            <p className="px-tpl-none">{tr('No templates yet. Save a task as one, or make one from scratch.')}</p>
          )}
          <div className="px-pjf-pfoot">
            <span className="px-grow" />
            <button
              type="button"
              className="px-pjf-lnk"
              data-testid={`${testId}-manage`}
              onClick={() => {
                close(false);
                tools.manage();
              }}
            >
              {tools.templates.length > 0 ? 'Manage templates' : 'Make a template'}
            </button>
          </div>
        </AnchorPop>
      )}
    </>
  );
}

/** The open list. Its own component so the scroll fade attaches as it mounts. */
function TemplateOptions({
  templates,
  host,
  onPick,
}: {
  templates: readonly TaskTemplate[];
  host: React.RefObject<HTMLDivElement | null>;
  onPick: (id: string) => void;
}) {
  const list = useScrollFade<HTMLDivElement>(28, host);
  return (
    <div ref={list} className="px-td-fade-in">
      {templates.map((t) => (
        <button key={t.id} type="button" className="px-pjf-opt" data-testid={`tpl-opt-${t.id}`} onClick={() => onPick(t.id)}>
          <span>
            <b>{t.title}</b>
            {templateSummary(t) && <em>{templateSummary(t)}</em>}
          </span>
          <TemplateRef template={t} />
        </button>
      ))}
    </div>
  );
}

/** On a task's row: keep it as a template. Once kept, the same button opens that template. */
export function SaveAsTemplate({ tools, taskId, title }: { tools: TemplateTools; taskId: string; title: string }) {
  const [savedId, setSavedId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = useRef(false);
  const name = title || tr('Untitled task');
  const label = savedId ? `Open the template made from “${name}”` : `Save “${name}” as a template`;
  return (
    <button
      type="button"
      className={`px-pjf-ib px-pj-task-tpl${savedId ? ' px-pj-task-tpl--saved' : ''}${failed ? ' px-pj-task-tpl--bad' : ''}`}
      data-testid={`pj-task-tpl-${taskId}`}
      aria-label={label}
      title={failed ?? (savedId ? 'Saved as a template. Open it' : 'Save as template')}
      onClick={() => {
        if (savedId) return tools.manage(savedId);
        if (busy.current) return;
        busy.current = true;
        setFailed(null);
        tools
          .save(taskId)
          .then(setSavedId, (e: unknown) => setFailed(messageOf(e)))
          .finally(() => (busy.current = false));
      }}
    >
      <Ic name={failed ? 'alert' : savedId ? 'check' : 'layers'} />
    </button>
  );
}

// --- the dialog ----------------------------------------------------------------

export interface TaskTemplatesDialogProps {
  open: boolean;
  /** The template to open on, if any. */
  startId: string | null;
  templates: readonly TaskTemplate[];
  /** The projects a task can be added to (open ones). */
  projects: readonly ProjectOverview[];
  commands: PrismsCommands;
  onClose: () => void;
}

export function TaskTemplatesDialog(props: TaskTemplatesDialogProps) {
  return (
    <Modal open={props.open} size="card" label={tr('Task templates')} onClose={props.onClose} className="px-pjf px-tpl">
      {props.open && <TemplatesBody {...props} />}
    </Modal>
  );
}

function TemplatesBody({ startId, templates, projects, commands, onClose }: TaskTemplatesDialogProps) {
  const t = useTerms();
  const taskWord = lower(t.task.one);
  const [picked, setPicked] = useState<string | 'new' | null>(startId);
  const [error, setError] = useState<string | null>(null);
  const current = picked === 'new' ? null : (templates.find((x) => x.id === picked) ?? templates[0] ?? null);

  const run = (write: () => Promise<unknown>) => {
    setError(null);
    write().catch((e: unknown) => setError(messageOf(e)));
  };
  const navHost = useRef<HTMLDivElement>(null);
  const navList = useScrollFade<HTMLElement>(28, navHost);
  const bodyHost = useRef<HTMLDivElement>(null);
  const body = useScrollFade<HTMLDivElement>(28, bodyHost);

  return (
    <div className="px-pjf-grid" data-testid="tpl-dialog">
      <aside className="px-pjf-side">
        <div className="px-pjf-id">
          <h2>{tr('Task templates')}</h2>
          <div className="px-pjf-sts">
            <span className="px-pjf-st">{tr('Tasks you make again and again')}</span>
          </div>
        </div>
        <div ref={navHost} className="px-td-fade px-tpl-navw">
          <nav ref={navList} className="px-td-fade-in" aria-label="Templates">
            {templates.map((x) => (
              <button
                key={x.id}
                type="button"
                data-testid={`tpl-nav-${x.id}`}
                aria-current={current?.id === x.id ? 'page' : undefined}
                title={x.title}
                onClick={() => {
                  setError(null);
                  setPicked(x.id);
                }}
              >
                <span className="px-tpl-name">{x.title}</span>
                <TemplateRef template={x} />
              </button>
            ))}
          </nav>
        </div>
        <button type="button" className="px-tpl-new" data-testid="tpl-new" aria-pressed={current === null} onClick={() => setPicked('new')}>
          <Ic name="plus" /> New template
        </button>
      </aside>

      <div className="px-pjf-main">
        <header className="px-pjf-k">
          <h3>{current ? 'Edit template' : 'New template'}</h3>
          {current && <TemplateRef template={current} />}
          <span className="px-grow" />
          {current && <AddToProject key={current.id} projects={projects} add={(projectId) => commands.addFromTemplate(current.id, projectId)} run={run} />}
          <button type="button" className="px-pjf-ib px-pjf-ib--l" data-testid="tpl-close" aria-label="Close templates" onClick={onClose}>
            <Ic name="x" />
          </button>
        </header>
        <div ref={bodyHost} className="px-td-fade px-pjf-body">
          <div ref={body} className="px-td-fade-in">
            {current ? (
              <TemplateForm key={current.id} template={current} commands={commands} run={run} />
            ) : (
              <NewTemplate
                taskWord={taskWord}
                onCreate={(title) =>
                  run(async () => {
                    setPicked(await commands.createTemplate({ title }));
                  })
                }
              />
            )}
          </div>
        </div>
        <footer className="px-pjf-foot">
          {current && (
            <DeleteTemplate
              key={current.id}
              title={current.title}
              onDelete={() => {
                const i = templates.findIndex((x) => x.id === current.id);
                const next = templates[i + 1] ?? templates[i - 1] ?? null;
                run(() => commands.softDelete(current.id));
                setPicked(next?.id ?? 'new');
              }}
            />
          )}
          {error && (
            <p className="px-pjf-err" role="alert" data-testid="tpl-error">
              {error}
            </p>
          )}
          <span className="px-grow" />
          <button type="button" className="px-btn px-btn--primary" data-testid="tpl-done" onClick={onClose}>
            Ok
          </button>
        </footer>
      </div>
    </div>
  );
}

/** A template is saved once it has a name; until then nothing is. */
function NewTemplate({ taskWord, onCreate }: { taskWord: string; onCreate: (title: string) => void }) {
  const [title, setTitle] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = title.trim();
    if (clean) onCreate(clean);
  };
  return (
    <form className="px-pjf-in" onSubmit={submit} data-testid="tpl-new-form">
      <p className="px-pjf-hint px-pjf-hint--top">
        Name {article(taskWord)} you make often, then fill in what it always starts with. You can also save any {taskWord} as a template from its row in
        Outline or List.
      </p>
      <Field label="Name" htmlFor="tpl-new-title">
        <input
          id="tpl-new-title"
          className="px-pjf-inp"
          data-testid="tpl-new-title"
          autoFocus
          maxLength={MAX_TITLE_LENGTH}
          placeholder="Weekly report"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <div>
        <button type="submit" className="px-btn px-btn--primary" data-testid="tpl-create" disabled={!title.trim()}>
          Create template
        </button>
      </div>
    </form>
  );
}

/** Makes a task from the template on screen, in the project picked. */
function AddToProject({
  projects,
  add,
  run,
}: {
  projects: readonly ProjectOverview[];
  add: (projectId: string) => Promise<unknown>;
  run: (write: () => Promise<unknown>) => void;
}) {
  const projectWord = lower(useTerms().project.one);
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const options = useMemo(
    () =>
      projects.map((p) => ({
        id: p.id,
        label: p.node.title || `Untitled ${projectWord}`,
        lead: <ProjectEmblem color={p.visionHex} pct={p.pct} standing={p.standing} size={13} />,
      })),
    [projects, projectWord],
  );
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      {added !== null && (
        <p className="px-tpl-added" role="status" data-testid="tpl-added">
          <Ic name="check" /> <span>Added to {added}</span>
        </p>
      )}
      <button
        ref={button}
        type="button"
        className="px-btn"
        data-testid="tpl-add-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setAdded(null);
          setOpen((o) => !o);
        }}
      >
        Add to {article(projectWord)}
      </button>
      {open && (
        <AnchorPop anchor={button} onClose={close} width={280} label={tr('Add a task from this template to a project')} className="px-pjf-pop px-tpl-pop">
          <SearchPick
            options={options}
            placeholder={tr('Pick a project')}
            label={tr('Add a task from this template to a project')}
            testId="tpl-add-to"
            nothing={tr('No open projects')}
            onPick={(id) => {
              const name = options.find((o) => o.id === id)?.label ?? '';
              close(true);
              run(async () => {
                await add(id);
                setAdded(name);
              });
            }}
          />
        </AnchorPop>
      )}
    </>
  );
}

function TemplateForm({
  template,
  commands,
  run,
}: {
  template: TaskTemplate;
  commands: PrismsCommands;
  run: (write: () => Promise<unknown>) => void;
}) {
  const t = useTerms();
  const pd = t.pd;
  const taskWord = lower(t.task.one);
  return (
    <div className="px-pjf-in" data-testid={`tpl-form-${template.id}`}>
      <Field label="Name" htmlFor="tpl-title">
        <CommitField
          id="tpl-title"
          label="Template name"
          required
          className="px-pjf-inp"
          value={template.title}
          onCommit={(v) => run(() => commands.rename(template.id, v.trim().slice(0, MAX_TITLE_LENGTH)))}
        />
      </Field>
      <div className="px-pjf-f3">
        <Field label={pd.timeEach} htmlFor="tpl-hours">
          <HoursInput id="tpl-hours" label="Template hours" minutes={template.estimateMinutes} onCommit={(m) => run(() => commands.setEstimate(template.id, m))} />
        </Field>
        <Field label={pd.place} htmlFor="tpl-location" className="px-pjf-f3-2">
          <CommitField
            id="tpl-location"
            label="Template location"
            className="px-pjf-inp"
            value={template.location}
            placeholder={tr('Set per task')}
            onCommit={(v) => run(() => commands.patchTemplate(template.id, () => ({ location: v.trim() })))}
          />
        </Field>
      </div>
      <Field label={pd.defaultDetails} htmlFor="tpl-details">
        <CommitField
          id="tpl-details"
          label="Template details"
          multiline
          rows={3}
          className="px-pjf-inp px-pjf-inp--area"
          value={template.description}
          placeholder={tr('Set per task')}
          onCommit={(v) => run(() => commands.setDescription(template.id, v.trimEnd()))}
        />
      </Field>
      <StepsField
        idPrefix="tpl-step"
        label={pd.steps}
        itemLabel="Template step"
        blank={`${pd.steps}: set per ${taskWord}`}
        steps={template.steps}
        onChange={(change) => run(() => commands.patchTemplate(template.id, (cur) => ({ steps: change(cur.steps) })))}
      />
    </div>
  );
}

function DeleteTemplate({ title, onDelete }: { title: string; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="px-pjf-lnk px-pjf-lnk--red" data-testid="tpl-delete" onClick={() => setAsking(true)}>
        <Ic name="trash" /> Delete
      </button>
    );
  return (
    <span className="px-tpl-ask">
      <span title={title}>{tr('Delete it? Tasks made from it stay.')}</span>
      <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="tpl-delete-confirm" onClick={onDelete}>
        Delete
      </button>
      <button type="button" className="px-btn px-btn--sm" onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}
