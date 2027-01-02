/**
 * Optimistic overlay effect builder for the full §8.1 command catalog (1.3
 * §7.2, §7.2a; M8). PURE — a deterministic function of `(name, payload, ctx)`,
 * unit-tested without a browser. The generalization of the M0 `buildRenameEffect`
 * slice to every verb.
 *
 * Each command maps to the minimal row effect(s) it makes locally, in the SAME
 * loose representation PowerSync stores the replica in, so the merged read
 * (`mergeTable(replica, overlay)`) feeds the row mappers (`rows.ts`) cleanly:
 *  - JSON columns (attributes, conditions, actions, scope, predicate,
 *    level_thresholds_hours, weather_location) are JSON **text**, not objects —
 *    the mappers `JSON.parse` them and would drop a raw object as the fallback;
 *  - booleans (enabled, planned, completed_session) are integer 0/1;
 *  - `insert` seeds a complete-enough row (id + user_id + timestamps + the named
 *    fields) so an overlay-only create renders; `update` is minimal-field (§2.8)
 *    — only the columns the command names — so it patches without clobber;
 *  - soft-deletes use op `delete` so the row disappears from the merged read
 *    immediately (it reappears tombstoned, then is filtered, once it syncs back).
 *
 * The optimistic effect predicts ONLY display state; the server re-applies every
 * command authoritatively (R17) and the identical canonical row reconciles the
 * overlay away (§7.2). Two verbs whose target row id is NOT in the payload
 * (`layout.set_position`/`layout.set_collapsed`, keyed by diagram+node) return no
 * effect here — the live writer (commands.ts) supplies the resolved row id.
 */
import { normalizeJournalTags, renormalizedOrders, type CommandName, type JsonObject, type JsonValue } from '@prisms/core';

/** Context the server would assign; the overlay may predict it for display (§7.8). */
export interface OptimisticEffectCtx {
  userId: string;
  deviceId: string;
  /** ISO timestamp stamped on optimistic create rows. */
  now: string;
}

/** A row effect without the command-stamped fields (`command_id`/`hlc`/`seq`). */
export interface EffectSpec {
  table: string;
  row_id: string;
  op: 'insert' | 'update' | 'delete';
  fields: JsonObject;
}

const j = (v: unknown): string => JSON.stringify(v ?? null);
const b = (v: unknown): number => (v ? 1 : 0);

/** Drop `undefined` (keep explicit `null`) so only named fields are written. */
function clean(fields: Record<string, unknown>): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) out[k] = v as JsonValue;
  return out;
}

/**
 * The optimistic effect(s) of one command. `payload` is the already-validated
 * command payload (the caller parses against COMMAND_SCHEMAS first).
 */
