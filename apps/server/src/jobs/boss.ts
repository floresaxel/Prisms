/**
 * pg-boss bootstrap (§11): a job queue living inside Postgres (no Redis). Owns
 * its own connection pool, registers the §11 workers, schedules the cron jobs,
 * and exposes `enqueueBackstop` for the dispatcher to fire automation.backstop
 * on completions/creations (§9.4).
 *
 * The job LOGIC lives in the sibling modules (testable with an injected clock
 * against Postgres); this file is just the plumbing.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { AUTO_CLOCK_OUT_HOURS } from '@prisms/core';
import { PgBoss, type Job } from 'pg-boss';

import { createPgClient } from '../pg-client';
import { errorSummary } from '../storable';

import { runAggregatesRecomputeAll } from './aggregates-recompute';
import { runAutomationBackstop, type BackstopJob } from './automation-backstop';
import { systemClock, type JobClock } from './clock';
import { runLayoutPrecompute, type LayoutJob } from './layout-precompute';
import { runLongSessionScanAll } from './long-session-scan';
import { runNotifyDispatch, type NotifyJob } from './notify-dispatch';
import { runPastdueScanAll } from './pastdue-scan';
import { createPushAdapters, type PushAdapters } from './push';
import { runRetentionPurge } from './retention-purge';
import { runReviewExpireResolved } from './review-expire';
import { runScheduleOptimizeAll } from './schedule-optimize';
import { runWeatherPoll, type ForecastFetcher } from './weather-poll';

export const QUEUES = {
  weatherPoll: 'weather.poll',
  aggregatesRecompute: 'aggregates.recompute',
  automationBackstop: 'automation.backstop',
  retentionPurge: 'retention.purge',
  reviewExpire: 'review.expire',
  scheduleOptimize: 'schedule.optimize',
  pastdueScan: 'pastdue.scan',
  layoutPrecompute: 'layout.precompute',
  notifyDispatch: 'notify.dispatch',
  longSessionScan: 'timer.long_session_scan',
} as const;

/**
 * §11 cron cadences (data-driven so they can be asserted without booting
 * pg-boss). layout.precompute + notify.dispatch are enqueued, not scheduled.
 * aggregates.recompute runs hourly and recomputes every user (per-user
 * day-reset gating is a deferred refinement; canonical values are idempotent,
 * so an extra recompute is harmless). review.expire runs weekly after
 * retention.purge (S5-F1).
 */
export const SCHEDULES: ReadonlyArray<{ queue: string; cron: string }> = [
  { queue: QUEUES.weatherPoll, cron: '*/30 * * * *' },
  { queue: QUEUES.aggregatesRecompute, cron: '0 * * * *' },
  { queue: QUEUES.retentionPurge, cron: '0 3 * * 0' },
  { queue: QUEUES.reviewExpire, cron: '0 4 * * 0' },
  { queue: QUEUES.scheduleOptimize, cron: '0 2 * * *' },
  { queue: QUEUES.pastdueScan, cron: '*/15 * * * *' },
  { queue: QUEUES.longSessionScan, cron: '*/15 * * * *' },
];

/**
 * How often each queue is looked at for work. The jobs that something waits for do
 * not wait for this: the one that sends them wakes their worker (`send` below).
 */
const POLL = { pollingIntervalSeconds: 10 };

/** Creations and check-offs come in bursts (an upload carries up to 100): the backstop takes many jobs at a time. */
const BACKSTOP_BATCH = 50;

/**
 * Do every job of a batch before letting one failure fail it: the queue then retries
 * the whole batch, which is harmless for jobs that find their work already done.
 */
