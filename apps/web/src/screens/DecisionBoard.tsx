/**
 * Decision board (§1.2, §6.0): a weighted matrix for prioritizing projects.
 * Criteria are columns with editable weights; projects are rows; each cell is
 * a 0–10 score. The live ranking (priority = Σ weight×score / Σ weight, from
 * core) reorders instantly as weights or scores change — all offline.
 *
 * Each board is a white card like the rest of Plan: the matrix on the left, the
 * ranking beside it, every project wearing its pentagon. Clicking a project
 * (on Plan › Projects) opens its details card.
 */
import { useState, type FormEvent } from 'react';

import type { TreeIndex } from '@prisms/core';
import {
  Ic,
  Skeleton,
  useCommands,
  useDecisionBoards,
  useDecisionsHydrated,
  useNodeTree,
  type CommandContext,
  type DecisionBoardView,
} from '@prisms/ui';

import { ProjectDot } from '../components/ProjectDot';
import { usePersistedText } from '../drafts';
import { tr } from '../terms';

function ProjectName({ id, title, tree, onSelectProject }: { id: string; title: string; tree: TreeIndex; onSelectProject?: (id: string) => void }) {
  return (
    <span className="px-pj-dec-name">
      <ProjectDot tree={tree} projectId={id} testId={null} />
      {onSelectProject ? (
        <button type="button" className="px-pj-dec-pick" title={tr('Open this project')} onClick={() => onSelectProject(id)}>
          {title}
        </button>
      ) : (
        <span>{title}</span>
      )}
    </span>
  );
}

function BoardGrid({
  view,
  ctx,
  tree,
  onSelectProject,
}: {
  view: DecisionBoardView;
  ctx: CommandContext;
  tree: TreeIndex;
  onSelectProject?: (id: string) => void;
}) {
  const commands = useCommands(ctx);
  const [label, setLabel] = usePersistedText(`decisions.new-criterion.${view.board.id}`);
  const [weight, setWeight] = useState('1');

  async function addCriterion(e: FormEvent) {
    e.preventDefault();
    const w = Number(weight);
    if (label.trim() === '' || !(w > 0)) return;
    await commands.createCriterion({ boardId: view.board.id, label: label.trim(), weight: w });
    setLabel('');
    setWeight('1');
  }

  return (
    <div className="px-pj-view px-pj-dec-board" data-testid={`board-${view.board.id}`}>
      <div className="px-pj-view-bar">
        <h2 className="px-pj-dec-title">{view.board.title}</h2>
        <span className="px-pj-view-lbl">
          {view.criteria.length} {view.criteria.length === 1 ? 'criterion' : 'criteria'} · {view.projects.length} project
          {view.projects.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="px-pj-dec-body">
        <div className="px-pj-dec-matrix">
          {view.criteria.length === 0 ? (
            <p className="px-td-hint">{tr('Add a criterion — what makes a project worth doing first? — then score each project 0–10.')}</p>
          ) : view.projects.length === 0 ? (
            <p className="px-td-hint">{tr('No projects to score yet.')}</p>
          ) : (
            <div className="px-pj-dec-scroll">
              <table className="px-pj-dec-table">
                <thead>
                  <tr>
                    <th>{tr('Project')}</th>
                    {view.criteria.map((c) => (
                      <th key={c.id}>
                        <span className="px-pj-dec-crit">{c.label}</span>
                        <label className="px-pj-dec-weight" title="Weight: how much this criterion counts">
                          ×
                          <input
                            type="number"
                            min="0.1"
                            step="0.1"
                            aria-label={`Weight of ${c.label}`}
                            value={c.weight}
                            data-testid={`weight-${c.id}`}
                            onChange={(e) => {
                              const w = Number(e.target.value);
                              if (w > 0) void commands.setCriterionWeight(c.id, w);
                            }}
                          />
                        </label>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view.projects.map((project) => (
                    <tr key={project.id}>
                      <td>
                        <ProjectName id={project.id} title={project.title} tree={tree} onSelectProject={onSelectProject} />
                      </td>
                      {view.criteria.map((c) => {
                        const cell = view.scores.get(`${c.id}:${project.id}`);
                        return (
                          <td key={c.id}>
                            <input
                              className="px-pj-dec-score"
                              type="number"
                              min="0"
                              max="10"
                              step="1"
                              placeholder="–"
                              aria-label={`${project.title}: ${c.label}`}
                              value={cell?.score ?? ''}
                              data-testid={`score-${c.id}-${project.id}`}
                              onChange={(e) => {
                                if (e.target.value === '') return;
                                const score = Math.max(0, Math.min(10, Number(e.target.value)));
                                void commands.setScore({ existingId: cell?.id, criterionId: c.id, projectId: project.id, score });
                              }}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <form className="px-addstep px-pj-dec-add" onSubmit={(e) => void addCriterion(e)}>
            <input
              placeholder="Add a criterion — Enter to save"
              aria-label="New criterion"
              value={label}
              data-testid="criterion-label"
              onChange={(e) => setLabel(e.target.value)}
            />
            <label className="px-pj-dec-weight" title="Weight: how much this criterion counts">
              ×
              <input
                aria-label="Weight of the new criterion"
                value={weight}
                data-testid="criterion-weight"
                onChange={(e) => setWeight(e.target.value.replace(/[^0-9.]/g, ''))}
              />
            </label>
            <button className="px-btn px-btn--sm" type="submit" data-testid="add-criterion">
              Add
            </button>
          </form>
        </div>

        <div className="px-pj-dec-rank">
          <div className="px-td-sec-h">
            <Ic name="order" />
            Ranking
          </div>
          {view.ranking.length === 0 ? (
            <p className="px-td-hint">{tr('Scores rank the projects here.')}</p>
          ) : null}
          <ol className="px-pj-rank" data-testid={`ranking-${view.board.id}`}>
            {view.ranking.map((r, i) => (
              <li key={r.project.id} data-testid={`rank-${r.project.id}`}>
                <span className="px-pj-rank-n">{i + 1}</span>
                <ProjectName id={r.project.id} title={r.project.title} tree={tree} onSelectProject={onSelectProject} />
                <span className="px-pj-rank-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, r.priority * 10))}%` }} />
                </span>
                <span className="px-pj-rank-score">{r.priority.toFixed(1)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

export function DecisionBoard({ ctx, onSelectProject }: { ctx: CommandContext; onSelectProject?: (id: string) => void }) {
  const boards = useDecisionBoards();
  const commands = useCommands(ctx);
  const hydrated = useDecisionsHydrated();
  const tree = useNodeTree();

  if (boards.length === 0) {
    if (!hydrated) return <Skeleton testId="decisions-skeleton" />;
    return (
      <div className="px-rm-empty px-pj-empty">
        <p>{tr('No boards yet. A board weighs your projects against what matters — impact, urgency, effort — and ranks them.')}</p>
        <button type="button" className="px-btn px-btn--primary" data-testid="new-board" onClick={() => void commands.createBoard('Priorities')}>
          <Ic name="plus" /> New board
        </button>
      </div>
    );
  }

  return (
    <section className="px-pj-dec">
      {boards.map((view) => (
        <BoardGrid key={view.board.id} view={view} ctx={ctx} tree={tree} onSelectProject={onSelectProject} />
      ))}
      <div className="px-td-adds">
        <button type="button" className="px-td-add" data-testid="new-board" onClick={() => void commands.createBoard('Priorities')}>
          <Ic name="plus" />
          New board
        </button>
      </div>
    </section>
  );
}
