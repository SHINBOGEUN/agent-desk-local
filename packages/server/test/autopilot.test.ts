import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterRun, autopilotAnswer, commitFor } from '../src/autopilot.ts';

const options = { commit: true, push: false, continueOnReview: false, lang: 'ko' as const };

test('autopilot answers the plan question with proceed and any other question with a safe-choice instruction', () => {
  assert.equal(autopilotAnswer({ question: '계획: ...', options: ['진행', '중지'] }, 'ko'), '진행');
  assert.match(autopilotAnswer({ question: '어느 쪽으로 할까요?' }, 'ko'), /가장 안전하고 되돌리기 쉬운 선택/);
});

test('commitFor commits what the harness saw change, never secrets or .agent-desk; a bad message falls back to the item title', () => {
  const result = { status: 'completed', gates: [{ gate: 'G2', data: { changed: ['old.ts'] } }, { gate: 'G2', data: { changed: ['App.tsx', '.env', '.agent-desk/todo.json', 'docs/a.md'] } }], builder: { commitMessage: 'Implement settlement\n\nCo-Authored-By: Codex <x>', changedFiles: ['App.tsx', 'README.md'] } };
  const commit = commitFor(result, '정산 진행과 완료', 'ko');
  assert.deepEqual(commit.files, ['App.tsx', 'docs/a.md']);
  assert.equal(commit.message, '정산 진행과 완료');
  assert.deepEqual(commit.problems, []);
  assert.equal(commitFor({ ...result, builder: { commitMessage: '정산 요청 구현' } }, 'x', 'ko').message, '정산 요청 구현');
});

test('afterRun: completed goes on; review, failure and a user stop end the autopilot with a reason', () => {
  assert.deepEqual(afterRun('completed', options, false), { go: true });
  assert.equal(afterRun('needs_review', options, false).go, false);
  assert.match(afterRun('needs_review', options, false).reason ?? '', /검토 필요/);
  assert.equal(afterRun('needs_review', { ...options, continueOnReview: true }, false).go, true);
  assert.match(afterRun('completed', options, true).reason ?? '', /멈췄/);
});