export function buildOptimisticEffects(name: CommandName, payload: unknown, ctx: OptimisticEffectCtx): EffectSpec[] {
  const p = (payload ?? {}) as Record<string, unknown>;
  const id = String(p['id'] ?? '');

  const ins = (table: string, rowId: unknown, fields: Record<string, unknown>): EffectSpec => ({
    table,
    row_id: String(rowId),
    op: 'insert',
    // §7.8: the optimistic client MAY predict source_kind='user' for overlay display
    // only (so a just-created row's "why?" reads "You created this", not "origin
    // unknown"). The server re-assigns provenance authoritatively (R17) and the
    // identical canonical row reconciles it away.
    fields: clean({ id: rowId, user_id: ctx.userId, source_kind: 'user', ...fields, created_at: ctx.now, updated_at: ctx.now }),
  });
  const upd = (table: string, rowId: unknown, fields: Record<string, unknown>): EffectSpec => ({
    table,
    row_id: String(rowId),
    op: 'update',
    fields: clean(fields),
  });
  const del = (table: string, rowId: unknown): EffectSpec => ({ table, row_id: String(rowId), op: 'delete', fields: {} });

  switch (name) {
    // --- nodes --------------------------------------------------------------
    case 'node.create':
      return [
        ins('nodes', p['id'], {
          parent_id: p['parent_id'] ?? null,
          node_type: p['node_type'],
          title: p['title'],
          description: p['description'] ?? '',
          sort_order: p['sort_order'],
          start_date: p['start_date'] ?? null,
          due_date: p['due_date'] ?? null,
          estimate_minutes: p['estimate_minutes'] ?? null,
          habit_id: p['habit_id'] ?? null,
          attributes: j(p['attributes'] ?? {}),
          // its number comes from the server; which template it is from is known now
          ...(p['template_id'] !== undefined ? { template_id: p['template_id'] } : {}),
        }),
      ];
    case 'node.rename':
      return [upd('nodes', id, { title: p['title'] })];
    case 'node.set_description':
      return [upd('nodes', id, { description: p['description'] })];
    case 'node.set_attributes':
      // whole-bag replace (the verb's contract), and JSON *text* like every other
      // JSON column here so the row mapper's parse sees what the replica stores.
      return [upd('nodes', id, { attributes: j(p['attributes'] ?? {}) })];
    case 'node.set_dates': {
      const f: Record<string, unknown> = {};
      if ('start_date' in p) f['start_date'] = p['start_date'] ?? null;
      if ('due_date' in p) f['due_date'] = p['due_date'] ?? null;
      return [upd('nodes', id, f)];
    }
    case 'node.set_estimate':
      return [upd('nodes', id, { estimate_minutes: p['estimate_minutes'] ?? null })];
    case 'node.reorder':
      return [upd('nodes', id, { sort_order: p['sort_order'] })];
    case 'node.move':
      return [upd('nodes', id, { parent_id: p['new_parent_id'] ?? null, sort_order: p['sort_order'] })];
    case 'node.retype':
      return [upd('nodes', id, { node_type: p['node_type'] })];
    case 'node.check_off': {
      const f: Record<string, unknown> = { completed_at: p['completed_at'], completion_disposition: p['disposition'] ?? 'completed' };
      if ('completed_in_block_id' in p) f['completed_in_block_id'] = p['completed_in_block_id'] ?? null;
      return [upd('nodes', id, f)];
    }
    case 'node.uncheck':
      return [upd('nodes', id, { completed_at: null, completion_disposition: null, completed_in_block_id: null })];
    case 'node.soft_delete':
      // primary effect only; execute() appends the §I10 descendant closure computed
      // over the merged tree (softDeleteEffects, S7-F7) so the whole subtree hides.
      return [del('nodes', id)];
    case 'node.restore':
      // patches the tombstone (present while Recently deleted holds the history
      // stream open); the cascade's descendants come back with the server's rows.
      return [upd('nodes', id, { deleted_at: null })];
    case 'activity.promote': {
      const f: Record<string, unknown> = { node_type: 'task' };
      if (p['habit_id'] != null) {
        f['habit_id'] = p['habit_id'];
        f['parent_id'] = null;
      } else {
        f['parent_id'] = p['parent_id'] ?? null;
        f['habit_id'] = null;
      }
      return [upd('nodes', id, f)];
    }

    // --- edges --------------------------------------------------------------
    case 'edge.create':
      return [
        ins('edges', p['id'], {
          predecessor_id: p['predecessor_id'],
          successor_id: p['successor_id'],
          edge_type: p['edge_type'] ?? 'FS',
          lag_minutes: p['lag_minutes'] ?? 0,
        }),
      ];
    case 'edge.delete':
      return [del('edges', id)];

    // --- schedule blocks ----------------------------------------------------
    case 'block.create': {
      const taskId = (p['task_id'] as string | null | undefined) ?? null;
      const kind = (p['block_kind'] as string | undefined) ?? (taskId ? 'task' : 'timeblock');
      return [
        ins('schedule_blocks', p['id'], {
          task_id: kind === 'task' ? taskId : null,
          starts_at: p['starts_at'],
          ends_at: p['ends_at'],
          anchor_type: p['anchor_type'] ?? 'none',
          block_kind: kind,
          title: kind === 'task' ? null : (p['title'] ?? (kind === 'break' ? 'Break' : null)),
          note: p['note'] ?? '',
          blocks_others: b(p['blocks_others'] ?? false),
          planned_minutes: p['planned_minutes'] ?? null,
          ...(p['all_day'] !== undefined ? { all_day: b(p['all_day']) } : {}),
          ...(p['color'] !== undefined ? { color: p['color'] } : {}),
          ...(p['focus_tasks'] != null ? { focus_tasks: j(p['focus_tasks']) } : {}),
          ...(p['place'] != null && kind !== 'task' ? { place: j(p['place']) } : {}),
          status: 'committed',
        }),
      ];
    }
    case 'block.move':
      return [
        upd('schedule_blocks', id, {
          starts_at: p['starts_at'],
          ends_at: p['ends_at'],
          ...(p['all_day'] !== undefined ? { all_day: b(p['all_day']) } : {}),
        }),
      ];
    case 'block.update': {
      const fields: Record<string, unknown> = {};
      if ('block_kind' in p) fields['block_kind'] = p['block_kind'];
      if ('task_id' in p) fields['task_id'] = p['task_id'];
      if (p['block_kind'] === 'task') {
        fields['title'] = null;
      } else {
        if (p['block_kind'] !== undefined && !('task_id' in p)) fields['task_id'] = null;
        if ('title' in p) fields['title'] = p['title'];
      }
      if ('note' in p) fields['note'] = p['note'];
      if ('blocks_others' in p) fields['blocks_others'] = b(p['blocks_others']);
      if ('starts_at' in p) fields['starts_at'] = p['starts_at'];
      if ('ends_at' in p) fields['ends_at'] = p['ends_at'];
      if ('anchor_type' in p) fields['anchor_type'] = p['anchor_type'];
      if ('color' in p) fields['color'] = p['color'];
      if ('focus_tasks' in p) fields['focus_tasks'] = p['focus_tasks'] == null ? null : j(p['focus_tasks']);
      // a task's own block (or a break) pools nothing
      else if (p['task_id'] != null || (p['block_kind'] !== undefined && p['block_kind'] !== 'timeblock')) fields['focus_tasks'] = null;
      // a task keeps its place itself
      if (p['task_id'] != null || p['block_kind'] === 'task') fields['place'] = null;
      else if ('place' in p) fields['place'] = p['place'] == null ? null : j(p['place']);
      return Object.keys(fields).length > 0 ? [upd('schedule_blocks', id, fields)] : [];
    }
    case 'block.set_anchor':
      return [upd('schedule_blocks', id, { anchor_type: p['anchor_type'] })];
    case 'block.delete':
      return [del('schedule_blocks', id)];
    case 'block.accept_suggestion':
      // promote, clearing the suggestion metadata exactly as the server §7.5 txn
      // does. The replaced-block soft-delete + sibling supersession also belong to
      // §7.5 but need live block state, so the live writer (commands.ts) supplies
      // the full set via `buildAcceptSuggestionEffects` — see that function.
      return [upd('schedule_blocks', id, { status: 'committed', suggestion_reason: null, suggestion_batch_id: null, replaces_block_id: null, superseded_at: null })];
    case 'block.reject_suggestion':
      return [del('schedule_blocks', id)];

    // --- time tracking ------------------------------------------------------
    case 'timer.clock_in':
      return [
        ins('time_entries', p['entry_id'], {
          task_id: p['task_id'],
          started_at: p['started_at'],
          planned: b(p['planned'] ?? true),
          edited: 0,
          device_id: ctx.deviceId,
        }),
      ];
    case 'timer.clock_out':
      return [upd('time_entries', p['entry_id'], { ended_at: p['ended_at'] })];
    case 'timer.adjust': {
      // `restore: true` needs the row's stored originals, supplied by commands.ts via extraEffects
      if (p['restore'] === true) return [];
      // only the instants it names: a start-only edit leaves the end alone
      const f: Record<string, unknown> = {};
      if (p['started_at'] !== undefined) f['started_at'] = p['started_at'];
      if (p['ended_at'] !== undefined) f['ended_at'] = p['ended_at'];
      return Object.keys(f).length > 0 ? [upd('time_entries', p['entry_id'], f)] : [];
    }
    case 'timer.delete':
      return [del('time_entries', p['entry_id'])];
    case 'break.log': {
      const startIso = String(p['started_at']);
      const endIso = String(p['ended_at']);
      const startMs = Date.parse(startIso);
      const endMs = Date.parse(endIso);
      const endsAt =
        Number.isFinite(startMs) && Number.isFinite(endMs) && endMs === startMs
          ? new Date(startMs + 1000).toISOString()
          : endIso;
      return [
        ins('schedule_blocks', p['id'], {
          task_id: null,
          starts_at: startIso,
          ends_at: endsAt,
          anchor_type: 'none',
          block_kind: 'break',
          title: 'Break',
          note: '',
          blocks_others: 0,
          planned_minutes: p['planned_minutes'],
          status: 'committed',
        }),
      ];
    }
    case 'timezone.change':
      // the record of the change, and the account's zone itself (settings row id = user id)
      return [
        ins('timezone_changes', p['id'], { changed_at: p['changed_at'], from_timezone: p['from_timezone'], to_timezone: p['to_timezone'], cause: p['cause'] }),
        upd('user_settings', ctx.userId, { timezone: p['to_timezone'] }),
      ];
    case 'timer.review':
      // the time-entry facts; a completing review also sets node.completed_at, but
      // that needs the entry's task_id (not in the payload) so the live writer adds it.
      return [upd('time_entries', p['entry_id'], { focus_factor: p['focus_factor'], completed_session: b(p['completed_session']) })];

    // --- habits -------------------------------------------------------------
    case 'habit.create':
      return [
        ins('habits', p['id'], {
          vision_id: p['vision_id'],
          title: p['title'],
          rrule: p['rrule'],
          streak_mode: p['streak_mode'],
          daily_target_minutes: p['daily_target_minutes'] ?? null,
          mastery_target_hours: p['mastery_target_hours'] ?? null,
          level_thresholds_hours: j(p['level_thresholds_hours'] ?? []),
          quota_node_id: p['quota_node_id'] ?? null,
          quota_minutes: p['quota_minutes'] ?? null,
          starts_on: p['starts_on'] ?? null,
        }),
      ];
    case 'habit.update': {
      const f: Record<string, unknown> = {};
      if ('title' in p) f['title'] = p['title'];
      if ('rrule' in p) f['rrule'] = p['rrule'];
      if ('streak_mode' in p) f['streak_mode'] = p['streak_mode'];
      if ('daily_target_minutes' in p) f['daily_target_minutes'] = p['daily_target_minutes'] ?? null;
      if ('mastery_target_hours' in p) f['mastery_target_hours'] = p['mastery_target_hours'] ?? null;
      if ('level_thresholds_hours' in p) f['level_thresholds_hours'] = j(p['level_thresholds_hours']);
      if ('quota_node_id' in p) f['quota_node_id'] = p['quota_node_id'] ?? null;
      if ('quota_minutes' in p) f['quota_minutes'] = p['quota_minutes'] ?? null;
      if ('starts_on' in p) f['starts_on'] = p['starts_on'] ?? null;
      return [upd('habits', id, f)];
    }
    case 'habit.delete':
      return [del('habits', id)];
    case 'habit.check_off':
      return [ins('habit_completions', p['id'], { habit_id: p['habit_id'], occurrence_date: p['occurrence_date'], completed_at: p['completed_at'] })];
    case 'habit.uncheck':
      return [del('habit_completions', id)];

    // --- sprints ------------------------------------------------------------
    case 'sprint.create':
      return [ins('sprints', p['id'], { title: p['title'], starts_on: p['starts_on'], ends_on: p['ends_on'] })];
    case 'sprint.add_node':
      return [ins('sprint_memberships', p['id'], { sprint_id: p['sprint_id'], node_id: p['node_id'] })];
    case 'sprint.remove_node':
      return [del('sprint_memberships', id)];
    case 'sprint.delete':
      return [del('sprints', id)];

    // --- decision board -----------------------------------------------------
    case 'board.create':
      return [ins('decision_boards', p['id'], { title: p['title'] })];
    case 'board.update':
      return [upd('decision_boards', id, { ...('title' in p ? { title: p['title'] } : {}), ...('plan' in p ? { plan: j(p['plan']) } : {}) })];
    case 'criterion.create':
      return [ins('decision_criteria', p['id'], { board_id: p['board_id'], label: p['label'], weight: p['weight'], source: p['source'] ?? null })];
    case 'criterion.rename':
      return [upd('decision_criteria', id, { label: p['label'] })];
    case 'criterion.delete':
      // its scores go with it on the server; here they are only ever read through a live criterion
      return [del('decision_criteria', id)];
    case 'criterion.set_weight':
      return [upd('decision_criteria', id, { weight: p['weight'] })];
    case 'score.set':
      // upsert keyed by (criterion, project); the command carries the row id, so a
      // create-or-patch `insert` (mergeRow seeds an overlay-only row, or patches the
      // replica one) is correct either way.
      return [ins('decision_scores', p['id'], { criterion_id: p['criterion_id'], project_id: p['project_id'], score: p['score'] })];

    // --- tags ---------------------------------------------------------------
    case 'tag.create':
      return [ins('tags', p['id'], { label: p['label'], habit_id: p['habit_id'] ?? null })];
    case 'tag.rename':
      return [upd('tags', id, { label: p['label'] })];
    case 'tag.delete':
      return [del('tags', id)];
    case 'tag.place':
      return [ins('tag_placements', p['id'], { block_id: p['block_id'], tag_id: p['tag_id'] })];
    case 'tag.unplace':
      return [del('tag_placements', id)];
    case 'tag.answer':
      return [ins('tag_answers', p['id'], { placement_id: p['placement_id'], value: p['value'], answered_at: p['answered_at'] })];
    case 'tag.clear_answer':
      return [del('tag_answers', id)];

    // --- journal (a note on any calendar day) ------------------------------
    case 'journal.write': {
      // Upsert keyed by entry_date; edits pass the existing row id so `ins` only
      // creates when the day is genuinely new (the tag.answer precedent). month_key
      // is derived here exactly as the server derives it (entry_date.slice(0,7)).
      const entryDate = String(p['entry_date'] ?? '');
      return [ins('journal_entries', p['id'], { entry_date: entryDate, month_key: entryDate.slice(0, 7), content: p['content'] ?? '' })];
    }
    case 'journal.append':
      // The appended content depends on the note as this device holds it, which is
      // not in the payload. No client sends it any more (breaks are logged with
      // `break.log` and shown in the day log); kept so an already-queued one lands.
      return [];
    case 'journal.set_locked':
      // patches an existing row (a lock never mints one — see the payload doc).
      return [upd('journal_entries', id, { locked: b(p['locked']) })];
    case 'journal.set_title':
      // patches an existing row (a title never mints one — see the payload doc).
      return [upd('journal_entries', id, { title: p['title'] })];
    case 'journal.set_tags':
      // patches an existing row; stored as JSON text like every other JSON column,
      // in the same canonical form the server will re-derive.
      return [upd('journal_entries', id, { tags: j(normalizeJournalTags(p['tags'])) })];
    case 'journal.delete':
      return [del('journal_entries', id)];

    // --- period notes (0043): like a day's note, keyed by the period ---------
    case 'period_note.write':
      return [ins('period_notes', p['id'], { period: p['period'], starts_on: p['starts_on'], content: p['content'] ?? '' })];
    case 'period_note.update': {
      const f: Record<string, unknown> = {};
      if ('title' in p) f['title'] = p['title'];
      if ('locked' in p) f['locked'] = b(p['locked']);
      if ('tags' in p) f['tags'] = j(normalizeJournalTags(p['tags']));
      return Object.keys(f).length > 0 ? [upd('period_notes', id, f)] : [];
    }
    case 'period_note.delete':
      return [del('period_notes', id)];

    // --- task steps (checklist on a task, W3/D4) ---------------------------
    case 'step.add':
      return [ins('task_steps', p['id'], { task_id: p['task_id'], title: p['title'], done: 0, sort_order: p['sort_order'] })];
    case 'step.rename':
      return [upd('task_steps', id, { title: p['title'] })];
    case 'step.toggle':
      return [upd('task_steps', id, { done: b(p['done']) })];
    case 'step.reorder':
      return [upd('task_steps', id, { sort_order: p['sort_order'] })];
    case 'step.remove':
      return [del('task_steps', id)];

    // --- agenda plans (0033): the lists are JSON text on the device -----------
    case 'plan.create':
      return [
        ins('agenda_plans', p['id'], {
          letter: p['letter'],
          name: p['name'],
          dates: j(p['dates']),
          active_on: j(p['active_on'] ?? []),
          slots: j(p['slots']),
          sort_order: p['sort_order'],
        }),
      ];
    case 'plan.update': {
      const f: Record<string, unknown> = {};
      for (const k of ['name', 'sort_order']) if (k in p) f[k] = p[k];
      for (const k of ['dates', 'active_on', 'slots']) if (k in p) f[k] = j(p[k]);
      return Object.keys(f).length > 0 ? [upd('agenda_plans', id, f)] : [];
    }
    case 'plan.delete':
      return [del('agenda_plans', id)];

    // --- automation & blocker rules ----------------------------------------
    case 'rule.create':
      return [
        ins('automation_rules', p['id'], {
          trigger: p['trigger'],
          conditions: j(p['conditions'] ?? {}),
          actions: j(p['actions'] ?? []),
          enabled: b(p['enabled'] ?? true),
        }),
      ];
    case 'rule.update': {
      const f: Record<string, unknown> = {};
      if ('trigger' in p) f['trigger'] = p['trigger'];
      if ('conditions' in p) f['conditions'] = j(p['conditions']);
      if ('actions' in p) f['actions'] = j(p['actions']);
      return [upd('automation_rules', id, f)];
    }
    case 'rule.toggle':
      return [upd('automation_rules', id, { enabled: b(p['enabled']) })];
    case 'rule.delete':
      return [del('automation_rules', id)];
    case 'blocker.create':
      return [
        ins('blocker_rules', p['id'], {
          scope: j(p['scope'] ?? {}),
          predicate: j(p['predicate'] ?? {}),
          label: p['label'],
          enabled: b(p['enabled'] ?? true),
        }),
      ];
    case 'blocker.update': {
      const f: Record<string, unknown> = {};
      if ('scope' in p) f['scope'] = j(p['scope']);
      if ('predicate' in p) f['predicate'] = j(p['predicate']);
      if ('label' in p) f['label'] = p['label'];
      return [upd('blocker_rules', id, f)];
    }
    case 'blocker.toggle':
      return [upd('blocker_rules', id, { enabled: b(p['enabled']) })];
    case 'blocker.delete':
      return [del('blocker_rules', id)];

    // --- diagram layout & groups -------------------------------------------
    case 'layout.set_position':
    case 'layout.set_collapsed':
      // keyed by (diagram_id, node_id); the row id is not in the payload, so the
      // live writer (commands.ts, which knows the existing layout id) supplies it.
      return [];
    case 'layout.renormalize_order': {
      const nodeIds = Array.isArray(p['node_ids']) ? (p['node_ids'] as string[]) : [];
      const orders = renormalizedOrders(nodeIds.length);
      return nodeIds.map((nodeId, i) => upd('nodes', nodeId, { sort_order: orders[i] }));
    }
    case 'group.create':
      return [ins('diagram_groups', p['id'], { diagram_id: p['diagram_id'], label: p['label'], color: p['color'] ?? null })];
    case 'group.update': {
      const f: Record<string, unknown> = {};
      if ('label' in p) f['label'] = p['label'];
      if ('color' in p) f['color'] = p['color'] ?? null;
      return [upd('diagram_groups', id, f)];
    }
    case 'group.delete':
      return [del('diagram_groups', id)];

    // --- review inbox (§7.13) ----------------------------------------------
    // Optimistically flip the item's status so it drops out of the open inbox
    // instantly; the server sets resolved_at + re-applies authoritatively (R17)
    // and the canonical row reconciles this away. (useReviewInbox re-applies the
    // status='open' predicate on the MERGED row, so the closed item vanishes.)
    case 'review.resolve':
      return [upd('sync_review_items', id, { status: 'resolved' })];
    case 'review.dismiss':
      return [upd('sync_review_items', id, { status: 'dismissed' })];

    // --- settings -----------------------------------------------------------
    case 'settings.update': {
      const f: Record<string, unknown> = {};
      if ('day_reset_hour' in p) f['day_reset_hour'] = p['day_reset_hour'];
      if ('timezone' in p) f['timezone'] = p['timezone'];
      if ('weather_location' in p) f['weather_location'] = j(p['weather_location'] ?? null);
      // EXPLICIT field list: a field missing here still reaches the server, but the
      // toggle only bites after the round-trip — offline it would look dead.
      if ('journal_day_log' in p) f['journal_day_log'] = p['journal_day_log'] ? 1 : 0;
      if ('timezone_follow_device' in p) f['timezone_follow_device'] = p['timezone_follow_device'] ? 1 : 0;
      if ('reserved_hours' in p) f['reserved_hours'] = j(p['reserved_hours'] ?? null);
      if ('focus_factor_enabled' in p) f['focus_factor_enabled'] = p['focus_factor_enabled'] ? 1 : 0;
      // the settings row id is the user id (server PK), so the merged read patches it.
      return [upd('user_settings', ctx.userId, f)];
    }

    default: {
      // compile-time exhaustiveness: a new CommandName without an effect here fails the build.
      const _exhaustive: never = name;
      void _exhaustive;
      return [];
    }
  }
}

