/**
 * New habit, time goal or skill. Pick a kind (or a template), name it, and
 * answer only the questions that kind needs; the sentence under the form says
 * in plain words what it will do before it is created.
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { IsoDate } from '@prisms/core';
import { Ic, Modal, useNodeTree, visionColorOf, visionHex, type IconName } from '@prisms/ui';

import { CADENCE_SHORT, CADENCES, evenLadder, hm, modeOf, quotaTargetsOf, type Cadence, type HabitKind } from '../habit-board';
import { Chip, Row, Seg, StartDay, startText, Stepper } from './HabitControls';
import { HabitPent, KIND_LABEL, LevelMark } from './HabitMarks';
import { captureSwap } from './swapMotion';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

export const KIND_ICON: Record<HabitKind, IconName> = { habit: 'pentagon', time: 'clock', skill: 'ladder' };
const KIND_BLURB: Record<HabitKind, string> = {
  habit: 'Something you do. Check it off, or let a few minutes of practice check it off for you.',
  get time() {
    return tr('Hours you put in. The timer counts them on a vision or a project.');
  },
  skill: 'Practice hours that climb through levels toward mastery.',
};
const KINDS = ['habit', 'time', 'skill'] as const;
const PER: Record<Cadence, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };
const EVERY: Record<Cadence, string> = { day: 'every day', week: 'every week', month: 'every month', quarter: 'every quarter', year: 'every year' };

export interface HabitDraft {
  title: string;
  kind: HabitKind;
  cadence: Cadence;
  useTarget: boolean;
  target: number;
  strict: boolean;
  /** Time goal: hours a period, and where the clock counts (null = the whole vision). */
  hours: number;
  node: string | null;
  mastery: number;
  levels: number[];
  /** The day it began, when that is before today; null = today. */
  startsOn: IsoDate | null;
}

export const TEMPLATES: readonly { label: string; draft: Partial<HabitDraft> & { title: string; kind: HabitKind } }[] = [
  { label: 'Meditate 10 min a day', draft: { title: 'Meditate', kind: 'habit', cadence: 'day', useTarget: true, target: 10 } },
  { label: 'Read every day', draft: { title: 'Read 20 pages', kind: 'habit', cadence: 'day', useTarget: false } },
  { label: 'Deep work 10h a week', draft: { title: 'Deep work', kind: 'time', cadence: 'week', hours: 10 } },
  { label: 'Learn a language · 200h', draft: { title: 'Language practice', kind: 'skill', cadence: 'day', useTarget: true, target: 20, mastery: 200, levels: [10, 50, 100, 200] } },
  { label: 'Weekly review', draft: { title: 'Weekly review', kind: 'habit', cadence: 'week', useTarget: false } },
];

const blank = (kind: HabitKind): HabitDraft => ({
  title: '',
  kind,
  cadence: kind === 'time' ? 'week' : 'day',
  useTarget: false,
  target: 10,
  strict: false,
  hours: 2,
  node: null,
  mastery: 100,
  levels: [5, 25, 50, 100],
  startsOn: null,
});

export interface ComposerOpen {
  kind: HabitKind;
  template?: number;
}

export interface CreateHabitInput {
  visionId: string;
  title: string;
  streakMode: ReturnType<typeof modeOf>;
  dailyTargetMinutes?: number | null;
  masteryTargetHours?: number | null;
  levelThresholdsHours?: number[];
  quota?: { nodeId: string; minutes: number } | null;
  startsOn?: IsoDate | null;
}

