import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAnswer, planWarnings } from '../src/run.ts';

test('the answer to the plan: stop, a plain go-ahead, or a go-ahead with conditions', () => {
  assert.deepEqual(planAnswer('중지'), { proceed: false });
  assert.deepEqual(planAnswer('stop'), { proceed: false });
  assert.deepEqual(planAnswer('진행'), { proceed: true });
  assert.deepEqual(planAnswer(' 네. '), { proceed: true });
  assert.deepEqual(planAnswer('진행해. 단 앱 쪽만, 마이그레이션은 만들지 마'), { proceed: true, note: '진행해. 단 앱 쪽만, 마이그레이션은 만들지 마' });
});

test('plan warnings: open file list, database or server files, a large scope', () => {
  assert.deepEqual(planWarnings({ files: ['App.tsx'], steps: ['a'] }, 2, 'ko'), []);
  const warned = planWarnings({ files: ['App.tsx', '서버 정산 API·저장소 (조사 후 확정)', 'supabase/migrations/x.sql'], steps: Array(9).fill('s') }, 3, 'ko');
  assert.equal(warned.length, 3);
  assert.match(warned[0]!, /바뀔 파일이 정해지지/);
  assert.match(warned[1]!, /supabase\/migrations\/x\.sql/);
  assert.match(warned[2]!, /큰 작업/);
  assert.match(planWarnings({ files: [], steps: [] }, 1, 'en')[0]!, /not settled/);
});
