import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../src/index.ts';
import { applySql, bodyOf, detectRef, listMigrations, rollbackSql, touched } from '../src/supabase-db.ts';
import { FakeRuntime } from '#runtime-fake';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'supa-'));
const REF = 'abcdefghijklmnopqrst';

function project(): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'supabase', 'migrations'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'supabase', 'checks'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'supabase', 'rollback'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), `EXPO_PUBLIC_SUPABASE_URL=https://${REF}.supabase.co\n`);
  fs.writeFileSync(path.join(dir, 'supabase', 'migrations', '001_old.sql'), 'create table public.old (id int);');
  fs.writeFileSync(path.join(dir, 'supabase', 'migrations', '002_trips.sql'), 'begin;\nalter table public.trips add column note text;\ncreate or replace function public.edit_trip(id uuid) returns void language sql as $$ update public.trips set note = null $$;\ncommit;');
  fs.writeFileSync(path.join(dir, 'supabase', 'checks', '002.sql'), "select exists (select 1 from information_schema.columns where table_name = 'trips' and column_name = 'note') as applied;");
  fs.writeFileSync(path.join(dir, 'supabase', 'rollback', '002.sql'), 'alter table public.trips drop column note;');
  fs.writeFileSync(path.join(dir, 'supabase', 'migrations', '003_bad.sql'), 'select 1;');
  fs.writeFileSync(path.join(dir, 'supabase', 'checks', '003.sql'), 'select false as applied');
  return dir;
}

test('pieces: ref from .env, transaction lines dropped, touched objects, apply and rollback SQL', () => {
  const dir = project();
  assert.equal(detectRef(dir), REF);
  const [, trips] = listMigrations(dir);
  assert.equal(trips!.version, '002');
  assert.doesNotMatch(bodyOf(trips!.sql).body, /^\s*(begin|commit);/im);
  assert.match(bodyOf('create index concurrently x on t (a);').problem ?? '', /CONCURRENTLY/);
  // PL/pgSQL bodies keep their begin/end; only top-level transaction lines go
  const fn = 'begin;\ncreate function public.f() returns void language plpgsql as $$\nbegin\n  perform 1;\nend;\n$$;\ndo $body$\nbegin\n  null;\nend;\n$body$;\ncommit;';
  assert.equal(bodyOf(fn).body, 'create function public.f() returns void language plpgsql as $$\nbegin\n  perform 1;\nend;\n$$;\ndo $body$\nbegin\n  null;\nend;\n$body$;');
  assert.equal(bodyOf('create function f() returns int language sql as $$ select 1 $$;\nend;').body, 'create function f() returns int language sql as $$ select 1 $$;');
  assert.equal(bodyOf("comment on function f() is 'uses concurrently in text';").problem, null, 'words inside string literals and bodies are not statements');
  assert.deepEqual(touched(trips!.sql), { tables: ['public.trips'], functions: ['public.edit_trip'] });
  const sql = (applySql(trips!, 'b.json') as { sql: string }).sql;
  assert.match(sql, /^begin;[\s\S]*alter table public\.trips add column note text;[\s\S]*raise exception[\s\S]*insert into agent_desk\.migrations[\s\S]*'b\.json'[\s\S]*commit;$/);
  assert.match((applySql({ ...trips!, check: null }, null) as { error: string }).error, /checks\/002\.sql is missing/);
  // a check ending in a comment must not comment out the closing parenthesis
  const commented = (applySql({ ...trips!, check: '-- is the column there?\nselect true as applied; -- done\n' }, null) as { sql: string }).sql;
  assert.match(commented, /select applied from \(\n-- is the column there\?\nselect true as applied -- done\n\) as agent_desk_check/);
  assert.match((rollbackSql(trips!) as { sql: string }).sql, /drop column note;[\s\S]*if coalesce[\s\S]*rolled_back_at = now\(\)/);
});

