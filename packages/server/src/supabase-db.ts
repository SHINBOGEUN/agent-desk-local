// Applying a project's Supabase migrations from the harness (never from an agent): through the Supabase Management
// API with the user's access token, which stays in machine.json. Each apply is one transaction that also runs the
// migration's own check, so a failed statement or a failed check leaves the database as it was. Before applying,
// what the migration touches is saved to a backup file; afterwards the migration's rollback SQL can undo it.
//
// Files the project keeps next to supabase/migrations/<version>_<name>.sql:
//   supabase/checks/<version>.sql    a read-only SELECT with one boolean column "applied"
//   supabase/rollback/<version>.sql  SQL that undoes the migration

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface MigrationFile { version: string; name: string; file: string; sql: string; checksum: string; check: string | null; rollback: string | null }
export type MigrationState = 'applied' | 'pending' | 'unknown';
export interface MigrationStatus { version: string; name: string; state: MigrationState; how: 'ledger' | 'supabase' | 'check' | null; appliedAt: string | null; hasCheck: boolean; hasRollback: boolean; changedSinceApply: boolean; problem?: string }

const API = 'https://api.supabase.com/v1';

/** The project ref from the app's environment files (https://<ref>.supabase.co) or the Supabase CLI link. */
export function detectRef(project: string): string | null {
  for (const file of ['.env', '.env.local', '.env.development', '.env.production']) {
    try {
      const match = /https:\/\/([a-z0-9]{20})\.supabase\.co/.exec(fs.readFileSync(path.join(project, file), 'utf8'));
      if (match) return match[1]!;
    } catch { /* not there */ }
  }
  try { const linked = fs.readFileSync(path.join(project, 'supabase', '.temp', 'project-ref'), 'utf8').trim(); if (/^[a-z0-9]{20}$/.test(linked)) return linked; } catch { /* not linked */ }
  return null;
}

export function hasMigrations(project: string): boolean {
  try { return fs.readdirSync(path.join(project, 'supabase', 'migrations')).some(file => file.endsWith('.sql')); } catch { return false; }
}

export function listMigrations(project: string): MigrationFile[] {
  const dir = path.join(project, 'supabase', 'migrations');
  let files: string[];
  try { files = fs.readdirSync(dir).filter(file => /^\d+_.+\.sql$/.test(file)).sort(); } catch { return []; }
  const read = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  return files.map(file => {
    const version = /^(\d+)_/.exec(file)![1]!;
    const sql = read(path.join(dir, file)) ?? '';
    return {
      version, name: file.replace(/^\d+_/, '').replace(/\.sql$/, ''), file: `supabase/migrations/${file}`, sql,
      checksum: createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16),
      check: read(path.join(project, 'supabase', 'checks', `${version}.sql`)),
      rollback: read(path.join(project, 'supabase', 'rollback', `${version}.sql`)),
    };
  });
}

const quote = (text: string): string => `'${text.replace(/'/g, "''")}'`;
/** The check without its final semicolon (comments after it are kept on their own lines, so they cannot swallow what follows). */
const stripSemicolon = (sql: string): string => sql.trim().replace(/;(\s*(--[^\n]*)?\s*)*$/, match => match.replace(';', ''));

/**
 * Transaction control inside a migration file would end our transaction early; such lines are dropped, but only
 * at the top level: inside a dollar-quoted body (a PL/pgSQL function or DO block) "begin" and "end;" are code.
 */
export function bodyOf(sql: string): { body: string; problem: string | null } {
  const kept: string[] = [];
  let open: string | null = null;
  for (const line of sql.replace(/\r\n/g, '\n').split('\n')) {
    if (open === null && /^\s*(begin(\s+(work|transaction))?|commit(\s+(work|transaction))?|start\s+transaction|end(\s+(work|transaction))?)\s*;\s*(--.*)?$/i.test(line)) continue;
    kept.push(line);
    const code: string = open === null ? line.replace(/--.*$/, '') : line;
    for (const match of code.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)?\$/g)) {
      const tag: string = match[0];
      if (open === null) open = tag;
      else if (open === tag) open = null;
    }
  }
  const body = kept.join('\n');
  const plain = stripBodies(body).replace(/'(?:[^']|'')*'/g, "''").replace(/--.*$/gm, '');
  if (/\bconcurrently\b/i.test(plain)) return { body, problem: 'it uses CONCURRENTLY, which cannot run inside a transaction; apply it by hand' };
  if (/\bvacuum\b/i.test(plain)) return { body, problem: 'it uses VACUUM, which cannot run inside a transaction; apply it by hand' };
  return { body, problem: null };
}

