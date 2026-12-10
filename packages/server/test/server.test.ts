import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeRuntime } from '#runtime-fake';
import type { FakeScript } from '#runtime-fake';
import { createServer, isBenchWorkspace } from '../src/index.ts';
import { RunStore } from '#store';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
const script = (...turns: FakeScript['turns']): FakeScript => ({ turns });
const answerReport = { workflow: 'answer', requirements: [], reason: 'plain question', answer: 'It listens on 3000.', sources: ['https://nodejs.org/api/http.html'] };

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }
function call(port: number, method: string, url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(payload ? { 'Content-Type': 'application/json' } : {}), ...(opts.token ? { 'X-Agent-Desk-Token': opts.token } : {}), ...opts.headers } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
const waitFor = async (check: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('timed out');
};

async function start(runtime: FakeRuntime) {
  const home = tmp();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => runtime, port: 0, pollMs: 30 });
  const { port, token } = await server.listen();
  return { server, port, token, home };
}

test('security: headers, Host and Origin checks, CSRF token required for POST', async () => {
  const { server, port, token } = await start(new FakeRuntime({ scripts: {} }));
  try {
    const health = await call(port, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['referrer-policy'], 'no-referrer');
    assert.match(String(health.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.equal((await call(port, 'GET', '/api/health', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await call(port, 'GET', '/api/health', { headers: { Origin: 'http://evil.example' } })).status, 403);
    assert.equal((await call(port, 'POST', '/api/runs', { body: { project: '/x', request: 'hi' } })).status, 403);
    assert.equal((await call(port, 'POST', '/api/runs', { token: 'wrong', body: { project: '/x', request: 'hi' } })).status, 403);
    const state = JSON.parse((await call(port, 'GET', '/api/state')).body) as { csrf: string };
    assert.equal(typeof (JSON.parse((await call(port, 'GET', '/api/state')).body) as { installed?: { codex: boolean } }).installed?.codex, 'boolean');
    assert.equal(state.csrf, token);
  } finally { await server.close(); }
});

test('starts a run, streams its events over SSE, and lists it', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }])], builder: [] } }));
  try {
    const started = await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake' } });
    assert.equal(started.status, 202);
    const { runId } = JSON.parse(started.body) as { runId: number };
    const stream = await call(port, 'GET', `/api/runs/${runId}/events`);
    assert.equal(stream.status, 200);
    assert.match(String(stream.headers['content-type']), /text\/event-stream/);
    assert.match(stream.body, /event: run-event/);
    assert.match(stream.body, /event: done\ndata: {"status":"completed"}/);
    const detail = JSON.parse((await call(port, 'GET', `/api/runs/${runId}`)).body) as { run: { status: string } };
    assert.equal(detail.run.status, 'completed');
    const list = JSON.parse((await call(port, 'GET', `/api/runs?project=${encodeURIComponent(project)}`)).body) as { runs: unknown[] };
    assert.equal(list.runs.length, 1);
    const after = await call(port, 'GET', `/api/runs/${runId}/events?afterSeq=999999`);
    assert.doesNotMatch(after.body, /event: run-event/);
  } finally { await server.close(); }
});

test('bad start requests are rejected; a second run while one is active gets 409', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ ask: { question: 'Which database?', options: ['sqlite', 'pg'] } }])], builder: [] } }));
  try {
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project: 'relative', request: 'x' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: '  ' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'x', review: 'sometimes' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'x', language: 'fr' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'x', mode: 'gpt+claude' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project: path.join(project, 'missing'), request: 'x', runtime: 'fake' } })).status, 400);
    const started = await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Add storage', runtime: 'fake' } });
    assert.equal(started.status, 202);
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'again', runtime: 'fake' } })).status, 409);
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/state')).body) as { active: { pending: unknown } | null }).active?.pending != null);
    const state = JSON.parse((await call(port, 'GET', '/api/state')).body) as { active: { pending: { question: string; options: string[] } } };
    assert.equal(state.active.pending.question, 'Which database?');
    assert.deepEqual(state.active.pending.options, ['sqlite', 'pg']);
    assert.equal((await call(port, 'POST', '/api/runs/active/answer', { token, body: { answer: 3 } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/runs/active/cancel', { token, body: {} })).status, 202);
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/state')).body) as { active: unknown }).active === null);
    assert.equal((await call(port, 'POST', '/api/runs/active/cancel', { token, body: {} })).status, 409);
  } finally { await server.close(); }
});

test('a manual run question also goes to Telegram; a tapped number answers it; the end is reported', async () => {
  const project = tmp();
  const runtime = new FakeRuntime({ scripts: { lead: [script([{ ask: { question: 'Which database?', options: ['sqlite', 'pg'] } }, { report: answerReport }])], builder: [] } });
  const sent: { text: string; reply_markup?: { inline_keyboard: { callback_data: string }[][] } }[] = [];
  const updates: unknown[][] = [];
  const home = tmp();
  fs.writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ telegram: { token: '1:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chatId: 5 } }));
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => runtime, port: 0, pollMs: 30,
    telegramFetch: async (url, init) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (url.endsWith('/sendMessage')) sent.push(body);
      if (url.endsWith('/getUpdates')) { await new Promise(resolve => setTimeout(resolve, 20)); return { ok: true, json: async () => ({ ok: true, result: updates.shift() ?? [] }) }; }
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    } });
  const { port, token } = await server.listen();
  try {
    const { runId } = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Add storage', runtime: 'fake', language: 'ko' } })).body) as { runId: number };
    await waitFor(async () => sent.some(message => /팀이 답을 기다립니다/.test(message.text)));
    const asked = sent.find(message => /팀이 답을 기다립니다/.test(message.text))!;
    assert.match(asked.text, new RegExp(`실행 #${runId}[\\s\\S]*Which database\\?\\n\\n1\\. sqlite\\n2\\. pg`));
    const data = asked.reply_markup!.inline_keyboard[0]![1]!.callback_data;
    updates.push([{ update_id: 1, callback_query: { id: 'c', data, message: { chat: { id: 5 } } } }]);
    await waitFor(async () => (JSON.parse((await call(port, 'GET', `/api/runs/${runId}`)).body) as { run: { status: string } }).run.status === 'completed');
    assert.ok(sent.some(message => /2번\(pg\)으로 답했습니다/.test(message.text)));
    await waitFor(async () => sent.some(message => new RegExp(`✅ Agent Desk · .* · 완료 \\(실행 #${runId}\\)\\nAdd storage`).test(message.text)));
  } finally { await server.close(); }
});

