import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRuntime } from '#runtime-fake';
import { readDecision, runSupervisor, supervisorPrompt } from '../src/index.ts';

const summary = { item: { id: 'T7', title: '정산 진행과 완료', request: '정산을 구현해줘' }, runId: 72, status: 'needs_review', reason: '재작업 2회 후에도 실패합니다', requirements: [{ id: 'R1', text: '정산 요청', status: 'done', evidence: 'App.tsx:10' }], blocking: ['모임 삭제가 실패합니다 (sql:31)'], unverified: ['기기 확인'], checks: ['G3 통과'], changedFiles: ['App.tsx'], attempt: 1 };

test('readDecision accepts the four decisions and explains what is missing', () => {
  assert.equal(readDecision({ decision: 'retry', reason: '고칠 수 있음', request: 'sql:31을 고쳐줘' }).decision?.decision, 'retry');
  assert.equal(readDecision({ decision: 'accept', reason: '형식 문제' }).decision?.decision, 'accept');
  assert.match(readDecision({ decision: 'retry', reason: 'x' }).problems.join(), /needs "request"/);
  const ask = readDecision({ decision: 'ask', reason: '결정 필요', question: '어느 쪽으로 할까요?', options: JSON.stringify([{ label: '무효화 (추천)', action: 'retry', request: '무효화로 고쳐줘' }, { label: '건너뛰기', action: 'skip' }, { label: 'bad', action: 'retry' }]) });
  assert.equal(ask.decision?.decision, 'ask');
  assert.deepEqual(ask.decision?.decision === 'ask' ? ask.decision.options.map(option => option.action) : [], ['retry', 'skip']);
  assert.match(readDecision({ decision: 'ask', reason: 'x', question: 'q', options: [] }).problems.join(), /2 to 4/);
  assert.match(readDecision({ decision: 'maybe' }).problems.join(), /must be/);
});

test('runSupervisor: one read-only session with the run summary; a bad decision is sent back', async () => {
  const runtime = new FakeRuntime({ scripts: { verifier: [{ turns: [[{ report: { decision: 'retry', reason: 'x' } }, { report: { decision: 'retry', reason: '리뷰 지적은 고칠 수 있습니다', request: 'supabase sql:31의 FK 문제를 고쳐줘' } }]] }] } });
  const result = await runSupervisor({ project: process.cwd(), runtime, summary, language: 'ko' });
  assert.equal(result.decision?.decision, 'retry');
  const turn = runtime.turns[0]!;
  assert.equal(turn.options.access, 'read-only');
  assert.match(turn.input.text, /Run #72 ended as "needs_review"[\s\S]*모임 삭제가 실패합니다/);
  assert.equal(turn.toolResults[0]!.ok, false);
  assert.match(supervisorPrompt(summary), /To-do item T7: 정산 진행과 완료/);
});