export async function runEach<T>(jobs: readonly T[], run: (job: T) => Promise<unknown>): Promise<void> {
  let failed = false;
  let failure: unknown;
  for (const job of jobs) {
    try {
      await run(job);
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  if (failed) throw failure;
}

export interface JobsHandle {
  enqueueBackstop: (job: BackstopJob) => void;
  enqueueLayout: (job: LayoutJob) => void;
  stop: () => Promise<void>;
}

export interface StartJobsOptions {
  clock?: JobClock;
  fetchForecast?: ForecastFetcher;
  pushAdapters?: PushAdapters;
}

export async function startJobs(connectionString: string, options: StartJobsOptions = {}): Promise<JobsHandle> {
  const clock = options.clock ?? systemClock;
  const client = createPgClient(connectionString, { max: 4, onnotice: () => undefined });
  const db = drizzle(client);

  const pushAdapters = options.pushAdapters ?? createPushAdapters();
  // V-22: where the API is not the database's superuser, the queue's schema was made for it
  // (packages/db/src/roles.ts) and it may not make one: Postgres refuses even IF NOT EXISTS.
  const [queueSchema] = await client`SELECT to_regnamespace('pgboss') IS NOT NULL AS made`;
  const boss = new PgBoss({ connectionString, createSchema: queueSchema?.['made'] !== true });
  const logError = (error: unknown): void => console.error(JSON.stringify({ msg: 'pg-boss error', error: errorSummary(error) }));
  boss.on('error', logError);
  await boss.start();
  for (const queue of Object.values(QUEUES)) await boss.createQueue(queue);

  /**
   * Queue a job and wake its worker. A send that fails (the database restarting) is
   * logged and dropped: nobody awaits it, and an unhandled rejection would end the
   * whole API process.
   */
  const workers = new Map<string, string>();
  const send = (queue: string, job: object): void => {
    boss
      .send(queue, job)
      .then(() => {
        const worker = workers.get(queue);
        if (worker !== undefined) boss.notifyWorker(worker);
      })
      .catch(logError);
  };
  const enqueueNotify = (job: NotifyJob) => send(QUEUES.notifyDispatch, job);

  await boss.work(QUEUES.weatherPoll, POLL, async () => {
    await runWeatherPoll(db, clock, options.fetchForecast);
  });
  await boss.work(QUEUES.aggregatesRecompute, POLL, async () => {
    await runAggregatesRecomputeAll(db, clock);
  });
  workers.set(
    QUEUES.automationBackstop,
    await boss.work<BackstopJob>(QUEUES.automationBackstop, { ...POLL, batchSize: BACKSTOP_BATCH }, (jobs: Job<BackstopJob>[]) =>
      runEach(jobs, (job) => runAutomationBackstop(db, job.data)),
    ),
  );
  await boss.work(QUEUES.retentionPurge, POLL, async () => {
    await runRetentionPurge(db, clock);
  });
  await boss.work(QUEUES.reviewExpire, POLL, async () => {
    await runReviewExpireResolved(db, clock);
  });
  await boss.work(QUEUES.scheduleOptimize, POLL, async () => {
    await runScheduleOptimizeAll(db, clock);
  });
  await boss.work(QUEUES.pastdueScan, POLL, async () => {
    await runPastdueScanAll(db, clock, (n) =>
      enqueueNotify({ userId: n.userId, notification: { title: 'Task overdue', body: `"${n.title}" is past due — tap to reschedule`, data: { taskId: n.taskId } } }),
    );
  });
  await boss.work(QUEUES.longSessionScan, POLL, async () => {
    await runLongSessionScanAll(db, clock, (n) =>
      enqueueNotify({
        userId: n.userId,
        notification:
          n.kind === 'auto_clock_out'
            ? { title: 'Clocked out automatically', body: `"${n.title}" ran for ${AUTO_CLOCK_OUT_HOURS} hours — check the time in Review`, data: { taskId: n.taskId } }
            : { title: 'Still clocked in?', body: `"${n.title}" has been running for over 6 hours`, data: { taskId: n.taskId } },
      }),
    );
  });
  workers.set(
    QUEUES.layoutPrecompute,
    await boss.work<LayoutJob>(QUEUES.layoutPrecompute, POLL, async (jobs: Job<LayoutJob>[]) => {
      for (const job of jobs) await runLayoutPrecompute(db, job.data, clock);
    }),
  );
  workers.set(
    QUEUES.notifyDispatch,
    await boss.work<NotifyJob>(QUEUES.notifyDispatch, POLL, async (jobs: Job<NotifyJob>[]) => {
      for (const job of jobs) await runNotifyDispatch(db, job.data, pushAdapters);
    }),
  );

  // §11 cadences (see SCHEDULES).
  for (const s of SCHEDULES) await boss.schedule(s.queue, s.cron);

  return {
    enqueueBackstop: (job) => send(QUEUES.automationBackstop, job),
    enqueueLayout: (job) => send(QUEUES.layoutPrecompute, job),
    stop: async () => {
      await boss.stop({ graceful: false });
      await client.end();
    },
  };
}