test('Telegram as a chat: a message becomes a request to the last project after "1. 보내기"', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
  const runtime = new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }]), script([{ report: answerReport }])], builder: [] } });
  const sent: { text: string; reply_markup?: { inline_keyboard: { callback_data: string }[][] } }[] = [];
  const updates: unknown[][] = [];
  const home = tmp();
  fs.writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ telegram: { token: '1:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chatId: 5 } }));
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => runtime, port: 0, pollMs: 30,
    telegramFetch: async (url, init) => {
      const body = JSON.parse(init?.body ?? '{}');
      if (url.endsWith('/sendMessage')) sent.push(body);
      if (url.endsWith('/getUpdates')) { await new Promise(resolve => setTimeout(resolve, 20)); return { ok: true, json: async () => ({ ok: true, result: updates.shift() ?? [] }) }; }
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    } });
  const { port, token } = await server.listen();
  try {
    const { runId: first } = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'first', runtime: 'fake' } })).body) as { runId: number };
    await waitFor(async () => (JSON.parse((await call(port, 'GET', `/api/runs/${first}`)).body) as { run: { status: string } }).run.status !== 'running');
    updates.push([{ update_id: 1, message: { chat: { id: 5 }, text: '로그인 화면 문구 고쳐줘' } }]);
    await waitFor(async () => sent.some(message => /이 요청으로 실행할까요\?\n\n로그인 화면 문구 고쳐줘\n\n1\. 보내기\n2\. 취소/.test(message.text)));
    const draft = sent.find(message => /이 요청으로 실행할까요/.test(message.text))!;
    updates.push([{ update_id: 2, callback_query: { id: 'c', data: draft.reply_markup!.inline_keyboard[0]![0]!.callback_data, message: { chat: { id: 5 } } } }]);
    await waitFor(async () => sent.some(message => new RegExp(`실행 #${first + 1}을 시작했습니다`).test(message.text)));
    await waitFor(async () => sent.some(message => new RegExp(`· 완료 \\(실행 #${first + 1}\\)\\n로그인 화면 문구 고쳐줘`).test(message.text)));
    const runs = JSON.parse((await call(port, 'GET', `/api/runs?project=${encodeURIComponent(project)}`)).body) as { runs: { request: string }[] };
    assert.equal(runs.runs[0]!.request, '로그인 화면 문구 고쳐줘');
  } finally { await server.close(); }
});

test('hand checks and project documents over HTTP', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(project, 'docs', 'USER_MANUAL.md'), '# 매뉴얼');
  const { server, port, token } = await start(new FakeRuntime({ scripts: {} }));
  try {
    const added = JSON.parse((await call(port, 'POST', '/api/project/checks', { token, body: { project, op: 'add', text: '폰에서 로그인 확인' } })).body) as { items: { id: string; status: string }[] };
    assert.deepEqual(added.items.map(item => [item.id, item.status]), [['C1', 'open']]);
    const failed = JSON.parse((await call(port, 'POST', '/api/project/checks', { token, body: { project, op: 'edit', id: 'C1', status: 'fail', note: '버튼이 안 눌림' } })).body) as { items: { status: string; note: string }[] };
    assert.deepEqual([failed.items[0]!.status, failed.items[0]!.note], ['fail', '버튼이 안 눌림']);
    assert.equal((await call(port, 'POST', '/api/project/checks', { token, body: { project, op: 'edit', id: 'C1', status: 'maybe' } })).status, 422);
    assert.equal((await call(port, 'POST', '/api/project/checks', { token, body: { project, op: 'nope' } })).status, 400);
    const imported = JSON.parse((await call(port, 'POST', '/api/project/checks', { token, body: { project, op: 'import' } })).body) as { added: number };
    assert.equal(imported.added, 0);
    const list = JSON.parse((await call(port, 'GET', `/api/project/checks?path=${encodeURIComponent(project)}`)).body) as { items: unknown[] };
    assert.equal(list.items.length, 1);
    const docs = JSON.parse((await call(port, 'GET', `/api/project/docs?path=${encodeURIComponent(project)}`)).body) as { files: { path: string }[] };
    assert.deepEqual(docs.files.map(file => file.path), ['docs/USER_MANUAL.md']);
    const doc = JSON.parse((await call(port, 'GET', `/api/project/doc?path=${encodeURIComponent(project)}&file=docs/USER_MANUAL.md`)).body) as { text: string };
    assert.equal(doc.text, '# 매뉴얼');
    assert.equal((await call(port, 'GET', `/api/project/doc?path=${encodeURIComponent(project)}&file=${encodeURIComponent('../x.md')}`)).status, 404);
  } finally { await server.close(); }
});

