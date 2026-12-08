/**
 * Projects hub (web redesign W1/W5) — one screen hosting Web / Board /
 * Timeline / Graph / Decisions under hash tabs (`#web|#board|#timeline|#graph|#decisions`).
 * W5 adds a SHARED scope picker (a project, or "All projects"): it focuses Web,
 * filters Board (Kanban), and scopes Timeline (Gantt) + Graph (Flowchart) to that
 * project; Decisions is scope-independent, so the picker hides there. Old flat
 * routes redirect into these hashes on boot (App.tsx).
 *
 * The Roadmap tab left for its own Plan route (Plan › Roadmap), where a roadmap
 * is managed rather than just drawn; `/projects#roadmap` redirects there.
 */
import { useMemo, useState } from 'react';

import { Ic, useNodeTree, type CommandContext } from '@prisms/ui';
import { PageHead } from '../components/PageHead';

import { TabBar, useHashTab, type TabSpec } from '../components/HashTabs';
import { DecisionBoard } from './DecisionBoard';
import { Flowchart } from './Flowchart';
import { Gantt } from './Gantt';
import { Kanban } from './Kanban';
import { ProjectWeb } from './ProjectWeb';

const TABS: readonly TabSpec[] = [
  { key: 'web', label: 'Web', icon: 'web' },
  { key: 'board', label: 'Board', icon: 'cols' },
  { key: 'timeline', label: 'Timeline', icon: 'gantt' },
  { key: 'graph', label: 'Graph', icon: 'net' },
  { key: 'decisions', label: 'Decisions', icon: 'scale' },
];

/** Tabs that bring their own scoping and so hide the shared project picker. */
const UNSCOPED = new Set(['decisions']);

export function Projects({ ctx }: { ctx: CommandContext }) {
  const [tab, select, panelRef] = useHashTab(TABS, 'web');
  const tree = useNodeTree();
  const projects = useMemo(
    () => [...tree.byId.values()].filter((n) => n.node_type === 'project').sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0)),
    [tree],
  );
  const [scope, setScope] = useState<string>(''); // '' = All projects (persists across tabs)

  return (
    <section>
      <PageHead>
        <h1>Projects</h1>
        {!UNSCOPED.has(tab) && (
          <label className="px-scope">
            <Ic name="layers" />
            <select data-testid="projects-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.title}</option>
              ))}
            </select>
          </label>
        )}
      </PageHead>

      <TabBar tabs={TABS} active={tab} onSelect={select} />

      <div ref={panelRef} role="tabpanel">
        {tab === 'web' && <ProjectWeb ctx={ctx} projectId={scope || null} onSelectProject={setScope} />}
        {tab === 'board' && <Kanban ctx={ctx} projectId={scope || null} />}
        {tab === 'timeline' && <Gantt projectId={scope || null} />}
        {tab === 'graph' && <Flowchart ctx={ctx} rootId={scope || null} />}
        {tab === 'decisions' && <DecisionBoard ctx={ctx} />}
      </div>
    </section>
  );
}
