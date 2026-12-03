import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterRun, autopilotAnswer, commitFor } from '../src/autopilot.ts';

const options = { commit: true, push: false, untilEnd: false, supervise: false, lang: 'ko' as const };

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
  assert.equal(afterRun('needs_review', { ...options, untilEnd: true }, false).go, true);
  assert.match(afterRun('completed', options, true).reason ?? '', /멈췄/);
});

test('leftoverNote: a short account of a run that did not complete, for the item memo', async () => {
  const { leftoverNote } = await import('../src/autopilot.ts');
  const note = leftoverNote(72, { status: 'needs_review', reason: '재작업 2회 후에도 실패합니다: 다음 파일은 changedFiles에 있지만 바뀌지 않았습니다. 긴 목록', unverified: ['원격 적용 확인 못 함.'], review: { blocking: [{ reason: '모임 삭제가 실패합니다. 근거…' }] } }, 'ko');
  assert.match(note, /^#72 자동 진행 중 끝나지 않음 \(검토 필요\): 재작업 2회 후에도 실패합니다: 다음 파일은 changedFiles에 있지만 바뀌지 않았습니다\./);
  assert.match(note, /- 리뷰: 모임 삭제가 실패합니다\./);
  assert.match(note, /- 확인 못 함: 원격 적용 확인 못 함\./);
  assert.match(note, /커밋하지 않고 그대로/);
});

test('resumeTime: after every used-up Codex window resets, else in 30 minutes; never in the past or past 8 days', async () => {
  const { resumeTime } = await import('../src/autopilot.ts');
  const now = 1_800_000_000_000;
  assert.equal(resumeTime([{ usedPercent: 100, resetsAt: 1_800_003_600 }, { usedPercent: 40, resetsAt: 1_800_090_000 }], now), 1_800_003_600_000 + 120_000);
  assert.equal(resumeTime([{ usedPercent: 99, resetsAt: 1_800_003_600 }, { usedPercent: 97, resetsAt: 1_800_007_200 }], now), 1_800_007_200_000 + 120_000);
  assert.equal(resumeTime(null, now), now + 30 * 60_000);
  assert.equal(resumeTime([{ usedPercent: 100, resetsAt: 1 }], now), now + 60_000);
  assert.equal(resumeTime([{ usedPercent: 100, resetsAt: 1_900_000_000 }], now), now + 8 * 24 * 60 * 60_000);
});

test('statusText: state, count, current item with minutes, a mark per item, waiting questions', async () => {
  const { statusText, itemDoneText, isStatusRequest } = await import('../src/autopilot.ts');
  const now = Date.parse('2026-12-02T06:00:00Z');
  const pilot = {
    project: 'D:/work/MOYEOGO', items: ['T1', 'T2', 'T3'], options: { commit: true, push: false, untilEnd: true, supervise: true, lang: 'ko' as const },
    state: 'running' as const, questions: [{ id: 'q1', item: 'T2', title: 'B', runId: 5, question: '?', options: [], askedAt: '' }], queue: [], retries: {},
    current: 'T3', startedAt: '',
    log: [
      { item: 'T1', title: '로그인', runId: 4, status: 'completed', commit: 'abcdef123' },
      { item: 'T2', title: 'B', runId: 5, status: 'needs_review' },
      { item: 'T3', title: '지도', runId: 6, status: 'running', startedAt: '2026-12-02T05:48:00Z' },
    ],
  };
  const text = statusText(pilot as never, {}, 'ko', now);
  assert.match(text, /MOYEOGO/);
  assert.match(text, /진행 중 · 완료 1\/3/);
  assert.match(text, /지금: T3 지도 \(#6\) · 12분째/);
  assert.match(text, /✅ T1 로그인 · abcdef1/);
  assert.match(text, /⚠️ T2 B/);
  assert.match(text, /질문 1개/);
  assert.match(statusText(null, {}, 'ko'), /없습니다/);
  assert.match(itemDoneText({ item: 'T1', title: '로그인', runId: 4, status: 'completed' }, 1, 3, 'ko'), /✅ T1 로그인 · 완료 \(#4\)\n완료 1\/3/);
  for (const ask of ['상태', '/status', '진행상황?', ' 현황 ']) assert.ok(isStatusRequest(ask), ask);
  for (const other of ['1', '상태 좀 바꿔', 'hello']) assert.ok(!isStatusRequest(other), other);
});

test('runDoneText lists what was not checked, up to five', async () => {
  const { runDoneText } = await import('../src/autopilot.ts');
  const text = runDoneText({ project: 'D:/w/MOYEOGO', runId: 96, request: '리뷰 제안 반영', result: { status: 'completed', reason: 'ok', builder: { summary: '로그 추가' }, unverified: ['iOS 실기기 마커 위치', 'Android 뒤로 가기'] } }, 'ko');
  assert.match(text, /✅ Agent Desk · MOYEOGO · 완료 \(실행 #96\)/);
  assert.match(text, /확인하지 못한 것 2개:\n• iOS 실기기 마커 위치\n• Android 뒤로 가기/);
  const many = runDoneText({ project: 'p', runId: 1, request: 'r', result: { status: 'completed', reason: 'ok', unverified: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } }, 'ko');
  assert.match(many, /• e\n외 2개는 대시보드에서/);
});