test('a run left "running" by a stopped dashboard is marked interrupted when the dashboard starts', async () => {
  const home = tmp();
  const project = tmp();
  const store = new RunStore(path.join(home, 'agent-desk.db'));
  const stuck = store.startRun(project, 'was waiting for a plan answer');
  store.close();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, pollMs: 30 });
  const { port } = await server.listen();
  try {
    const detail = JSON.parse((await call(port, 'GET', `/api/runs/${stuck}`)).body) as { run: { status: string; reason: string } };
    assert.equal(detail.run.status, 'interrupted');
    assert.match(detail.run.reason, /stopped while this run was in progress/);
  } finally { await server.close(); }
});

test('an answered question lets the run continue', async () => {
  const project = tmp();
  const runtime = new FakeRuntime({ scripts: { lead: [script([{ ask: { question: 'Which port?' } }, { report: answerReport }])], builder: [] } });
  const { server, port, token } = await start(runtime);
  try {
    const { runId } = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake' } })).body) as { runId: number };
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/state')).body) as { active: { pending: unknown } | null }).active?.pending != null);
    assert.equal((await call(port, 'POST', '/api/runs/active/answer', { token, body: { answer: '3000' } })).status, 200);
    const stream = await call(port, 'GET', `/api/runs/${runId}/events`);
    assert.match(stream.body, /event: done/);
    assert.deepEqual(runtime.turns.flatMap(turn => turn.answers), ['3000']);
  } finally { await server.close(); }
});

test('unknown runs and routes are 404, project info reports config problems and memory', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'));
  fs.writeFileSync(path.join(project, '.agent-desk', 'memory.md'), '- tests use node:test\n');
  const { server, port } = await start(new FakeRuntime({ scripts: {} }));
  try {
    assert.equal((await call(port, 'GET', '/api/runs/99')).status, 404);
    assert.equal((await call(port, 'GET', '/api/runs/99/events')).status, 404);
    assert.equal((await call(port, 'GET', '/api/nothing')).status, 404);
    assert.equal((await call(port, 'GET', '/api/project?path=relative')).status, 400);
    const info = JSON.parse((await call(port, 'GET', `/api/project?path=${encodeURIComponent(project)}`)).body) as { memory: string[]; errors: string[] };
    assert.deepEqual(info.memory, ['tests use node:test']);
    assert.ok(Array.isArray(info.errors));
  } finally { await server.close(); }
});

test('serves the built dashboard: shell for app routes, assets by type, no path traversal, API untouched', async () => {
  const dist = tmp();
  fs.mkdirSync(path.join(dist, 'assets'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>desk</title>');
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(path.dirname(dist), 'secret.txt'), 'nope');
  const home = tmp();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, staticDir: dist });
  const { port } = await server.listen();
  try {
    const root = await call(port, 'GET', '/');
    assert.equal(root.status, 200);
    assert.match(String(root.headers['content-type']), /text\/html/);
    assert.match(root.body, /<title>desk<\/title>/);
    assert.match(String(root.headers['content-security-policy']), /script-src 'self'/);
    assert.match((await call(port, 'GET', '/runs/12')).body, /<title>desk<\/title>/);
    const asset = await call(port, 'GET', '/assets/app.js');
    assert.match(String(asset.headers['content-type']), /javascript/);
    assert.equal((await call(port, 'GET', '/assets/missing.js')).status, 404);
    assert.equal((await call(port, 'GET', '/..%2fsecret.txt')).status, 404);
    assert.equal((await call(port, 'GET', '/%2e%2e/secret.txt')).status, 404);
    assert.equal((await call(port, 'GET', '/api/nothing')).status, 404);
    assert.equal((await call(port, 'GET', '/api/health')).status, 200);
  } finally { await server.close(); }
  const bare = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0 });
  const started = await bare.listen();
  try { assert.equal((await call(started.port, 'GET', '/')).status, 404); } finally { await bare.close(); }
});

test('folder picker lists only subfolders, hides dot folders, rejects relative paths', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'app'));
  fs.writeFileSync(path.join(root, 'app', 'package.json'), '{}');
  fs.mkdirSync(path.join(root, 'plain'));
  fs.mkdirSync(path.join(root, '.hidden'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  const { server, port } = await start(new FakeRuntime({ scripts: {} }));
  try {
    const listed = JSON.parse((await call(port, 'GET', `/api/fs?path=${encodeURIComponent(root)}`)).body) as { entries: { name: string; isProject: boolean }[]; parent: string };
    assert.deepEqual(listed.entries.map(entry => [entry.name, entry.isProject]), [['app', true], ['plain', false]]);
    assert.equal(listed.parent, path.dirname(root));
    assert.equal((await call(port, 'GET', '/api/fs?path=relative')).status, 400);
    assert.equal((await call(port, 'GET', `/api/fs?path=${encodeURIComponent(path.join(root, 'missing'))}`)).status, 400);
    const roots = JSON.parse((await call(port, 'GET', '/api/fs')).body) as { entries: unknown[] };
    assert.ok(roots.entries.length >= 1);
  } finally { await server.close(); }
});

test('pick-folder needs the token and returns the chosen folder or a cancel', async () => {
  const chosen = tmp();
  let answer: { supported: boolean; path?: string | null } = { supported: true, path: chosen };
  const server = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, pickFolder: async () => answer as never });
  const { port, token } = await server.listen();
  try {
    assert.equal((await call(port, 'POST', '/api/pick-folder', { body: {} })).status, 403);
    assert.deepEqual(JSON.parse((await call(port, 'POST', '/api/pick-folder', { token, body: {} })).body), { supported: true, path: chosen });
    answer = { supported: true, path: null };
    assert.deepEqual(JSON.parse((await call(port, 'POST', '/api/pick-folder', { token, body: {} })).body), { supported: true, path: null });
    answer = { supported: false };
    assert.deepEqual(JSON.parse((await call(port, 'POST', '/api/pick-folder', { token, body: {} })).body), { supported: false });
  } finally { await server.close(); }
});