export function HabitComposer({ open, today, onClose, onCreate }: {
  /** What to open with, or null when closed. */
  open: ComposerOpen | null;
  today: IsoDate;
  onClose: () => void;
  onCreate: (input: CreateHabitInput) => Promise<void>;
}) {
  const tree = useNodeTree();
  const visions = useMemo(
    () => [...tree.byId.values()].filter((n) => n.node_type === 'vision').sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1)),
    [tree],
  );
  const [m, setM] = useState<HabitDraft>(() => blank('habit'));
  const [visionId, setVisionId] = useState('');
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const sumRef = useRef<HTMLDivElement>(null);

  // Another kind (or a template) asks other questions: read the form as it stands,
  // then play the change once the new rows are in.
  const swap = useRef<(() => void)[]>([]);
  const swapTo = (next: (x: HabitDraft) => HabitDraft) => {
    swap.current = [captureSwap(rowsRef.current), captureSwap(sumRef.current)];
    setM(next);
  };
  useLayoutEffect(() => {
    const play = swap.current;
    swap.current = [];
    for (const p of play) p();
  }, [m]);

  // each opening starts fresh, from its kind or template
  useEffect(() => {
    if (!open) return;
    const t = open.template !== undefined ? TEMPLATES[open.template] : undefined;
    setM({ ...blank(t?.draft.kind ?? open.kind), ...(t?.draft ?? {}) });
    const id = window.setTimeout(() => nameRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [open]);

  const vision = visions.find((v) => v.id === visionId) ?? visions[0];
  const targets = useMemo(() => (vision ? quotaTargetsOf(tree, vision.id) : []), [tree, vision]);
  const node = targets.find((t) => t.id === m.node) ?? targets[0];
  const set = (p: Partial<HabitDraft>) => setM((x) => ({ ...x, ...p }));
  const title = m.title.trim();
  const levels = [...new Set(m.levels.filter((l) => l > 0))].sort((a, b) => a - b);
  const ready = title !== '' && !!vision && (m.kind !== 'time' || (!!node && m.hours > 0));

  async function create() {
    if (!ready || busy || !vision) {
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      if (m.kind === 'time') {
        await onCreate({ visionId: vision.id, title, streakMode: modeOf(m.cadence), quota: { nodeId: node!.id, minutes: Math.max(1, Math.round(m.hours * 60)) }, startsOn: m.startsOn });
      } else {
        await onCreate({
          visionId: vision.id,
          title,
          streakMode: modeOf(m.cadence, m.kind === 'habit' && m.strict),
          dailyTargetMinutes: m.useTarget ? m.target : null,
          masteryTargetHours: m.kind === 'skill' ? m.mastery : null,
          levelThresholdsHours: m.kind === 'skill' ? levels : [],
          startsOn: m.startsOn,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const name = title ? <b>{title}</b> : <b>It</b>;
  let sentence;
  if (m.kind === 'time') {
    sentence = <>{name} is met when {hm(m.hours * 60)} {PER[m.cadence]} is clocked on <b>{node?.title ?? tr('its vision')}</b>.</>;
  } else {
    const when = m.useTarget ? `after ${m.target} min of practice` : m.kind === 'skill' ? 'whenever you practice' : 'when you check it off';
    sentence =
      m.kind === 'skill' ? (
        <>{name} counts {EVERY[m.cadence]} {when}, and climbs {levels.length} level{levels.length === 1 ? '' : 's'} to mastery at <b>{m.mastery}h</b>.</>
      ) : (
        <>{name} is done {EVERY[m.cadence]} {when}{m.cadence === 'day' && m.strict ? ', and only if its planned sessions happened' : ''}.</>
      );
  }

  return (
    <Modal
      open={open !== null}
      title="New"
      size="card"
      className="px-hb-cmp-modal"
      onClose={onClose}
      actions={
        <>
          <span className="px-hb-note">Enter to create</span>
          <button type="button" className="px-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="px-btn px-btn--primary" data-testid="habit-add" disabled={!ready || busy} onClick={() => void create()}>
            <Ic name="plus" />
            Create
          </button>
        </>
      }
    >
      <div className="px-hb-cmp" data-testid="habit-form">
        <div className="px-hb-cmp-tpl">
          <span className="px-hb-eyebrow">Start from</span>
          {TEMPLATES.map((t, i) => (
            <Chip key={t.label} testId={`habit-tpl-${i}`} onClick={() => { swapTo(() => ({ ...blank(t.draft.kind), ...t.draft })); nameRef.current?.focus(); }}>
              {t.label}
            </Chip>
          ))}
        </div>
        <div className="px-hb-kinds" role="radiogroup" aria-label="Kind">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={m.kind === k}
              className="px-hb-kind"
              data-testid={`habit-kind-${k}`}
              onClick={() => swapTo((x) => ({ ...x, kind: k, cadence: k === 'time' && x.cadence !== 'day' && x.cadence !== 'week' && x.cadence !== 'month' ? 'week' : x.cadence }))}
            >
              <b><Ic name={KIND_ICON[k]} />{KIND_LABEL[k]}</b>
              <span>{KIND_BLURB[k]}</span>
            </button>
          ))}
          <span className="px-hb-kind-ring" data-at={KINDS.indexOf(m.kind)} aria-hidden />
        </div>
        <input
          ref={nameRef}
          className="px-hb-name"
          placeholder="Name it, like “Read 20 pages”"
          value={m.title}
          maxLength={80}
          data-testid="habit-title"
          aria-label="Name"
          onChange={(e) => set({ title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void create();
            }
          }}
        />
        <div className="px-hb-rows" ref={rowsRef}>
          <Row label="For">
            {visions.length === 0 ? (
              <span className="px-hb-note" data-testid="habit-no-vision">{tr('Habits belong to a vision. Create one on the Vision tab first.')}</span>
            ) : (
              visions.map((v) => (
                <Chip key={v.id} pressed={vision?.id === v.id} testId={`habit-vision-${v.id}`} onClick={() => { setVisionId(v.id); set({ node: null }); }}>
                  <VisionMark hex={visionHex(visionColorOf(v))} />
                  {v.title}
                </Chip>
              ))
            )}
          </Row>
          {/* keyed: a time goal's rows are never the others' rows with new words in them */}
          {m.kind === 'time' ? (
            <Fragment key="time">
              <Row label="Goal">
                <Stepper value={m.hours} step={0.5} min={0.5} decimals={2} unit="hours" label="hours" testId="habit-quota-hours" onChange={(hours) => set({ hours })} />
                <Seg label="Every" value={m.cadence} testId="habit-quota-cad" options={[['day', 'a day'], ['week', 'a week'], ['month', 'a month']] as const} onChange={(cadence) => set({ cadence })} />
              </Row>
              <Row label="Counted on" note={tr('Time clocked on any task inside it counts. It is met by the clock, never by a check-off.')}>
                {targets.map((t) => (
                  <Chip key={t.id} pressed={node?.id === t.id} testId={`habit-quota-node-${t.id}`} onClick={() => set({ node: t.id })}>
                    {t.whole ? <VisionMark hex={visionHex(visionColorOf(vision))} /> : <Ic name="layers" />}
                    {t.title}
                    {t.whole && <small>{tr('whole vision')}</small>}
                  </Chip>
                ))}
              </Row>
            </Fragment>
          ) : (
            <Fragment key="practice">
              <Row label="How often">
                <Seg label="How often" value={m.cadence} testId="habit-mode" options={CADENCES.map((c) => [c, CADENCE_SHORT[c]] as const)} onChange={(cadence) => set({ cadence })} />
              </Row>
              <Row label={m.kind === 'skill' ? 'Each time' : 'Done when'}>
                <Seg
                  label="Done when"
                  value={m.useTarget ? 'target' : 'check'}
                  testId="habit-done"
                  options={m.kind === 'skill' ? ([['check', 'Any practice counts'], ['target', 'At least…']] as const) : ([['check', 'I check it off'], ['target', 'After practice of…']] as const)}
                  onChange={(v) => set({ useTarget: v === 'target' })}
                />
                {m.useTarget && <Stepper value={m.target} step={5} min={1} unit="min" label="minutes" testId="habit-target" onChange={(target) => set({ target })} />}
              </Row>
              {m.kind === 'skill' && (
                <>
                  <Row label="Mastery at">
                    <Stepper value={m.mastery} step={10} min={1} unit="hours" label="mastery hours" testId="habit-mastery" onChange={(mastery) => set({ mastery, levels: m.levels.map((l) => Math.min(l, mastery)) })} />
                  </Row>
                  <Row label="Levels" note="Practice is the time clocked on its sessions. Each level lights when its hours are in.">
                    <LevelEditor levels={levels} mastery={m.mastery} onChange={(next) => set({ levels: next })} />
                  </Row>
                </>
              )}
              {m.kind === 'habit' && m.cadence === 'day' && (
                <Row label="Strict">
                  <button type="button" className={`px-switch${m.strict ? ' px-switch--on' : ''}`} aria-pressed={m.strict} data-testid="habit-strict" onClick={() => set({ strict: !m.strict })}>
                    <span className="px-switch-knob" />
                    Only count days whose planned sessions happened
                  </button>
                </Row>
              )}
            </Fragment>
          )}
          <Row
            label="Started"
            note={
              m.startsOn === null
                ? undefined
                : m.kind === 'time'
                  ? `Time clocked since ${startText(m.startsOn, today)} counts.`
                  : 'Once it is created, mark the days you already kept.'
            }
          >
            <StartDay value={m.startsOn ?? today} today={today} testId="habit-start" onChange={(day) => set({ startsOn: day === today ? null : day })} />
          </Row>
        </div>
        <div className="px-hb-sum" ref={sumRef}>
          <span className="px-hb-sum-mark" aria-hidden>
            {m.kind === 'skill' ? <LevelMark level={0} frac={0.05} size={28} /> : <HabitPent state={m.kind === 'time' ? 0.35 : 0} size={26} />}
          </span>
          <p data-testid="habit-sentence">{sentence}</p>
        </div>
      </div>
    </Modal>
  );
}

/** A skill's level marks: remove one, add the next (double the last), or lay an even ladder to mastery. */
export function LevelEditor({ levels, mastery, onChange }: { levels: readonly number[]; mastery: number; onChange: (next: number[]) => void }) {
  const tidy = (xs: number[]) => [...new Set(xs.filter((x) => x > 0))].sort((a, b) => a - b);
  return (
    <>
      {levels.map((t, i) => (
        <span key={`${i}-${t}`} className="px-hb-lvlchip" data-testid={`habit-level-${i}`}>
          L{i + 1} · {t}h
          <button type="button" aria-label={`Remove level ${i + 1}`} onClick={() => onChange(levels.filter((_, j) => j !== i))}>
            <Ic name="x" />
          </button>
        </span>
      ))}
      <Chip testId="habit-level-add" onClick={() => { const last = levels.at(-1) ?? 0; onChange(tidy([...levels, Math.min(mastery, last ? last * 2 : 5)])); }}>
        <Ic name="plus" />
        Level
      </Chip>
      <Chip testId="habit-level-even" onClick={() => onChange(evenLadder(mastery))}>
        <Ic name="wand" />
        Even ladder
      </Chip>
    </>
  );
}