/** The block fields the §7.5 accept mirror reads (the merged-read row subset). */
export interface AcceptSuggestionBlock {
  id: string;
  task_id: string | null;
  status: string;
  starts_at: string;
  ends_at: string;
  replaces_block_id: string | null;
  superseded_at: string | null;
  deleted_at: string | null;
}

/**
 * The FULL optimistic effect set of `block.accept_suggestion` (§7.5), mirroring
 * the server transaction (dispatcher.ts) so the agenda reflects the whole
 * outcome instantly — not just the promotion:
 *   1. promote the suggestion to `committed`, clearing its suggestion metadata,
 *   2. soft-delete the flexible block it replaces (`replaces_block_id`), if any,
 *   3. supersede other live suggestions for the same task that overlap it.
 * The server re-applies authoritatively (R17); these identical effects reconcile
 * away on sync. PURE — a function of the merged block set + the accepted id.
 * (Anchored-overlap rejection (I9) and the task-done check (I8) are server-only
 * gates; the optimistic path shows the promote and rolls back if rejected.)
 */
export function buildAcceptSuggestionEffects(
  blocks: readonly AcceptSuggestionBlock[],
  id: string,
  now: string,
): EffectSpec[] {
  const effects: EffectSpec[] = [
    {
      table: 'schedule_blocks',
      row_id: id,
      op: 'update',
      fields: { status: 'committed', suggestion_reason: null, suggestion_batch_id: null, replaces_block_id: null, superseded_at: null },
    },
  ];
  const block = blocks.find((b) => b.id === id);
  if (!block) return effects;

  if (block.replaces_block_id) {
    effects.push({ table: 'schedule_blocks', row_id: block.replaces_block_id, op: 'delete', fields: {} });
  }

  const startMs = Date.parse(block.starts_at);
  const endMs = Date.parse(block.ends_at);
  for (const o of blocks) {
    if (o.id === id || !block.task_id || o.task_id !== block.task_id) continue;
    if (o.status !== 'suggested' || o.deleted_at !== null || o.superseded_at !== null) continue;
    if (Date.parse(o.starts_at) < endMs && startMs < Date.parse(o.ends_at)) {
      effects.push({ table: 'schedule_blocks', row_id: o.id, op: 'update', fields: { superseded_at: now } });
    }
  }
  return effects;
}