test('usage endpoint reports the Codex window, and says why when it cannot', async () => {
  const ok = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, readRateLimits: async () => ({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 2000000000 } } }) });
  const { port } = await ok.listen();
  try {
    const answer = JSON.parse((await call(port, 'GET', '/api/usage')).body) as { limits: { windows: { usedPercent: number }[] } | null };
    assert.equal(answer.limits?.windows[0]?.usedPercent, 40);
  } finally { await ok.close(); }
  const broken = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, readRateLimits: async () => { throw new Error('offline'); } });
  const second = await broken.listen();
  try {
    const answer = JSON.parse((await call(second.port, 'GET', '/api/usage')).body) as { limits: unknown; reason: string };
    assert.equal(answer.limits, null);
    assert.match(answer.reason, /offline/);
  } finally { await broken.close(); }
});

test('bench endpoint summarizes saved benchmark runs and skips environment failures', async () => {
  const runs = tmp();
  const label = path.join(runs, 'v2-x');
  fs.mkdirSync(label);
  const result = (taskId: string, success: boolean, tokens: number, extra: object = {}) => JSON.stringify({ taskId, claimedSuccess: true, grade: { success }, falseCompletion: !success, metrics: { usage: { totalTokens: tokens }, durationSec: 60, agentCount: 2 }, ...extra });
  fs.writeFileSync(path.join(label, 'T01-r1.json'), result('T01', true, 100));
  fs.writeFileSync(path.join(label, 'T01-r2.json'), result('T01', false, 300));
  fs.writeFileSync(path.join(label, 'T02-r1.json'), result('T02', true, 999, { cancelReason: 'blocked_on_approval' }));
  fs.writeFileSync(path.join(label, '_config.json'), JSON.stringify({ agents: [{ enabled: true }, { enabled: true }, { enabled: false }] }));
  const server = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, benchDir: runs });
  const { port } = await server.listen();
  try {
    const { summaries } = JSON.parse((await call(port, 'GET', '/api/bench')).body) as { summaries: { label: string; runs: number; excluded: number; successRate: number; meanTokens: number; enabledAgents: number; meanMinutes: number; perTask: Record<string, { success: number }> }[] };
    assert.equal(summaries.length, 1);
    const [summary] = summaries;
    assert.equal(summary!.runs, 2);
    assert.equal(summary!.excluded, 1);
    assert.equal(summary!.successRate, 0.5);
    assert.equal(summary!.meanTokens, 200);
    assert.equal(summary!.enabledAgents, 2);
    assert.equal(summary!.meanMinutes, 1);
    assert.equal(summary!.perTask.T01!.success, 1);
  } finally { await server.close(); }
  const empty = createServer({ env: { AGENT_DESK_HOME: tmp() }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0 });
  const second = await empty.listen();
  try { assert.deepEqual(JSON.parse((await call(second.port, 'GET', '/api/bench')).body), { summaries: [] }); } finally { await empty.close(); }
});

test('history delete forgets one project or every benchmark workspace, never the files', async () => {
  const root = tmp();
  const bench = path.join(root, 'agent-desk-bench', 'v2-x', 'T01-r1-2026');
  const mine = path.join(root, 'mine');
  fs.mkdirSync(bench, { recursive: true }); fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine, 'keep.txt'), 'x');
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }]), script([{ report: answerReport }])], builder: [] } }));
  try {
    for (const project of [bench, mine]) {
      const { runId } = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake' } })).body) as { runId: number };
      await call(port, 'GET', `/api/runs/${runId}/events`);
    }
    assert.equal((await call(port, 'POST', '/api/history/delete', { token, body: {} })).status, 400);
    const benchOnly = JSON.parse((await call(port, 'POST', '/api/history/delete', { token, body: { benchWorkspaces: true } })).body) as { deleted: number };
    assert.equal(benchOnly.deleted, 1);
    const left = JSON.parse((await call(port, 'GET', '/api/runs')).body) as { runs: { project: string }[] };
    assert.deepEqual(left.runs.map(run => run.project), [mine]);
    const one = JSON.parse((await call(port, 'POST', '/api/history/delete', { token, body: { project: mine } })).body) as { deleted: number };
    assert.equal(one.deleted, 1);
    assert.ok(fs.existsSync(path.join(mine, 'keep.txt')));
    assert.equal(isBenchWorkspace('C:\\Users\\me\\AppData\\Local\\Temp\\agent-desk-bench\\v1-13\\T01-r1-x'), true);
    assert.equal(isBenchWorkspace('D:\\work\\agent-desk-local'), false);
  } finally { await server.close(); }
});

