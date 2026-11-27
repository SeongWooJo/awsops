// web/lib/local-refresh.ts
// Local mode only (docs/local-mode.md): the inventory "refresh" buttons normally invoke the sync
// Lambda. Here they run the same sync on this Mac (scripts/v2/local/sync.sh, which imports the
// unmodified sync Lambda), then rebuild the flow/infra/trace graphs in-process (same builders as
// instrumentation.ts / scripts/v2/graph-rebuild.mjs) and republish the service topology.
// One refresh at a time; types requested while one runs are merged into a single follow-up run.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const TYPE_RE = /^[a-z0-9_]{1,64}$/;
let running = false;
let pending: Set<string> | null = null; // 'all' wins over individual types

function repoDir(): string {
  const dir = process.env.AWSOPS_LOCAL_REPO_DIR;
  if (!dir) throw new Error('local mode: AWSOPS_LOCAL_REPO_DIR is not set');
  return dir;
}

function logStream() {
  const dir = process.env.AWSOPS_LOG_DIR || join(homedir(), 'Library', 'Logs', 'awsops');
  mkdirSync(dir, { recursive: true });
  return createWriteStream(join(dir, 'v2-refresh.log'), { flags: 'a' });
}

function runScript(script: string, args: string[], log: ReturnType<typeof logStream>): Promise<number> {
  return new Promise((resolve) => {
    // argv array, no shell: args are validated type names only
    const child = spawn('bash', [join(repoDir(), 'scripts', 'v2', 'local', script), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('error', () => resolve(-1));
    child.on('close', (code) => resolve(code ?? -1));
  });
}

async function rebuildGraphs(log: ReturnType<typeof logStream>): Promise<void> {
  const { getPool } = await import('./db');
  const { rebuildGraph, rebuildInfraGraph, rebuildTraceGraph, recordTraceSourceFailure, recordTraceDependencySkip } = await import('./graph-store');
  const { loadGraphSources } = await import('./graph-sources');
  const { executeGraphLayer } = await import('./graph-execution');
  const pool = getPool();
  const execute = (stage: string, action: () => ReturnType<typeof rebuildGraph>) =>
    executeGraphLayer(stage, action, (line) => log.write(`${line}\n`));
  await execute('flow', () => rebuildGraph(pool));
  const infra = await execute('infra', () => rebuildInfraGraph(pool));
  const qualification = infra.selfInfraStatus === 'degraded' || infra.selfInfraStatus === 'stale' ? infra.selfInfraStatus : undefined;
  if (!infra.selfInfraComplete && !qualification) {
    await execute('trace', () => recordTraceDependencySkip(pool));
    return;
  }
  try {
    const { sources, metricsSources, registryFailed } = await loadGraphSources(pool);
    if (registryFailed) await execute('trace', () => recordTraceSourceFailure(pool));
    else await execute('trace', () => rebuildTraceGraph(pool, sources, undefined, metricsSources, qualification));
  } catch {
    await execute('trace', () => recordTraceSourceFailure(pool));
  }
}

async function runOnce(types: Set<string>): Promise<void> {
  const log = logStream();
  const args = types.has('all') ? [] : [...types];
  log.write(`[local-refresh] ${new Date().toISOString()} sync ${args.length ? args.join(',') : 'all'}\n`);
  try {
    const code = await runScript('sync.sh', args, log);
    log.write(`[local-refresh] sync exit ${code}\n`);
    await rebuildGraphs(log);
    const pub = await runScript('publish-topology.sh', [], log);
    log.write(`[local-refresh] service topology exit ${pub}\n`);
  } catch (error) {
    log.write(`[local-refresh] failed: ${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    log.end();
  }
}

/** Queue a local refresh for one inventory type or 'all'. Returns immediately. */
export function requestLocalRefresh(type: string): { status: 'queued' } {
  if (type !== 'all' && !TYPE_RE.test(type)) throw new Error('invalid inventory type');
  if (running) {
    pending = pending ?? new Set();
    pending.add(type);
    return { status: 'queued' };
  }
  running = true;
  void (async () => {
    let next: Set<string> | null = new Set([type]);
    while (next) {
      await runOnce(next);
      next = pending;
      pending = null;
    }
    running = false;
  })();
  return { status: 'queued' };
}
