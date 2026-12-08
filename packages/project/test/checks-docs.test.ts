import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addChecks, checksFromReport, editCheck, listDocs, loadChecks, readDoc } from '#project';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'checks-'));

test('checks: unverified lines become open checks once; marking, notes and removal', () => {
  const project = tmp();
  assert.deepEqual(loadChecks(project), { items: [], updatedAt: null });
  const first = addChecks(project, 7, ['Android 실기기에서 뒤로 가기 확인', '  ', 'iOS 마커 위치']);
  assert.equal(first.added, 2);
  assert.deepEqual(first.list.items.map(item => [item.id, item.runId, item.status]), [['C1', 7, 'open'], ['C2', 7, 'open']]);
  // the same check again (different spacing and a final period) is not added while it is still open
  assert.equal(addChecks(project, 8, ['android  실기기에서 뒤로 가기 확인.']).added, 0);
  editCheck(project, { id: 'C1', status: 'fail', note: '안내 창이 두 번 뜸' });
  assert.equal(addChecks(project, 9, ['Android 실기기에서 뒤로 가기 확인']).added, 0, 'a failed check is still waiting');
  editCheck(project, { id: 'C2', status: 'ok' });
  const after = loadChecks(project);
  assert.equal(after.items[0]!.note, '안내 창이 두 번 뜸');
  assert.ok(after.items[1]!.doneAt);
  assert.equal(addChecks(project, 10, ['iOS 마커 위치']).list.items.at(-1)!.id, 'C3', 'a check that passed can come back for a new run');
  editCheck(project, { id: 'C3', status: 'open' });
  assert.equal(loadChecks(project).items.find(item => item.id === 'C3')!.doneAt, undefined);
  editCheck(project, { id: 'C3', remove: true });
  assert.deepEqual(loadChecks(project).items.map(item => item.id), ['C1', 'C2']);
  assert.throws(() => editCheck(project, { id: 'C9', status: 'ok' }), /not found/);
});

test('checksFromReport: the builder lines first, without per-requirement echoes or repeats', () => {
  assert.deepEqual(checksFromReport({ builder: { unverified: ['A', 'B'] }, unverified: ['요구사항 R2은(는) 검증되지 않은 것으로 보고되었습니다.', 'A', 'C'] }), ['A', 'B', 'C']);
  assert.deepEqual(checksFromReport(null), []);
});

test('docs: Markdown files listed top level first, tool folders skipped; reading stays inside the project', () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, 'docs', 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(project, 'node_modules', 'x'), { recursive: true });
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# hi');
  fs.writeFileSync(path.join(project, 'docs', 'USER_FLOWS.md'), '```mermaid\nflowchart TD\n```');
  fs.writeFileSync(path.join(project, 'docs', 'tasks', 'CHECK.md'), 'x');
  fs.writeFileSync(path.join(project, 'docs', 'image.png'), 'x');
  fs.writeFileSync(path.join(project, 'node_modules', 'x', 'README.md'), 'x');
  fs.writeFileSync(path.join(project, '.agent-desk', 'notes.md'), 'x');
  assert.deepEqual(listDocs(project).map(file => file.path), ['README.md', 'docs/tasks/CHECK.md', 'docs/USER_FLOWS.md']);
  assert.deepEqual(readDoc(project, 'docs/USER_FLOWS.md'), { ok: true, text: '```mermaid\nflowchart TD\n```' });
  assert.equal(readDoc(project, '../outside.md').ok, false);
  assert.equal(readDoc(project, 'node_modules/x/README.md').ok, false);
  assert.equal(readDoc(project, '.agent-desk/notes.md').ok, false);
  assert.equal(readDoc(project, 'docs/image.png').ok, false);
  assert.equal(readDoc(project, 'docs/missing.md').ok, false);
});