test('runs carry images, record their settings, can be resumed; project files and memory are edited through the API', async () => {
  const project = tmp();
  const { server, port, token, home } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }]), script([{ report: answerReport }])], builder: [] } }));
  try {
    const png = `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`;
    assert.equal((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'x', runtime: 'fake', images: ['data:text/plain;base64,AAAA'] } })).status, 400);
    const first = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake', images: [png] } })).body) as { runId: number };
    await call(port, 'GET', `/api/runs/${first.runId}/events`);
    const detail = JSON.parse((await call(port, 'GET', `/api/runs/${first.runId}`)).body) as { settings: { images: number; runtimes: Record<string, string> } };
    assert.equal(detail.settings.images, 1);
    assert.equal(detail.settings.runtimes.builder, 'fake');
    assert.ok(fs.readdirSync(path.join(home, 'attachments')).length === 1);
    const second = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake', resumeOf: first.runId } })).body) as { runId: number };
    await call(port, 'GET', `/api/runs/${second.runId}/events`);
    const resumed = JSON.parse((await call(port, 'GET', `/api/runs/${second.runId}`)).body) as { settings: { resumeOf: number } };
    assert.equal(resumed.settings.resumeOf, first.runId);

    const files = JSON.parse((await call(port, 'GET', `/api/project/files?path=${encodeURIComponent(project)}`)).body) as { config: { exists: boolean }; roles: Record<string, { text: string }> };
    assert.equal(files.config.exists, false);
    const bad = await call(port, 'POST', '/api/project/files', { token, body: { project, kind: 'config', text: '{ "mode": 1 }' } });
    assert.equal(bad.status, 422);
    assert.match(JSON.parse(bad.body).error, /config\.mode/);
    assert.equal((await call(port, 'POST', '/api/project/files', { token, body: { project, kind: 'config', text: '{ "mode": "codex" }' } })).status, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.agent-desk', 'config.json'), 'utf8')).mode, 'codex');
    assert.equal((await call(port, 'POST', '/api/project/memory', { token, body: { project, fact: 'Port is 3000' } })).status, 200);
    assert.match(fs.readFileSync(path.join(project, '.agent-desk', 'memory.md'), 'utf8'), /Port is 3000/);
    const listed = JSON.parse((await call(port, 'GET', `/api/project/memory?path=${encodeURIComponent(project)}`)).body) as { facts: string[]; maxChars: number };
    assert.deepEqual(listed.facts, ['Port is 3000']);
    assert.equal(listed.maxChars, 2000);
    assert.equal((await call(port, 'POST', '/api/project/memory', { token, body: { project, facts: ['Port is 4000', 'Dates are YYYY-MM-DD'] } })).status, 200);
    assert.deepEqual(JSON.parse((await call(port, 'GET', `/api/project/memory?path=${encodeURIComponent(project)}`)).body).facts, ['Port is 4000', 'Dates are YYYY-MM-DD']);
    const refused = await call(port, 'POST', '/api/project/memory', { token, body: { project, facts: ['api_key = abc123'] } });
    assert.equal(refused.status, 422);
    assert.match(refused.body, /entry 1: this looks like a secret/);
    assert.equal((await call(port, 'POST', '/api/project/memory', { body: { project, facts: [] } })).status, 403);
    const init = JSON.parse((await call(port, 'POST', '/api/project/init', { token, body: { project } })).body) as { written: string[] };
    assert.ok(init.written.includes('.agent-desk/agents/builder.md'));
    const usage = JSON.parse((await call(port, 'GET', '/api/usage')).body) as { claude: { last5h: number } };
    assert.equal(usage.claude.last5h, 0);
  } finally { await server.close(); }
});

test('quality log: rate a finished run, read the summary, export CSV and JSON', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }]), script([{ report: answerReport }])], builder: [] } }));
  try {
    const ids: number[] = [];
    for (const request of ['Which port?', 'Which port, again?']) {
      const { runId } = JSON.parse((await call(port, 'POST', '/api/runs', { token, body: { project, request, runtime: 'fake' } })).body) as { runId: number };
      await call(port, 'GET', `/api/runs/${runId}/events`);
      ids.push(runId);
    }
    const [first, second] = ids as [number, number];
    assert.equal((await call(port, 'POST', '/api/feedback', { body: { runId: first, rating: 1 } })).status, 403);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: first, rating: 5 } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: first, rating: -1, cause: 'mood' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: first, rating: -1, cause: 'skill', target: '../x' } })).status, 400);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: 9999, rating: 1 } })).status, 404);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: first, rating: 1, note: 'good' } })).status, 200);
    const saved = JSON.parse((await call(port, 'POST', '/api/feedback', { token, body: { runId: second, rating: -1, cause: 'role', target: '.agent-desk/agents/lead.md', note: 'answered, "too long"' } })).body) as { feedback: { cause: string } };
    assert.equal(saved.feedback.cause, 'role');
    const detail = JSON.parse((await call(port, 'GET', `/api/runs/${second}`)).body) as { feedback: { rating: number } };
    assert.equal(detail.feedback.rating, -1);
    const quality = JSON.parse((await call(port, 'GET', `/api/quality?project=${encodeURIComponent(project)}`)).body) as { rows: { runId: number; rating: number }[]; summary: { rated: number; approval: number; byCause: Record<string, number>; targets: { target: string }[] } };
    assert.deepEqual(quality.rows.map(row => [row.runId, row.rating]), [[second, -1], [first, 1]]);
    assert.equal(quality.summary.approval, 0.5);
    assert.equal(quality.summary.byCause.role, 1);
    assert.deepEqual(quality.summary.targets.map(entry => entry.target), ['.agent-desk/agents/lead.md']);
    const csv = await call(port, 'GET', `/api/quality/export?project=${encodeURIComponent(project)}`);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.match(csv.body, /^﻿runId,startedAt,project/);
    assert.match(csv.body, /"answered, ""too long"""/);
    const json = JSON.parse((await call(port, 'GET', '/api/quality/export?format=json')).body) as { rows: unknown[]; summary: { rated: number } };
    assert.equal(json.rows.length, 2);
    assert.equal((await call(port, 'POST', '/api/feedback', { token, body: { runId: first, rating: 0 } })).status, 200);
    const after = JSON.parse((await call(port, 'GET', '/api/quality')).body) as { summary: { rated: number } };
    assert.equal(after.summary.rated, 1);
  } finally { await server.close(); }
});