/** The SQL without dollar-quoted bodies, for scanning statements. */
function stripBodies(sql: string): string {
  return sql.replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, ' ');
}

const LEDGER = `create schema if not exists agent_desk;
create table if not exists agent_desk.migrations (
  version text primary key,
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now(),
  how text not null default 'applied',
  backup text,
  rolled_back_at timestamptz
);
revoke all on schema agent_desk from anon, authenticated;`;

/** The SQL of one apply: ledger, migration, its check (an exception rolls everything back), the ledger row. */
export function applySql(migration: MigrationFile, backup: string | null): { sql: string } | { error: string } {
  const { body, problem } = bodyOf(migration.sql);
  if (problem) return { error: problem };
  if (!migration.check) return { error: `supabase/checks/${migration.version}.sql is missing; it is what proves the migration worked` };
  const check = stripSemicolon(migration.check);
  return {
    sql: `begin;
${LEDGER}
-- ${migration.file}
${body}
;
do $agent_desk$ begin
  if not coalesce((select applied from (
${check}
) as agent_desk_check limit 1), false) then
    raise exception 'agent-desk: the check for ${migration.version} failed after applying; nothing was changed';
  end if;
end $agent_desk$;
insert into agent_desk.migrations (version, name, checksum, backup) values (${quote(migration.version)}, ${quote(migration.name)}, ${quote(migration.checksum)}, ${backup ? quote(backup) : 'null'})
  on conflict (version) do update set checksum = excluded.checksum, applied_at = now(), how = 'applied', backup = excluded.backup, rolled_back_at = null;
commit;`,
  };
}

/** The SQL of one rollback: the migration's rollback file, then its check must say "not applied". */
export function rollbackSql(migration: MigrationFile): { sql: string } | { error: string } {
  if (!migration.rollback) return { error: `supabase/rollback/${migration.version}.sql is missing` };
  const { body, problem } = bodyOf(migration.rollback);
  if (problem) return { error: problem };
  const check = migration.check ? stripSemicolon(migration.check) : null;
  return {
    sql: `begin;
${LEDGER}
${body}
;
${check ? `do $agent_desk$ begin
  if coalesce((select applied from (
${check}
) as agent_desk_check limit 1), false) then
    raise exception 'agent-desk: the check for ${migration.version} still says applied after the rollback; nothing was changed';
  end if;
end $agent_desk$;` : ''}
update agent_desk.migrations set rolled_back_at = now() where version = ${quote(migration.version)};
commit;`,
  };
}

/** Recording migrations that were applied by hand before (after their checks pass), so they are not run again. */
export function markSql(migrations: readonly MigrationFile[]): string {
  return `begin;
${LEDGER}
${migrations.map(migration => `insert into agent_desk.migrations (version, name, checksum, how) values (${quote(migration.version)}, ${quote(migration.name)}, ${quote(migration.checksum)}, 'marked') on conflict (version) do nothing;`).join('\n')}
commit;`;
}

