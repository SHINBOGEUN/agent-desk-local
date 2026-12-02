import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAnswer, TelegramBridge } from '../src/telegram.ts';
import type { TelegramSettings } from '../src/telegram.ts';

test('parseAnswer reads a button or a typed number', () => {
  assert.deepEqual(parseAnswer({ data: 'q:a1:2' }), { question: 'a1', choice: 2 });
  assert.deepEqual(parseAnswer({ text: ' 3 ' }), { question: null, choice: 3 });
  assert.deepEqual(parseAnswer({ text: '1번' }), { question: null, choice: 1 });
  assert.equal(parseAnswer({ text: '네 좋아요' }), null);
});

test('bridge: a bad token is refused; the chat that sends the code links; only that chat can answer; questions carry numbered buttons', async () => {
  let settings: TelegramSettings | null = null;
  const sent: Record<string, unknown>[] = [];
  const updates: unknown[][] = [];
  const answers: [string | null, number][] = [];
  const fetchFake = async (url: string, init?: { body?: string }) => {
    const method = url.split('/').pop()!;
    const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
    if (method === 'getMe') return { ok: true, json: async () => ({ ok: true, result: { username: 'desk_bot' } }) };
    if (method === 'sendMessage') { sent.push(body); return { ok: true, json: async () => ({ ok: true, result: {} }) }; }
    if (method === 'getUpdates') return { ok: true, json: async () => ({ ok: true, result: updates.shift() ?? [] }) };
    return { ok: true, json: async () => ({ ok: true, result: true }) };
  };
  const bridge = new TelegramBridge({ load: () => settings, save: next => { settings = next; }, onAnswer: (question, choice) => { answers.push([question, choice]); return `받았습니다: ${choice}`; }, onStatus: () => '진행 현황', fetch: fetchFake });
  await assert.rejects(bridge.configure('nope'), /bot token/);
  const status = await bridge.configure('123456:ABCDEFGHIJKLMNOPQRSTUVWX');
  bridge.stop();
  assert.equal(status.bot, 'desk_bot');
  assert.equal(status.linked, false);
  const code = status.linkCode!;
  updates.push([{ update_id: 1, message: { chat: { id: 99 }, text: 'hello' } }, { update_id: 2, message: { chat: { id: 7 }, text: `/start ${code.toLowerCase()}` } }]);
  await bridge.poll(0);
  assert.equal(settings!.chatId, 7);
  assert.equal(await bridge.send('질문', { id: 'a1', count: 3 }), true);
  const last = sent.at(-1)!;
  assert.equal(last.chat_id, 7);
  assert.deepEqual((last.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!.map(button => button.callback_data), ['q:a1:1', 'q:a1:2', 'q:a1:3']);
  updates.push([{ update_id: 3, callback_query: { id: 'c', data: 'q:a1:2', message: { chat: { id: 99 } } } }, { update_id: 4, callback_query: { id: 'c', data: 'q:a1:2', message: { chat: { id: 7 } } } }, { update_id: 5, message: { chat: { id: 7 }, text: '1' } }]);
  await bridge.poll(0);
  assert.deepEqual(answers, [['a1', 2], [null, 1]]);
  assert.match(String(sent.at(-1)!.text), /받았습니다: 1/);
  updates.push([{ update_id: 6, message: { chat: { id: 7 }, text: '상태' } }, { update_id: 7, message: { chat: { id: 99 }, text: '상태' } }]);
  const before = sent.length;
  await bridge.poll(0);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1)!.text, '진행 현황');
  assert.equal(answers.length, 2);
  await bridge.send('조용히', undefined, true);
  assert.equal(sent.at(-1)!.disable_notification, true);
});
