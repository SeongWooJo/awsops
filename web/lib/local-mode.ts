// web/lib/local-mode.ts
// Local mode — run the v2 web on a single operator's Mac (127.0.0.1) without the AWS-hosted
// pieces it normally sits behind. Every switch is env-gated and OFF by default, so a normal
// ECS deployment behaves exactly as upstream. See docs/local-mode.md.
//
//   AWSOPS_LOCAL_MODE=1         — enable local mode
//   AWSOPS_LOCAL_USER           — display/owner identity for the single local operator
//                                  (default "local-admin"); granted the admin group
//   AWSOPS_LOCAL_DB_HOST/PORT   — local PostgreSQL (loopback only)
//   AWSOPS_LOCAL_DB_WEB_PASSWORD — password for the awsops_web role (IAM tokens on Aurora)
import type { User } from './auth';

export function isLocalMode(): boolean {
  return process.env.AWSOPS_LOCAL_MODE === '1';
}

/** The single local operator. Only returned in local mode; null otherwise. */
export function localUser(): User | null {
  if (!isLocalMode()) return null;
  const name = (process.env.AWSOPS_LOCAL_USER || 'local-admin').trim() || 'local-admin';
  return {
    sub: `local:${name}`,
    email: name.includes('@') ? name : undefined,
    groups: [process.env.ADMIN_GROUP || 'admins'],
    iat: Math.floor(Date.now() / 1000),
  };
}

/** Loopback ports of the operator's SSM datasource tunnels (scripts/v2/local/tunnel.sh). */
function localDatasourcePorts(): Set<string> {
  return new Set((process.env.AWSOPS_LOCAL_DATASOURCE_PORTS || '').split(',').map((p) => p.trim()).filter((p) => /^\d{1,5}$/.test(p)));
}

/** Local mode only: true for exactly http://127.0.0.1:<allow-listed tunnel port>. The SSRF guards
 *  otherwise always block loopback; this narrow exception is what lets a tunnelled datasource work. */
export function isLocalTunnelEndpoint(url: URL): boolean {
  if (!isLocalMode()) return false;
  return url.protocol === 'http:' && url.hostname === '127.0.0.1' && localDatasourcePorts().has(url.port);
}

/** Local mode only: file that replaces the integrations-credentials Secrets Manager secret. */
export function localCredentialsFile(): string {
  return process.env.AWSOPS_LOCAL_CREDENTIALS_FILE
    || `${process.env.HOME || ''}/.config/awsops-v2/integrations-credentials.json`;
}

// Roles that authenticate with IAM tokens on Aurora get a local password each (set by
// scripts/v2/local/migrate-local.mjs). Keyed by role so the web (awsops_web) and the
// CLI publishers that require awsops_worker each connect as their own least-privilege role.
const LOCAL_ROLE_PASSWORD_ENV: Record<string, string> = {
  awsops_web: 'AWSOPS_LOCAL_DB_WEB_PASSWORD',
  awsops_worker: 'AWSOPS_LOCAL_DB_WORKER_PASSWORD',
};

/** pg connection settings for the local database (password auth, loopback, no TLS). */
export function localDbConfig(user: string): { host: string; port: number; password: string } {
  const host = process.env.AWSOPS_LOCAL_DB_HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('local mode: AWSOPS_LOCAL_DB_HOST must be a loopback address');
  }
  const envName = LOCAL_ROLE_PASSWORD_ENV[user];
  if (!envName) throw new Error(`local mode: no local password mapping for role ${user}`);
  const password = process.env[envName];
  if (!password) throw new Error(`local mode: ${envName} is not set`);
  return { host, port: Number(process.env.AWSOPS_LOCAL_DB_PORT || 15432), password };
}
