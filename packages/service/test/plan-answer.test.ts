import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAnswer } from '../src/run.ts';

test('the answer to the plan: stop, a plain go-ahead, or a go-ahead with conditions', () => {
  assert.deepEqual(planAnswer('중지'), { proceed: false });
  assert.deepEqual(planAnswer('stop'), { proceed: false });
  assert.deepEqual(planAnswer('진행'), { proceed: true });
  assert.deepEqual(planAnswer(' 네. '), { proceed: true });
  assert.deepEqual(planAnswer('진행해. 단 앱 쪽만, 마이그레이션은 만들지 마'), { proceed: true, note: '진행해. 단 앱 쪽만, 마이그레이션은 만들지 마' });
});