test('over HTTP: token check, status, mark, backup then apply, a failed check changes nothing, rollback order', async () => {
  const dir = project();
  const ledger = new Map<string, boolean>();
  let noteColumn = false;
  const sent: string[] = [];
  const fakeFetch = async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    const reply = (status: number, body: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
    if (init?.headers?.Authorization !== 'Bearer sbp_0123456789abcdefghijklmn') return reply(401, { message: 'unauthorized' });
    if (url.endsWith(`/projects/${REF}`)) return reply(200, { name: 'myg', status: 'ACTIVE_HEALTHY' });
    const { query } = JSON.parse(init?.body ?? '{}') as { query: string };
    sent.push(query);
    if (query.includes("to_regclass('agent_desk.migrations') is not null as ledger")) return reply(201, [{ ledger: ledger.size > 0, cli: false }]);
    if (query.includes('union all') || (query.startsWith("select '") && query.includes('agent_desk_check'))) {
      // the batched checks
      const rows = [...query.matchAll(/select '(\d+)' as version/g)].map(match => ({ version: match[1], applied: match[1] === '002' ? noteColumn : false }));
      return reply(201, rows);
    }
    if (query.startsWith('select version, applied_at')) return reply(201, [...ledger].map(([version, live]) => ({ version, applied_at: '2026-12-08', checksum: 'x', rolled_back_at: live ? null : '2026-12-08' })));
    if (query.includes("column_name = 'note'") && !query.includes('begin;')) return reply(201, [{ applied: noteColumn }]);
    if (query === 'select false as applied') return reply(201, [{ applied: false }]);
    if (query.includes('to_regclass(') ) return reply(201, [{ ok: true }]);
    if (query.includes('count(*)')) return reply(201, [{ n: 2 }]);
    if (query.includes('jsonb_agg')) return reply(201, [{ rows: [{ id: 1 }, { id: 2 }] }]);
    if (query.startsWith('select')) return reply(201, []);
    if (query.startsWith('begin;')) {
      if (query.includes('select 1;')) return reply(400, { message: "agent-desk: the check for 003 failed after applying; nothing was changed" });
      for (const match of query.matchAll(/values \('(\d+)'/g)) ledger.set(match[1]!, true);
      if (query.includes('add column note')) noteColumn = true;
      if (query.includes('drop column note')) { noteColumn = false; ledger.set('002', false); }
      return reply(201, []);
    }
    return reply(400, { message: 'unexpected' });
  };
  const home = tmp();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, pollMs: 30, supabaseFetch: fakeFetch as never });
  const { port, token } = await server.listen();
  const call = (method: string, url: string, body?: unknown) => new Promise<{ status: number; data: Record<string, unknown> }>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(payload ? { 'Content-Type': 'application/json' } : {}), 'X-Agent-Desk-Token': token } }, res => { let text = ''; res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(text || '{}') })); });
    req.on('error', reject); req.end(payload);
  });
  try {
    const first = await call('GET', `/api/db?path=${encodeURIComponent(dir)}&check=1`);
    assert.deepEqual([first.data.hasMigrations, first.data.tokenSet, first.data.ref, first.data.refSource], [true, false, REF, 'detected']);
    assert.equal((await call('POST', '/api/db', { project: dir, action: 'token', token: 'nope' })).status, 422);
    assert.match(String((await call('POST', '/api/db', { project: dir, action: 'token', token: 'sbp_wrongwrongwrongwrongwrong' })).data.error), /refused/);
    assert.equal((await call('POST', '/api/db', { project: dir, action: 'token', token: 'sbp_0123456789abcdefghijklmn' })).data.tokenSet, true);
    type State = { version: string; state: string; how: string | null }[];
    const status = (await call('GET', `/api/db?path=${encodeURIComponent(dir)}&check=1`)).data.migrations as State;
    assert.deepEqual(status.map(entry => [entry.version, entry.state]), [['001', 'unknown'], ['002', 'pending'], ['003', 'pending']]);
    // 002 cannot go before 001 is known
    const blocked = (await call('POST', '/api/db', { project: dir, action: 'apply', version: '002' })).data as { ok: boolean; log: string[] };
    assert.equal(blocked.ok, false);
    assert.match(blocked.log[0]!, /earlier migrations are not applied yet \(001\)/);
    const marked = (await call('POST', '/api/db', { project: dir, action: 'mark', upTo: '001' })).data as { migrations: State };
    assert.deepEqual(marked.migrations.map(entry => entry.state), ['applied', 'pending', 'pending']);
    // apply the rest: 002 goes in (backup first), 003's check fails, so it stops there
    const run = (await call('POST', '/api/db', { project: dir, action: 'apply-pending' })).data as { ok: boolean; log: string[]; migrations: State };
    assert.equal(run.ok, false);
    assert.match(run.log.join('\n'), /002: backup saved[\s\S]*002: applied and checked[\s\S]*003: backup saved[\s\S]*003: not applied, the database is unchanged/);
    assert.deepEqual(run.migrations.map(entry => entry.state), ['applied', 'applied', 'pending']);
    const backups = fs.readdirSync(path.join(home, 'db-backups', REF));
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'db-backups', REF, backups.find(file => file.endsWith('_002.json'))!), 'utf8')) as { tables: Record<string, { rows: unknown[] }> };
    assert.deepEqual(saved.tables['public.trips']!.rows, [{ id: 1 }, { id: 2 }]);
    // rollback: 001 has no rollback file and is not the newest; 002 rolls back
    assert.equal((await call('POST', '/api/db', { project: dir, action: 'rollback', version: '001' })).status, 409);
    const back = (await call('POST', '/api/db', { project: dir, action: 'rollback', version: '002' })).data as { ok: boolean; migrations: State };
    assert.equal(back.ok, true);
    assert.deepEqual(back.migrations.map(entry => entry.state), ['applied', 'pending', 'pending']);
    assert.ok(sent.every(query => !query.includes('sbp_')), 'the token never goes into SQL');
  } finally { await server.close(); }
});
