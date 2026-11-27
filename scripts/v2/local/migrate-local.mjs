#!/usr/bin/env node
// AWSops v2 — local mode: apply the immutable migrations to a local PostgreSQL 17.
//
// Uses the exact migrateDatabase() the Fargate migration task uses (scripts/v2/migrate.mjs);
// only the credential transport differs. Aurora-provided prerequisites are filled in here:
//   - the `rds_iam` role that the web/worker/steampipe_reader role migrations GRANT
//   - local passwords for those roles (on Aurora they authenticate with IAM tokens)
//
// Env (see ~/.config/awsops-v2/local.env, written by scripts/v2/local/setup.sh):
//   AWSOPS_LOCAL_DB_HOST / AWSOPS_LOCAL_DB_PORT
//   AWSOPS_LOCAL_DB_ADMIN_PASSWORD           — awsops_admin (container superuser, mirrors the Aurora master name)
//   AWSOPS_LOCAL_DB_WEB_PASSWORD             — awsops_web
//   AWSOPS_LOCAL_DB_WORKER_PASSWORD          — awsops_worker
//   AWSOPS_LOCAL_DB_STEAMPIPE_READER_PASSWORD — steampipe_reader
import pg from 'pg';
import { migrateDatabase } from '../migrate.mjs';

const env = process.env;
const host = env.AWSOPS_LOCAL_DB_HOST || '127.0.0.1';
const port = Number(env.AWSOPS_LOCAL_DB_PORT || 15432);
const adminPassword = env.AWSOPS_LOCAL_DB_ADMIN_PASSWORD;
if (!adminPassword) {
  console.error('migrate-local: AWSOPS_LOCAL_DB_ADMIN_PASSWORD is not set (source ~/.config/awsops-v2/local.env)');
  process.exit(1);
}
if (host !== '127.0.0.1' && host !== 'localhost') {
  console.error('migrate-local: refusing a non-loopback host — local mode only');
  process.exit(1);
}

const adminConfig = { host, port, user: 'awsops_admin', password: adminPassword, database: 'awsops' };

async function withAdmin(fn) {
  const client = new pg.Client(adminConfig);
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

async function main() {
  // 1) What Aurora would already have: the rds_iam role.
  const initialize = await withAdmin(async (db) => {
    await db.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN CREATE ROLE rds_iam NOLOGIN; END IF;
    END $$`);
    const { rows: [state] } = await db.query("SELECT to_regclass('public.schema_migrations') AS ledger");
    return !state.ledger;
  });

  // 2) The real migration runner (baseline schema.sql on first run, then pending ULID migrations).
  const runEnv = {
    APP_VERSION: env.APP_VERSION,
    DRY_RUN: env.DRY_RUN,
    SQL_READER_SYNC_MODE: 'disabled',
    ...(initialize ? { INITIALIZE_EMPTY_DB: '1' } : {}),
  };
  await migrateDatabase(new pg.Client({ ...adminConfig, statement_timeout: 300_000, lock_timeout: 30_000 }), {
    env: runEnv,
    readSecret: async () => { throw new Error('Secrets Manager is not used in local mode'); },
  });
  if (env.DRY_RUN === '1') return;

  // 3) Local passwords for the roles that authenticate with IAM tokens on Aurora.
  const roles = [
    ['awsops_web', env.AWSOPS_LOCAL_DB_WEB_PASSWORD],
    ['awsops_worker', env.AWSOPS_LOCAL_DB_WORKER_PASSWORD],
    ['steampipe_reader', env.AWSOPS_LOCAL_DB_STEAMPIPE_READER_PASSWORD],
  ];
  await withAdmin(async (db) => {
    for (const [role, password] of roles) {
      const { rows } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!rows.length) { console.log(`migrate-local: role ${role} not present — skipped`); continue; }
      if (!password) { console.log(`migrate-local: no password for ${role} — skipped`); continue; }
      // ALTER ROLE takes no bind parameters; escapeLiteral and never log the statement.
      await db.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD ${db.escapeLiteral(password)}`);
      console.log(`migrate-local: ${role} password set`);
    }
  });
}

main().catch((error) => {
  console.error(`migrate-local: ${error?.message || error}`);
  process.exitCode = 1;
});
