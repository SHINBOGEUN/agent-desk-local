import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRuntime } from '#runtime-fake';
import { suggestCommitMessage } from '../src/index.ts';

const rules = ['한국어로 씁니다.'];

test('one run with its own message: used as is, no model call', async () => {
  const runtime = new FakeRuntime({ scripts: {} });
  const result = await suggestCommitMessage({ project: process.cwd(), runtime, language: 'ko', rules, runs: [{ id: 5, request: '정산 추가', message: '정산 요청 추가\n\nCo-Authored-By: Codex <x>' }], diffStat: ' App.tsx | 3 +' });
  assert.deepEqual(result, { ok: true, message: '정산 요청 추가', source: 'run' });
  assert.equal(runtime.turns.length, 0);
});

test('several runs: one short lead turn writes the message; a message against the rules is sent back', async () => {
  const runtime = new FakeRuntime({ scripts: { lead: [{ turns: [[{ report: { message: 'Implement settlement requests' } }, { report: { message: '정산 요청과 송금 확인 구현\n\n멤버 변경 시 요청을 무효화합니다' } }]] }] } });
  const result = await suggestCommitMessage({ project: process.cwd(), runtime, language: 'ko', rules, runs: [{ id: 68, request: '정산 진행과 완료' }, { id: 80, request: '마이그레이션 수정', message: '정산 규칙 반영' }], diffStat: ' App.tsx | 30 ++\n supabase/migrations/x.sql (new)' });
  assert.equal(result.source, 'model');
  assert.equal(result.message, '정산 요청과 송금 확인 구현\n\n멤버 변경 시 요청을 무효화합니다');
  const turn = runtime.turns[0]!;
  assert.equal(turn.options.access, 'read-only');
  assert.equal(turn.options.effort, 'low');
  assert.match(turn.input.text, /Run #68: 정산 진행과 완료[\s\S]*Its suggested message: 정산 규칙 반영[\s\S]*x\.sql \(new\)[\s\S]*- 한국어로 씁니다\./);
  assert.equal(turn.toolResults[0]!.ok, false);
  assert.match(turn.toolResults[0]!.message, /한국어/);
});
