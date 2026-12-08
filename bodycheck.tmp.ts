import fs from 'node:fs';
import path from 'node:path';
import { bodyOf, listMigrations } from './packages/server/src/supabase-db.ts';
const project = process.argv[2]!;
for (const m of listMigrations(project).slice(24)) {
  for (const [kind, sql] of [['migration', m.sql], ['rollback', m.rollback ?? '']] as const) {
    if (!sql) continue;
    const { body, problem } = bodyOf(sql);
    const before = sql.replace(/\r\n/g, '\n').split('\n');
    const after = body.split('\n');
    const removed = before.filter((line, i) => !after.includes(line) );
    const ends = (text: string) => (text.match(/^\s*end\s*;/gim) ?? []).length;
    console.log(m.version, kind, 'lines', before.length, '->', after.length, 'end; kept', ends(body), '/', ends(sql), problem ?? '', JSON.stringify([...new Set(removed)]).slice(0, 120));
  }
}