test('models: the Codex list from the account, Claude aliases, defaults; a failure is reported, not cached', async () => {
  let calls = 0;
  const home = tmp();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, listCodexModels: async () => { calls++; if (calls === 1) throw new Error('codex offline'); return [{ id: 'gpt-a', label: 'GPT A', isDefault: true }, { id: 'gpt-b', label: 'GPT B', isDefault: false }]; } });
  const { port } = await server.listen();
  try {
    const failed = JSON.parse((await call(port, 'GET', '/api/models')).body) as { codex: { models: unknown[]; reason?: string; default: string | null }; claude: { models: { id: string }[] } };
    assert.deepEqual(failed.codex.models, []);
    assert.equal(failed.codex.reason, 'codex offline');
    assert.deepEqual(failed.claude.models.map(model => model.id), ['opus', 'sonnet', 'haiku']);
    const ok = JSON.parse((await call(port, 'GET', '/api/models')).body) as { codex: { models: { id: string }[]; default: string | null } };
    assert.deepEqual(ok.codex.models.map(model => model.id), ['gpt-a', 'gpt-b']);
    assert.equal(ok.codex.default, 'gpt-a');
    await call(port, 'GET', '/api/models');
    assert.equal(calls, 2);
  } finally { await server.close(); }
});

test('notes: list with graph, read with backlinks, write with conflict check, move, trash, approve', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: {} }));
  const enc = encodeURIComponent(project);
  try {
    const empty = JSON.parse((await call(port, 'GET', `/api/notes?path=${enc}`)).body) as { inProject: string; notes: { folder: string }[] };
    assert.equal(empty.inProject, '.agent-desk/notes');
    assert.deepEqual(empty.notes.filter(note => note.folder !== 'team'), []);
    assert.equal(empty.notes.filter(note => note.folder === 'team').length, 4);
    assert.equal((await call(port, 'POST', '/api/notes/write', { body: { project, path: 'specs/A.md', text: 'x' } })).status, 403);
    assert.equal((await call(port, 'POST', '/api/notes/write', { token, body: { project, path: 'specs/Login.md', text: '# Login\nSee [[Polite]] and [[src/app.mjs]]', create: true } })).status, 200);
    assert.equal((await call(port, 'POST', '/api/notes/write', { token, body: { project, path: 'decisions/Polite.md', text: 'Polite errors', create: true } })).status, 200);
    assert.equal((await call(port, 'POST', '/api/notes/write', { token, body: { project, path: '../escape.md', text: 'x' } })).status, 400);
    const listed = JSON.parse((await call(port, 'GET', `/api/notes?path=${enc}`)).body) as { notes: { path: string; folder: string }[]; graph: { nodes: { id: string }[]; edges: unknown[] } };
    assert.equal(listed.notes.filter(note => note.folder !== 'team').length, 2);
    assert.equal(listed.graph.edges.length, 2);
    const read = JSON.parse((await call(port, 'GET', `/api/notes/read?project=${enc}&path=${encodeURIComponent('decisions/Polite.md')}`)).body) as { text: string; mtimeMs: number; backlinks: string[] };
    assert.deepEqual(read.backlinks, ['specs/Login.md']);
    const file = path.join(project, '.agent-desk', 'notes', 'decisions', 'Polite.md');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.equal((await call(port, 'POST', '/api/notes/write', { token, body: { project, path: 'decisions/Polite.md', text: 'changed', expectedMtimeMs: read.mtimeMs } })).status, 409);
    assert.equal((await call(port, 'POST', '/api/notes/move', { token, body: { project, path: 'specs/Login.md', to: 'specs/Sign in.md' } })).status, 200);
    assert.equal((await call(port, 'POST', '/api/notes/trash', { token, body: { project, path: 'specs/Sign in.md' } })).status, 200);
    assert.equal((await call(port, 'POST', '/api/notes/write', { token, body: { project, path: 'inbox/Dates.md', text: '---\ntype: memory\nstatus: proposed\nfact: "Dates are YYYY-MM-DD"\n---\n# Dates', create: true } })).status, 200);
    const approved = JSON.parse((await call(port, 'POST', '/api/notes/approve', { token, body: { project, path: 'inbox/Dates.md' } })).body) as { decision: string };
    assert.equal(approved.decision, 'decisions/Dates.md');
    assert.match(fs.readFileSync(path.join(project, '.agent-desk', 'memory.md'), 'utf8'), /Dates are YYYY-MM-DD/);
    assert.equal((await call(port, 'POST', '/api/project/memory', { token, body: { project, fact: 'Port is 3000', runId: 1, lang: 'ko' } })).status, 200);
    assert.ok(fs.existsSync(path.join(project, '.agent-desk', 'notes', 'decisions', 'Port is 3000.md')));
    const imported = JSON.parse((await call(port, 'POST', '/api/notes/import', { token, body: { project, lang: 'ko' } })).body) as { runs: number; decisions: number };
    assert.equal(imported.decisions, 0);
  } finally { await server.close(); }
});