/** Tables, functions and policies a migration touches, for the backup. */
export function touched(sql: string): { tables: string[]; functions: string[] } {
  const clean = sql.replace(/--.*$/gm, '').replace(/\$([a-z_]*)\$[\s\S]*?\$\1\$/gi, ' ');
  const name = (raw: string): string => { const parts = raw.replace(/"/g, '').toLowerCase().split('.'); return parts.length > 1 ? `${parts[0]}.${parts[1]}` : `public.${parts[0]}`; };
  const tables = new Set<string>();
  for (const pattern of [
    /\b(?:alter|create)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?([\w."]+)/gi,
    /\b(?:create|drop|alter)\s+policy\s+(?:if\s+exists\s+)?(?:"[^"]+"|\w+)\s+on\s+([\w."]+)/gi,
    /\bcreate\s+(?:or\s+replace\s+)?trigger\s+\w+[\s\S]*?\bon\s+([\w."]+)/gi,
    /\binsert\s+into\s+([\w."]+)/gi, /\bupdate\s+([\w."]+)\s+set\b/gi, /\bdelete\s+from\s+([\w."]+)/gi,
  ]) for (const match of clean.matchAll(pattern)) tables.add(name(match[1]!));
  const functions = new Set<string>();
  const fnClean = sql.replace(/--.*$/gm, '');
  for (const match of fnClean.matchAll(/\b(?:create\s+(?:or\s+replace\s+)?|drop\s+|alter\s+)function\s+(?:if\s+exists\s+)?([\w."]+)\s*\(/gi)) functions.add(name(match[1]!));
  return { tables: [...tables].filter(table => !table.startsWith('agent_desk.')).sort(), functions: [...functions].sort() };
}

export class SupabaseDb {
  readonly #token: string;
  readonly #ref: string;
  readonly #fetch: FetchLike;

  constructor(options: { token: string; ref: string; fetch?: FetchLike }) {
    this.#token = options.token;
    this.#ref = options.ref;
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  async #call(method: string, route: string, body?: unknown): Promise<unknown> {
    const response = await this.#fetch(`${API}${route}`, {
      method, headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) {
      const message = (data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : typeof data === 'string' ? data : '') || `HTTP ${response.status}`;
      throw new Error(response.status === 401 ? 'the Supabase access token was refused (401); make a new one' : response.status === 403 ? `no access to project ${this.#ref} with this token (403)` : message.slice(0, 600));
    }
    return data;
  }

  /** Project name and status (ACTIVE_HEALTHY, INACTIVE when paused, ...). */
  async project(): Promise<{ name: string; status: string }> {
    const data = await this.#call('GET', `/projects/${this.#ref}`) as { name?: string; status?: string };
    return { name: data.name ?? this.#ref, status: data.status ?? 'UNKNOWN' };
  }

  async query<T = Record<string, unknown>>(sql: string, readOnly = false): Promise<T[]> {
    const data = await this.#call('POST', `/projects/${this.#ref}/database/query`, { query: sql, ...(readOnly ? { read_only: true } : {}) });
    return Array.isArray(data) ? data as T[] : [];
  }

  /** Where each migration stands: the ledger, Supabase's own history, then the migration's check. */
  async status(migrations: readonly MigrationFile[]): Promise<MigrationStatus[]> {
    const histories = await this.#histories();
    const ledger = new Map(histories.ledger.map(row => [row.version, row]));
    const cli = new Set(histories.cli);
    const result = new Map<string, MigrationStatus>();
    const toCheck: MigrationFile[] = [];
    for (const migration of migrations) {
      const base = { version: migration.version, name: migration.name, hasCheck: !!migration.check, hasRollback: !!migration.rollback, changedSinceApply: false };
      const row = ledger.get(migration.version);
      if (row && !row.rolled_back_at) result.set(migration.version, { ...base, state: 'applied', how: 'ledger', appliedAt: row.applied_at, changedSinceApply: row.checksum !== migration.checksum });
      else if (cli.has(migration.version)) result.set(migration.version, { ...base, state: 'applied', how: 'supabase', appliedAt: null });
      else if (!migration.check) result.set(migration.version, { ...base, state: 'unknown', how: null, appliedAt: null });
      else toCheck.push(migration);
    }
    const settle = (migration: MigrationFile, applied: boolean | null, problem?: string): void => {
      const base = { version: migration.version, name: migration.name, hasCheck: true, hasRollback: !!migration.rollback, changedSinceApply: false };
      result.set(migration.version, applied === null ? { ...base, state: 'unknown', how: null, appliedAt: null, ...(problem ? { problem } : {}) } : { ...base, state: applied ? 'applied' : 'pending', how: applied ? 'check' : null, appliedAt: null });
    };
    if (toCheck.length) {
      // all checks in one read-only query; if one of them breaks it, fall back to one query per check
      const union = toCheck.map(migration => `select ${quote(migration.version)} as version, (select applied from (\n${stripSemicolon(migration.check!)}\n) as agent_desk_check limit 1) as applied`).join('\nunion all\n');
      try {
        const rows = await this.query<{ version: string; applied: boolean | null }>(union, true);
        const byVersion = new Map(rows.map(row => [row.version, row.applied]));
        for (const migration of toCheck) settle(migration, byVersion.get(migration.version) ?? false);
      } catch {
        for (const migration of toCheck) {
          try { const [check] = await this.query<{ applied: boolean }>(stripSemicolon(migration.check!), true); settle(migration, !!check?.applied); }
          catch (error) { settle(migration, null, `check failed: ${error instanceof Error ? error.message : String(error)}`); }
        }
      }
    }
    return migrations.map(migration => result.get(migration.version)!);
  }

  /** The two histories: one query to see which tables exist, then only the ones that do. */
  async #histories(): Promise<{ ledger: { version: string; applied_at: string; checksum: string; rolled_back_at: string | null }[]; cli: string[] }> {
    const [exists] = await this.query<{ ledger: boolean; cli: boolean }>(`select to_regclass('agent_desk.migrations') is not null as ledger, to_regclass('supabase_migrations.schema_migrations') is not null as cli`, true);
    const ledger = exists?.ledger ? await this.query<{ version: string; applied_at: string; checksum: string; rolled_back_at: string | null }>('select version, applied_at::text, checksum, rolled_back_at::text from agent_desk.migrations', true) : [];
    const cli = exists?.cli ? (await this.query<{ version: string }>('select version from supabase_migrations.schema_migrations', true)).map(row => row.version) : [];
    return { ledger, cli };
  }

  /** What the migration touches, as it is now: definitions, policies, triggers, columns and rows (capped). */
  async backup(migration: MigrationFile, maxRows = 20_000): Promise<Record<string, unknown>> {
    const { tables, functions } = touched(migration.sql);
    const out: Record<string, unknown> = { version: migration.version, file: migration.file, ref: this.#ref, takenAt: new Date().toISOString(), tables: {}, functions: {} };
    for (const fn of functions) {
      const [schema, name] = fn.split('.') as [string, string];
      (out.functions as Record<string, unknown>)[fn] = await this.query(`select p.oid::regprocedure::text as signature, pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ${quote(schema)} and p.proname = ${quote(name)}`, true);
    }
    for (const table of tables) {
      const [schema, name] = table.split('.') as [string, string];
      const [exists] = await this.query<{ ok: boolean }>(`select to_regclass(${quote(table)}) is not null as ok`, true);
      if (!exists?.ok) { (out.tables as Record<string, unknown>)[table] = { exists: false }; continue; }
      const columns = await this.query(`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = ${quote(schema)} and table_name = ${quote(name)} order by ordinal_position`, true);
      const policies = await this.query(`select policyname, permissive, roles::text, cmd, qual, with_check from pg_policies where schemaname = ${quote(schema)} and tablename = ${quote(name)}`, true);
      const triggers = await this.query(`select tgname as name, pg_get_triggerdef(t.oid) as definition from pg_trigger t where t.tgrelid = ${quote(table)}::regclass and not t.tgisinternal`, true);
      const [count] = await this.query<{ n: number }>(`select count(*)::int as n from ${table}`, true);
      const rows = (count?.n ?? 0) <= maxRows ? (await this.query<{ rows: unknown }>(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) as rows from ${table} x`, true))[0]?.rows ?? [] : null;
      (out.tables as Record<string, unknown>)[table] = { exists: true, columns, policies, triggers, rowCount: count?.n ?? 0, rows, ...(rows === null ? { note: `more than ${maxRows} rows; data not copied` } : {}) };
    }
    return out;
  }
}
