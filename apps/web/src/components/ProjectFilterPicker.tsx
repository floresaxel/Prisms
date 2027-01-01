/**
 * Which projects a list shows: all of them, a vision's, or some picked by hand — or every
 * task by itself, last touched first ("By recency"). A button in the top bar with its menu
 * under it, and × beside it while it is anything but all projects.
 */
import { useEffect, useRef, useState } from 'react';

import type { Node, TreeIndex } from '@prisms/core';
import { Ic } from '@prisms/ui';

import { projectFilterLabel, visionOptionsForProjects, type ProjectFilter } from '../tasks-by-project';
import { tr } from '../terms';
import { ProjectDot } from './ProjectDot';

export function ProjectFilterPicker({
  tree,
  liveProjects,
  visions,
  filter,
  onChange,
  recent,
  onRecent,
}: {
  tree: TreeIndex;
  liveProjects: readonly Node[];
  visions: readonly ReturnType<typeof visionOptionsForProjects>[number][];
  filter: ProjectFilter;
  /** Any choice of projects, which also ends "By recency". */
  onChange: (next: ProjectFilter) => void;
  recent: boolean;
  onRecent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as globalThis.Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const liveIds = new Set(liveProjects.map((p) => p.id));
  const selectedIds = filter.kind === 'projects' ? new Set(filter.projectIds.filter((id) => liveIds.has(id))) : new Set<string>();
  const label = recent ? 'By recency' : projectFilterLabel(filter, tree, liveProjects);
  const on = recent || filter.kind !== 'all';

  const toggleProject = (projectId: string) => {
    const next = new Set(selectedIds);
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    if (next.size === 0) onChange({ kind: 'all' });
    else onChange({ kind: 'projects', projectIds: [...next] });
  };

  return (
    <div ref={wrapRef} className="px-pfilter">
      <button
        type="button"
        className={`px-pfilter-btn${on ? ' px-pfilter-btn--on' : ''}`}
        data-testid="byproject-filter-btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Ic name="sliders" />
        <span className="px-pfilter-lbl">{label}</span>
        <Ic name="chevd" className="px-ic px-pfilter-chev" />
      </button>
      {on && (
        <button
          type="button"
          className="px-pfilter-clr"
          data-testid="byproject-filter-clear"
          aria-label={tr('Show all projects')}
          title={tr('Show all projects')}
          onClick={() => onChange({ kind: 'all' })}
        >
          <Ic name="x" />
        </button>
      )}
      {open && (
        <div
          className="px-pfilter-pop"
          role="dialog"
          aria-label={tr('Filter projects')}
          data-testid="byproject-filter-menu"
        >
          <div className="px-pfilter-top">
            <button
              type="button"
              className={`px-pfilter-opt${on ? '' : ' px-pfilter-opt--on'}`}
              data-testid="byproject-filter-all"
              aria-pressed={!on}
              onClick={() => {
                onChange({ kind: 'all' });
                setOpen(false);
              }}
            >
              <span>{tr('All projects')}</span>
              <span className="px-sec-cnt">{liveProjects.length}</span>
            </button>
            <button
              type="button"
              className={`px-pfilter-opt${recent ? ' px-pfilter-opt--on' : ''}`}
              data-testid="byproject-filter-recent"
              aria-pressed={recent}
              title={tr('Every task by itself, the last one clocked, added or edited first')}
              onClick={() => {
                onRecent();
                setOpen(false);
              }}
            >
              By recency
            </button>
          </div>

          {visions.length > 0 && (
            <div className="px-pfilter-grp">
              <div className="px-pfilter-hd">{tr('By vision')}</div>
              <div className="px-pfilter-chips">
                {visions.map((v) => {
                  const active = filter.kind === 'vision' && filter.visionId === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`px-fchip${active ? ' px-fchip--on' : ''}`}
                      data-testid={`byproject-filter-vision-${v.id}`}
                      aria-pressed={active}
                      onClick={() => {
                        onChange(active ? { kind: 'all' } : { kind: 'vision', visionId: v.id });
                        setOpen(false);
                      }}
                    >
                      <span className="px-pfilter-vdot" style={{ background: v.hex }} aria-hidden="true" />
                      {v.title}
                      <span className="px-sec-cnt">{v.projectCount}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {liveProjects.length > 0 && (
            <div className="px-pfilter-grp">
              <div className="px-pfilter-hd">{tr('Specific projects')}</div>
              <div className="px-pfilter-list">
                {liveProjects.map((p) => {
                  const checked = selectedIds.has(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`px-pfilter-opt${checked ? ' px-pfilter-opt--on' : ''}`}
                      data-testid={`byproject-filter-proj-${p.id}`}
                      aria-pressed={checked}
                      onClick={() => toggleProject(p.id)}
                    >
                      <span className="px-pfilter-chk" aria-hidden="true">
                        {checked && <Ic name="check" />}
                      </span>
                      <ProjectDot tree={tree} projectId={p.id} testId={`filter-dot-${p.id}`} />
                      <span className="px-pfilter-name">{p.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