test('to-do list: add and edit items, a run started from an item marks it doing and then done, the plan note is written', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }])] } }));
  try {
    const added = await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: '포트 확인', request: 'Which port?' }] } });
    assert.equal(added.status, 200);
    assert.deepEqual((JSON.parse(added.body) as { items: { id: string }[] }).items.map(item => item.id), ['T1']);
    const started = await call(port, 'POST', '/api/runs', { token, body: { project, request: 'Which port?', runtime: 'fake', todoId: 'T1', language: 'ko' } });
    const { runId } = JSON.parse(started.body) as { runId: number };
    await waitFor(async () => (JSON.parse((await call(port, 'GET', `/api/project/todo?path=${encodeURIComponent(project)}`)).body) as { items: { status: string }[] }).items[0]!.status === 'done');
    const plan = JSON.parse((await call(port, 'GET', `/api/project/todo?path=${encodeURIComponent(project)}`)).body) as { items: { runs: number[] }[] };
    assert.deepEqual(plan.items[0]!.runs, [runId]);
    assert.match(fs.readFileSync(path.join(project, '.agent-desk', 'notes', 'specs', '개발 계획.md'), 'utf8'), /- \[x\] T1 포트 확인/);
    const edited = await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'edit', id: 'T1', status: 'todo' } });
    assert.equal((JSON.parse(edited.body) as { items: { status: string }[] }).items[0]!.status, 'todo');
    assert.equal((await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'edit', id: 'T9', status: 'done' } })).status, 422);
    assert.equal((await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'nope' } })).status, 400);
  } finally { await server.close(); }
});

test('commit endpoint: lists changes, refuses tool names in the message, commits the chosen files', async () => {
  const { execFileSync } = await import('node:child_process');
  const project = tmp();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'tester'); git('config', 'user.email', 't@example.test');
  fs.writeFileSync(path.join(project, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(project, 'a.txt'), 'b\n');
  const { server, port, token } = await start(new FakeRuntime({ scripts: {} }));
  try {
    const info = JSON.parse((await call(port, 'GET', `/api/project/git?path=${encodeURIComponent(project)}&lang=ko`)).body) as { branch: string; files: { path: string }[]; language: string };
    assert.equal(info.branch, 'main');
    assert.deepEqual(info.files.map(file => file.path), ['a.txt']);
    const refused = await call(port, 'POST', '/api/project/commit', { token, body: { project, files: ['a.txt'], message: 'Claude가 수정', push: false, lang: 'ko' } });
    assert.equal(refused.status, 422);
    const done = await call(port, 'POST', '/api/project/commit', { token, body: { project, files: ['a.txt'], message: '내용 수정\n\nCo-Authored-By: Codex <x>', push: false, lang: 'ko' } });
    assert.equal(done.status, 200, done.body);
    assert.equal(git('log', '-1', '--format=%B').trim(), '내용 수정');
  } finally { await server.close(); }
});

test('autopilot runs the open to-do items one after another and ends done; a plan question never waits for a person', async () => {
  const project = tmp();
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ report: answerReport }]), script([{ report: answerReport }])] } }));
  try {
    fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
    fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
    await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: '포트 확인', request: 'Which port?' }, { title: '다시 확인', request: 'Which port again?' }] } });
    const started = await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko', commit: false } });
    assert.equal(started.status, 200, started.body);
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { state: string } }).autopilot.state === 'done');
    const pilot = (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { log: { item: string; status: string; runId: number }[]; reason: string } }).autopilot;
    assert.deepEqual(pilot.log.map(row => [row.item, row.status]), [['T1', 'completed'], ['T2', 'completed']]);
    assert.match(pilot.reason, /모두 마쳤/);
    const todo = JSON.parse((await call(port, 'GET', `/api/project/todo?path=${encodeURIComponent(project)}`)).body) as { items: { status: string }[] };
    assert.deepEqual(todo.items.map(item => item.status), ['done', 'done']);
    assert.equal((await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko' } })).status, 400);
  } finally { await server.close(); }
});

test('autopilot until the end: a run that fails gets a memo and the next item still runs', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ fail: 'the model broke' }]), script([{ report: answerReport }])] } }));
  try {
    await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: 'A', request: 'a?' }, { title: 'B', request: 'b?' }, { title: 'C', request: 'c?' }] } });
    const started = await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko', commit: false, untilEnd: true, items: ['T1', 'T2'] } });
    assert.equal(started.status, 200, started.body);
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { state: string } }).autopilot.state === 'done');
    const pilot = (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { log: { item: string; status: string }[] } }).autopilot;
    assert.deepEqual(pilot.log.map(row => [row.item, row.status]), [['T1', 'failed'], ['T2', 'completed']]);
    const todo = JSON.parse((await call(port, 'GET', `/api/project/todo?path=${encodeURIComponent(project)}`)).body) as { items: { status: string; note?: string }[] };
    assert.deepEqual(todo.items.map(item => item.status), ['doing', 'done', 'todo']);
    assert.match(todo.items[0]!.note ?? '', /자동 진행 중 끝나지 않음 \(실패\)/);
  } finally { await server.close(); }
});

test('autopilot waits for a usage limit to reset instead of stopping, and can be stopped while waiting', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
  const { server, port, token } = await start(new FakeRuntime({ scripts: { lead: [script([{ fail: "You've hit your usage limit. [usageLimitExceeded]" }])] } }));
  try {
    await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: 'A', request: 'a?' }] } });
    await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko', commit: false } });
    await waitFor(async () => (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { state: string } }).autopilot.state === 'waiting');
    const waiting = (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: { resumeAt: string; resumeRun: { item: string } } }).autopilot;
    assert.equal(waiting.resumeRun.item, 'T1');
    assert.ok(Date.parse(waiting.resumeAt) > Date.now() + 20 * 60_000);
    const stopped = JSON.parse((await call(port, 'POST', '/api/autopilot/stop', { token, body: {} })).body) as { autopilot: { state: string } };
    assert.equal(stopped.autopilot.state, 'stopped');
  } finally { await server.close(); }
});

