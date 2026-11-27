// Inventory XLSX export (carried over from the v1 line): a Summary sheet plus one sheet per
// resource type, for the caller's current account/region scope. Reads the synced inventory
// (readResources — same redaction and the same admin-only type gate as the inventory pages);
// no AWS calls. Empty types are listed in Summary only. Rows per sheet are capped.
import ExcelJS from 'exceljs';
import { verifyUser } from '@/lib/auth';
import { readResources, assertInventoryTypeAllowed } from '@/lib/inventory';
import { INVENTORY_TYPES } from '@/lib/inventory-types';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const ROW_CAP = 5000;
const CELL_MAX = 32000; // Excel's per-cell limit is 32,767 characters
const BASE_COLUMNS = [
  { key: 'account_id', label: 'Account' },
  { key: 'region', label: 'Region' },
  { key: 'resource_id', label: 'Resource ID' },
];

function cellValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > CELL_MAX ? `${s.slice(0, CELL_MAX)}…` : s;
}

function sheetName(label: string, used: Set<string>): string {
  const base = label.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${base.slice(0, 27)} (${i})`;
  used.add(name.toLowerCase());
  return name;
}

export async function GET(request: Request) {
  const user = await verifyUser(request.headers.get('cookie'));
  if (!user) return Response.json({ status: 'error', message: 'unauthenticated' }, { status: 401 });

  // Same scope parameters as /api/inventory/[type]
  const url = new URL(request.url);
  const regionsParam = url.searchParams.get('regions');
  const regions = regionsParam === null || regionsParam === '__all__' ? '__all__' : regionsParam.split(',').filter(Boolean);
  const includeGlobal = url.searchParams.get('includeGlobal') !== '0';
  const accountsParam = url.searchParams.get('accounts');
  const accounts = accountsParam === null ? ['self'] : accountsParam === '__all__' ? ('__all__' as const) : accountsParam.split(',').filter(Boolean);

  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const summary = wb.addWorksheet('Summary');
  summary.columns = [
    { header: 'Group', key: 'group', width: 16 },
    { header: 'Resource', key: 'label', width: 30 },
    { header: 'Type', key: 'type', width: 26 },
    { header: 'Count', key: 'count', width: 10 },
    { header: 'Note', key: 'note', width: 44 },
  ];
  summary.getRow(1).font = { bold: true };
  summary.views = [{ state: 'frozen', ySplit: 1 }];
  const used = new Set(['summary']);

  for (const [type, spec] of Object.entries(INVENTORY_TYPES)) {
    const gate = await assertInventoryTypeAllowed(type, user);
    if (gate) {
      summary.addRow({ group: spec.group, label: spec.label, type, count: '', note: 'skipped (admin only)' });
      continue;
    }
    try {
      const page = await readResources(type, { limit: ROW_CAP + 1, offset: 0, regions, includeGlobal, accounts });
      const rows = page.rows;
      const capped = rows.length > ROW_CAP;
      summary.addRow({
        group: spec.group, label: spec.label, type, count: capped ? `${ROW_CAP}+` : rows.length,
        note: capped ? `capped at ${ROW_CAP} rows` : '',
      });
      if (rows.length === 0) continue;
      const datas = rows.map((r) => (r.data && typeof r.data === 'object' ? (r.data as Record<string, unknown>) : {}));
      // Only the page's own column keys that actually occur in the synced data (some are derived client-side).
      const columns = [
        ...BASE_COLUMNS,
        ...spec.columns.filter((c) => !BASE_COLUMNS.some((b) => b.key === c.key) && datas.some((d) => d[c.key] !== undefined)),
      ];
      const ws = wb.addWorksheet(sheetName(spec.label, used));
      ws.columns = columns.map((c) => ({ header: c.label, key: c.key, width: Math.min(Math.max(c.label.length + 4, 14), 44) }));
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      rows.slice(0, ROW_CAP).forEach((r, i) => {
        ws.addRow(Object.fromEntries(columns.map((c) => [
          c.key,
          cellValue(BASE_COLUMNS.some((b) => b.key === c.key) ? r[c.key] : datas[i][c.key]),
        ])));
      });
    } catch {
      // non-disclosing, same contract as the inventory routes
      summary.addRow({ group: spec.group, label: spec.label, type, count: 'ERROR', note: 'read failed' });
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  const date = new Date().toISOString().slice(0, 10);
  const scope = accounts === '__all__' ? 'all-accounts' : accounts.join('-').replace(/[^\w-]/g, '').slice(0, 60) || 'self';
  return new Response(new Uint8Array(buf as ArrayBuffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="awsops-inventory-${scope}-${date}.xlsx"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
