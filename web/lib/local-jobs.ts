// web/lib/local-jobs.ts
// Local mode only (docs/local-mode.md): enqueueJob() writes the worker_jobs ledger as usual, then —
// instead of SQS → Step Functions → Lambda/Fargate — wakes scripts/v2/local/run-jobs.sh, which runs
// the unmodified worker handlers on this Mac. One runner at a time; a wake-up that arrives while it
// runs triggers one more drain afterwards so no queued job is missed.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

let running = false;
let again = false;

function drainOnce(): Promise<void> {
  return new Promise((resolve) => {
    const repo = process.env.AWSOPS_LOCAL_REPO_DIR;
    if (!repo) { resolve(); return; }
    const dir = process.env.AWSOPS_LOG_DIR || join(homedir(), 'Library', 'Logs', 'awsops');
    mkdirSync(dir, { recursive: true });
    const log = createWriteStream(join(dir, 'v2-jobs.log'), { flags: 'a' });
    const child = spawn('bash', [join(repo, 'scripts', 'v2', 'local', 'run-jobs.sh')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const done = () => { log.end(); resolve(); };
    child.on('error', done);
    child.on('close', done);
  });
}

/** Wake the local job runner. Returns immediately. */
export function wakeLocalJobRunner(): void {
  if (running) { again = true; return; }
  running = true;
  void (async () => {
    do {
      again = false;
      await drainOnce();
    } while (again);
    running = false;
  })();
}