test('usage limit with Claude available: asks by number; "Claude now" resumes the same run at once', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
  const claude = path.join(tmp(), 'claude');
  fs.writeFileSync(claude, '');
  const runtime = new FakeRuntime({ scripts: { lead: [script([{ fail: "You've hit your usage limit. [usageLimitExceeded]" }]), script([{ report: answerReport }])] } });
  const sent: string[] = [];
  const home = tmp();
  fs.writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ telegram: { token: '1:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chatId: 5 } }));
  const server = createServer({ env: { AGENT_DESK_HOME: home, AGENT_DESK_CLAUDE: claude }, platform: 'linux', createRuntime: () => runtime, port: 0, pollMs: 30,
    readRateLimits: async () => ({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 } } }),
    telegramFetch: async (url, init) => { if (url.endsWith('/sendMessage')) sent.push(String((JSON.parse(init?.body ?? '{}') as { text: string }).text)); return { ok: true, json: async () => ({ ok: true, result: url.endsWith('/getUpdates') ? [] : {} }) }; } });
  const { port, token } = await server.listen();
  try {
    await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: 'A', request: 'a?' }] } });
    await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko', commit: false } });
    type Pilot = { state: string; questions: { id: string; answer?: number }[]; log: { item: string; status: string }[] };
    const pilot = async (): Promise<Pilot> => (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: Pilot }).autopilot;
    await waitFor(async () => (await pilot()).questions.length === 1);
    assert.equal((await pilot()).state, 'waiting');
    assert.ok(sent.some(text => /Codex 사용량이 다 되어 멈췄습니다[\s\S]*1\. Claude로 지금 이어서 하기\n2\. .*기다렸다가 Codex로 하기\n3\. 자동 진행 멈추기/.test(text)));
    const answered = JSON.parse((await call(port, 'POST', '/api/autopilot/answer', { token, body: { choice: 1 } })).body) as { reply: string };
    assert.match(answered.reply, /Claude로 이어서 합니다/);
    await waitFor(async () => (await pilot()).state === 'done');
    assert.deepEqual((await pilot()).log.map(row => [row.item, row.status]), [['T1', 'completed']]);
  } finally { await server.close(); }
});

test('supervisor: a run that did not complete is turned into a numbered question; the answer (dashboard or Telegram) runs the chosen action', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ runtimes: { primary: 'fake' } }));
  const ask = { decision: 'ask', reason: '제품 결정이 필요합니다', question: '정산 중 수정은 막을까요, 무효화할까요?', options: [{ label: '무효화 (추천)', action: 'retry', request: '무효화 규칙으로 고쳐줘' }, { label: '건너뛰기', action: 'skip' }] };
  const runtime = new FakeRuntime({ scripts: {
    lead: [script([{ fail: 'the model broke' }]), script([{ report: answerReport }]), script([{ report: answerReport }])],
    verifier: [script([{ report: ask }])],
  } });
  const sent: string[] = [];
  const home = tmp();
  fs.writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ telegram: { token: '1:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chatId: 5 } }));
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => runtime, port: 0, pollMs: 30,
    telegramFetch: async (url, init) => { if (url.endsWith('/sendMessage')) sent.push(String((JSON.parse(init?.body ?? '{}') as { text: string }).text)); return { ok: true, json: async () => ({ ok: true, result: url.endsWith('/getUpdates') ? [] : {} }) }; } });
  const { port, token } = await server.listen();
  try {
    await call(port, 'POST', '/api/project/todo', { token, body: { project, op: 'add', lang: 'ko', items: [{ title: '정산', request: 'a?' }, { title: '다음', request: 'b?' }] } });
    await call(port, 'POST', '/api/autopilot/start', { token, body: { project, lang: 'ko', commit: false } });
    type Pilot = { state: string; questions: { id: string; answer?: number }[]; log: { item: string; status: string }[] };
    const pilot = async (): Promise<Pilot> => (JSON.parse((await call(port, 'GET', '/api/autopilot')).body) as { autopilot: Pilot }).autopilot;
    await waitFor(async () => (await pilot()).state === 'done');
    const asked = await pilot();
    assert.equal(asked.questions.length, 1);
    assert.deepEqual(asked.log.map(row => [row.item, row.status]), [['T1', 'failed'], ['T2', 'completed']]);
    assert.ok(sent.some(text => /정산 중 수정은 막을까요, 무효화할까요\?\n\n1\. 무효화 \(추천\)\n2\. 건너뛰기/.test(text)));
    const answered = JSON.parse((await call(port, 'POST', '/api/autopilot/answer', { token, body: { choice: 1 } })).body) as { reply: string };
    assert.match(answered.reply, /1번\(무효화 \(추천\)\)으로 진행합니다/);
    await waitFor(async () => { const now = await pilot(); return now.state === 'done' && now.log.length === 3; });
    const after = await pilot();
    assert.deepEqual(after.log.map(row => [row.item, row.status]), [['T1', 'failed'], ['T2', 'completed'], ['T1', 'completed']]);
    assert.equal(after.questions[0]!.answer, 1);
    const todo = JSON.parse((await call(port, 'GET', `/api/project/todo?path=${encodeURIComponent(project)}`)).body) as { items: { status: string; note?: string }[] };
    assert.deepEqual(todo.items.map(item => item.status), ['done', 'done']);
    assert.match(todo.items[0]!.note ?? '', /질문: 정산 중 수정은[\s\S]*답: 1\. 무효화/);
    assert.ok(sent.some(text => /자동 진행 완료/.test(text)));
  } finally { await server.close(); }
});
