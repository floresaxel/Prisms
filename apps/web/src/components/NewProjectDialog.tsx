/**
 * Create-a-project dialog (Plan › Projects): sets a project's identity,
 * placement (roadmap + outcome), brief, definition of done, rough size,
 * schedule window, hours budget, and tags in one atomic `node.create` command.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { roadmapDisplayTitle, type Node } from '@prisms/core';
import { Modal, visionColorOf, visionHex } from '@prisms/ui';

import {
  normalizeProjectTags,
  withProjectDetails,
} from '../projects-model';
import { PROJECT_SIZES, readOutcomes, type ProjectSize } from '../roadmap-flow';
import { lower, useTerms, tr } from '../terms';
import { VisionMark } from './VisionMark';

export interface NewProjectPayload {
  roadmapId: string;
  title: string;
  description: string;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  attributes: Record<string, unknown>;
}

export function NewProjectDialog({
  open,
  busy = false,
  visions,
  roadmaps,
  defaultRoadmapId,
  onClose,
  onCreate,
  onNavigate,
}: {
  open: boolean;
  busy?: boolean;
  visions: readonly Node[];
  roadmaps: readonly Node[];
  defaultRoadmapId?: string | null;
  onClose: () => void;
  onCreate: (values: NewProjectPayload) => void;
  onNavigate?: (href: string) => void;
}) {
  const t = useTerms();
  const [title, setTitle] = useState('');
  const [roadmapId, setRoadmapId] = useState('');
  const [outcomeId, setOutcomeId] = useState<string>('');
  const [description, setDescription] = useState('');
  const [doneWhen, setDoneWhen] = useState('');
  const [size, setSize] = useState<ProjectSize | null>(null);
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [budgetHours, setBudgetHours] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const defaultRef = useRef(defaultRoadmapId);
  defaultRef.current = defaultRoadmapId;
  const roadmapsRef = useRef(roadmaps);
  roadmapsRef.current = roadmaps;

  useEffect(() => {
    if (!open) return;
    const list = roadmapsRef.current;
    const preferred = defaultRef.current && list.some((r) => r.id === defaultRef.current) ? defaultRef.current : (list[0]?.id ?? '');
    setTitle('');
    setRoadmapId(preferred);
    setOutcomeId('');
    setDescription('');
    setDoneWhen('');
    setSize(null);
    setStartDate('');
    setDueDate('');
    setBudgetHours('');
    setTagsText('');
    setError(null);
  }, [open]);

  const visionById = useMemo(() => new Map(visions.map((v) => [v.id, v])), [visions]);
  const selectedRoadmap = useMemo(() => roadmaps.find((r) => r.id === roadmapId) ?? null, [roadmaps, roadmapId]);
  const selectedVision = selectedRoadmap?.parent_id ? visionById.get(selectedRoadmap.parent_id) : undefined;
  const outcomes = useMemo(() => (selectedRoadmap ? readOutcomes(selectedRoadmap.attributes) : []), [selectedRoadmap]);

  // Group roadmaps by owning vision for a clear, structured picker.
  const groupedRoadmaps = useMemo(() => {
    const groups = visions
      .map((v) => ({ vision: v, items: roadmaps.filter((r) => r.parent_id === v.id) }))
      .filter((g) => g.items.length > 0);
    const orphan = roadmaps.filter((r) => !r.parent_id || !visionById.has(r.parent_id));
    if (orphan.length > 0) groups.push({ vision: null as unknown as Node, items: orphan });
    return groups;
  }, [visions, roadmaps, visionById]);

  const parsedBudget = useMemo(() => {
    const t = budgetHours.trim();
    if (!t) return null;
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return NaN;
    return Math.round(n * 60);
  }, [budgetHours]);

  const valid = title.trim() !== '' && roadmapId !== '' && !Number.isNaN(parsedBudget);

  function submit() {
    if (busy) return;
    if (title.trim() === '') {
      setError(tr('Give the project a name.'));
      return;
    }
    if (!roadmapId) {
      setError(tr('Pick a roadmap for this project.'));
      return;
    }
    if (Number.isNaN(parsedBudget)) {
      setError('Hours budget must be a positive number.');
      return;
    }
    if (startDate && dueDate && startDate > dueDate) {
      setError('Target date must be on or after the start date.');
      return;
    }
    const tags = normalizeProjectTags(tagsText.split(','));
    const attributes = withProjectDetails(
      {},
      {
        outcomeId: outcomes.some((o) => o.id === outcomeId) ? outcomeId : null,
        doneWhen: doneWhen.trim(),
        size,
        tags,
      },
    );
    onCreate({
      roadmapId,
      title: title.trim(),
      description: description.trim(),
      startDate: startDate || null,
      dueDate: dueDate || null,
      estimateMinutes: parsedBudget,
      attributes,
    });
  }

  return (
    <Modal
      open={open}
      size="card"
      title={`New ${lower(t.project.one)}`}
      subtitle={tr('Shape the project itself — where it belongs, what done looks like, and its rough window.')}
      onClose={onClose}
      actions={
        roadmaps.length === 0 ? (
          <>
            <button type="button" className="px-btn" onClick={onClose}>
              Close
            </button>
            {onNavigate && (
              <button
                type="button"
                className="px-btn px-btn--primary"
                onClick={() => {
                  onClose();
                  onNavigate(visions.length === 0 ? '/vision' : '/roadmap');
                }}
              >
                {visions.length === 0 ? tr('Go to Vision') : tr('Go to Roadmap')}
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="px-btn" data-testid="pj-new-cancel" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="px-btn px-btn--primary"
              data-testid="pj-new-submit"
              disabled={busy || !valid}
              onClick={submit}
            >
              Create {lower(t.project.one)}
            </button>
          </>
        )
      }
    >
      {roadmaps.length === 0 ? (
        <p className="px-muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {visions.length === 0
            ? tr('Every project belongs to a roadmap under a vision. Start by creating a vision first.')
            : tr('Every project belongs to a roadmap. Create a roadmap under one of your visions first.')}
        </p>
      ) : (
        <div className="px-pj-form">
          <div className="px-vd-field">
            <label className="px-vd-lbl" htmlFor="pj-new-title">
              Name
            </label>
            <input
              id="pj-new-title"
              className="px-vd-input"
              data-testid="pj-new-title"
              placeholder="e.g. Launch mobile onboarding"
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && valid) submit();
              }}
            />
          </div>

          <div className="px-pj-form-row">
            <div className="px-vd-field">
              <label className="px-vd-lbl" htmlFor="pj-new-roadmap">
                {t.roadmap.one}
              </label>
              <label className="px-scope px-pj-scope-full">
                <VisionMark hex={visionHex(visionColorOf(selectedVision))} />
                <select
                  id="pj-new-roadmap"
                  data-testid="pj-new-roadmap"
                  value={roadmapId}
                  onChange={(e) => {
                    setRoadmapId(e.target.value);
                    setOutcomeId('');
                    setError(null);
                  }}
                >
                  {groupedRoadmaps.map((g) => (
                    <optgroup key={g.vision?.id ?? 'none'} label={g.vision?.title ?? tr('No vision')}>
                      {g.items.map((r) => (
                        <option key={r.id} value={r.id}>
                          {roadmapDisplayTitle(r)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            </div>

            {outcomes.length > 0 && (
              <div className="px-vd-field">
                <label className="px-vd-lbl" htmlFor="pj-new-outcome">
                  Delivers {lower(t.outcome.one)}
                </label>
                <select
                  id="pj-new-outcome"
                  className="px-vd-input"
                  data-testid="pj-new-outcome"
                  value={outcomeId}
                  onChange={(e) => setOutcomeId(e.target.value)}
                >
                  <option value="">{tr('No specific outcome')}</option>
                  {outcomes.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name || t.outcome.one}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="px-vd-field">
            <label className="px-vd-lbl" htmlFor="pj-new-done-when">
              {t.pd.doneWhen}
            </label>
            <input
              id="pj-new-done-when"
              className="px-vd-input"
              data-testid="pj-new-done-when"
              placeholder={tr('One sentence: what is true once this project is finished?')}
              value={doneWhen}
              onChange={(e) => setDoneWhen(e.target.value)}
            />
          </div>

          <div className="px-vd-field">
            <label className="px-vd-lbl" htmlFor="pj-new-desc">
              {t.profile === 'friendly' ? 'Brief & context' : t.pd.brief}
            </label>
            <textarea
              id="pj-new-desc"
              className="px-vd-input"
              data-testid="pj-new-desc"
              placeholder={tr('Why this project matters, key constraints, scope boundaries…')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="px-pj-form-row px-pj-form-row--3">
            <div className="px-vd-field">
              <label className="px-vd-lbl" htmlFor="pj-new-start">
                Start date
              </label>
              <input
                id="pj-new-start"
                type="date"
                className="px-vd-input"
                data-testid="pj-new-start"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="px-vd-field">
              <label className="px-vd-lbl" htmlFor="pj-new-due">
                Target date
              </label>
              <input
                id="pj-new-due"
                type="date"
                className="px-vd-input"
                data-testid="pj-new-due"
                value={dueDate}
                onChange={(e) => {
                  setDueDate(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="px-vd-field">
              <label className="px-vd-lbl" htmlFor="pj-new-budget">
                {t.profile === 'friendly' ? 'Hours budget' : t.pd.hours}
              </label>
              <input
                id="pj-new-budget"
                type="number"
                min="0.5"
                step="0.5"
                className="px-vd-input"
                data-testid="pj-new-budget"
                placeholder="e.g. 24"
                value={budgetHours}
                onChange={(e) => {
                  setBudgetHours(e.target.value);
                  setError(null);
                }}
              />
            </div>
          </div>

          <div className="px-pj-form-row">
            <div className="px-vd-field" style={{ marginBottom: 0 }}>
              <span className="px-vd-lbl">{t.profile === 'friendly' ? 'Rough size' : t.pd.size}</span>
              <div className="px-rf-seg" role="group" aria-label="Rough size">
                {PROJECT_SIZES.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    aria-pressed={size === s.value}
                    data-testid={`pj-new-size-${s.value}`}
                    onClick={() => setSize(size === s.value ? null : s.value)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="px-vd-field" style={{ marginBottom: 0 }}>
              <label className="px-vd-lbl" htmlFor="pj-new-tags">
                {t.pd.tags}
              </label>
              <input
                id="pj-new-tags"
                className="px-vd-input"
                data-testid="pj-new-tags"
                placeholder="design, launch, q4"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>
          </div>

          {error && (
            <p className="px-vd-err" data-testid="pj-new-error">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
