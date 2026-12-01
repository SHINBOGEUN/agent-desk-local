import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addTodoItems, editTodo, finishTodoRun, linkTodoRun, loadTodo, noteRunInTodo, replaceTodo, todoNoteText, todoPath } from '#project';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'todo-'));

test('a new project has an empty plan; items get ids and default to todo', () => {
  const project = tmp();
  assert.deepEqual(loadTodo(project), { goal: '', items: [], updatedAt: null });
  const plan = addTodoItems(project, [{ title: 'Login screen', request: 'Build the login screen' }, { title: '' , request: 'x' }, { title: 'Login screen', request: 'again' }]);
  assert.deepEqual(plan.items.map(item => [item.id, item.title, item.status]), [['T1', 'Login screen', 'todo']]);
  assert.ok(fs.existsSync(todoPath(project)));
});

test('a run started from an item marks it doing; a completed run marks it done, anything else leaves it', () => {
  const project = tmp();
  addTodoItems(project, [{ title: 'A', request: 'do A' }, { title: 'B', request: 'do B' }]);
  linkTodoRun(project, 'T1', 7);
  assert.equal(loadTodo(project).items[0]!.status, 'doing');
  assert.equal(finishTodoRun(project, 7, 'needs_review'), null);
  assert.equal(loadTodo(project).items[0]!.status, 'doing');
  linkTodoRun(project, 'T1', 8);
  assert.equal(finishTodoRun(project, 8, 'completed')?.id, 'T1');
  assert.deepEqual(loadTodo(project).items[0]!.runs, [7, 8]);
  assert.equal(loadTodo(project).items[0]!.status, 'done');
  assert.equal(linkTodoRun(project, 'T9', 9), null);
});

test('a re-design keeps the status and runs of items with the same title and keeps started items it dropped', () => {
  const project = tmp();
  addTodoItems(project, [{ title: 'A', request: 'do A' }, { title: 'B', request: 'do B' }, { title: 'C', request: 'do C' }]);
  linkTodoRun(project, 'T1', 3); finishTodoRun(project, 3, 'completed');
  linkTodoRun(project, 'T2', 4);
  const plan = replaceTodo(project, 'Ship v1', [{ title: 'A', request: 'do A better', phase: 'Core' }, { title: 'D', request: 'do D', status: 'done', evidence: 'src/d.ts:1' }]);
  assert.equal(plan.goal, 'Ship v1');
  assert.deepEqual(plan.items.map(item => [item.id, item.title, item.status]), [['T1', 'A', 'done'], ['T4', 'D', 'done'], ['T2', 'B', 'doing']]);
  assert.equal(plan.items[0]!.request, 'do A better');
  assert.deepEqual(plan.items[0]!.runs, [3]);
});

test('edit changes fields, toggles status and removes; the note groups items by phase with checkboxes', () => {
  const project = tmp();
  replaceTodo(project, 'Goal', [{ title: 'A', request: 'do A', phase: 'Core', detail: 'A works' }, { title: 'B', request: 'do B', phase: 'Polish' }]);
  editTodo(project, { id: 'T1', status: 'done' });
  editTodo(project, { id: 'T2', title: 'B2', detail: '' });
  let plan = loadTodo(project);
  assert.equal(plan.items[1]!.title, 'B2');
  const note = todoNoteText(plan, 'ko');
  assert.equal(note.path, 'specs/개발 계획.md');
  assert.match(note.text, /진행: 1\/2/);
  assert.match(note.text, /## Core\n\n- \[x\] T1 A — A works\n\n## Polish\n\n- \[ \] T2 B2\n/);
  plan = editTodo(project, { id: 'T1', remove: true });
  assert.deepEqual(plan.items.map(item => item.id), ['T2']);
  assert.throws(() => editTodo(project, { id: 'T1', status: 'done' }), /no todo item/);
});

test('memo: the user edits it; a finished run adds what it could not verify, once, even when not completed', () => {
  const project = tmp();
  addTodoItems(project, [{ title: 'Settlement', request: 'do it' }]);
  editTodo(project, { id: 'T1', note: '폰에서 두 계정으로 확인' });
  linkTodoRun(project, 'T1', 68);
  const item = finishTodoRun(project, 68, 'needs_review', ['원격 Supabase 적용 여부', '기기 간 정산 흐름'], 'ko')!;
  assert.equal(item.status, 'doing');
  assert.equal(item.note, '폰에서 두 계정으로 확인\n\n#68 확인 못 함:\n- 원격 Supabase 적용 여부\n- 기기 간 정산 흐름');
  finishTodoRun(project, 68, 'needs_review', ['again'], 'ko');
  assert.equal(loadTodo(project).items[0]!.note!.split('#68').length, 2);
  assert.match(todoNoteText(loadTodo(project), 'ko').text, /- \[\/\] T1 Settlement\n  > 폰에서 두 계정으로 확인\n  >\n  > #68 확인 못 함:/);
  editTodo(project, { id: 'T1', note: '' });
  assert.equal(loadTodo(project).items[0]!.note, undefined);
});

test('a run\'s unchecked items go to its item\'s memo, or to a new item when the run had none', () => {
  const project = tmp();
  addTodoItems(project, [{ title: 'A', request: 'do A' }]);
  linkTodoRun(project, 'T1', 5);
  noteRunInTodo(project, 5, ['폰 확인'], 'ko');
  assert.match(loadTodo(project).items[0]!.note ?? '', /#5 확인 못 함:\n- 폰 확인/);
  const plan = noteRunInTodo(project, 9, ['원격 적용'], 'ko');
  assert.deepEqual(plan.items.map(item => item.title), ['A', '#9 남은 확인']);
  assert.deepEqual(plan.items[1]!.runs, [9]);
  assert.match(plan.items[1]!.note ?? '', /- 원격 적용/);
});
