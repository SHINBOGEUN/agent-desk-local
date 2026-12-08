import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../src/index.ts';
import { RemoteAccess, cookieValue, remoteHostOk, tailscaleAddress } from '../src/remote.ts';
import { FakeRuntime } from '#runtime-fake';
import { detectPreview, urlsInOutput } from '#project';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'remote-'));

function call(address: string, port: number, method: string, url: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request({ host: address, port, method, path: url, headers: { ...(payload ? { 'Content-Type': 'application/json' } : {}), ...opts.headers } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('tailscaleAddress picks a 100.64.0.0/10 address, the Tailscale adapter first', () => {
  const entry = (address: string) => ({ address, family: 'IPv4' as const, internal: false, netmask: '', mac: '', cidr: null });
  assert.equal(tailscaleAddress({ Ethernet: [entry('192.168.0.5')], 'Tailscale': [entry('100.101.7.8')], Other: [entry('100.70.0.1')] }), '100.101.7.8');
  assert.equal(tailscaleAddress({ Ethernet: [entry('192.168.0.5'), entry('100.128.0.1')] }), null);
  assert.equal(remoteHostOk('100.1.2.3:4317', '100.1.2.3', 4317), true);
  assert.equal(remoteHostOk('desk.tail1234.ts.net:4317', '100.1.2.3', 4317), true);
  assert.equal(remoteHostOk('evil.example.com:4317', '100.1.2.3', 4317), false);
  assert.equal(remoteHostOk('100.1.2.3:80', '100.1.2.3', 4317), false);
  assert.equal(cookieValue('a=1; ad_device=xyz%3D', 'ad_device'), 'xyz=');
});

test('pairing: one code, five wrong tries close it, the device token is kept only as a hash', () => {
  let saved = { enabled: true, devices: [] as { id: string; name: string; tokenHash: string; createdAt: string; lastSeen?: string }[] };
  const access = new RemoteAccess({ load: () => structuredClone(saved), save: next => { saved = structuredClone(next); } });
  assert.equal(access.pair('ABCD', 'x').ok, false);
  const { code } = access.newCode();
  for (let i = 0; i < 4; i++) assert.deepEqual(access.pair('WRONGWRO', 'x'), { ok: false, error: 'wrong code' });
  assert.match((access.pair('WRONGWRO', 'x') as { error: string }).error, /too many/);
  assert.equal(access.pair(code, 'x').ok, false, 'the code is gone after five wrong tries');
  const second = access.newCode();
  const paired = access.pair(second.code.toLowerCase().replace(/(.{4})/, '$1-'), '내 폰');
  assert.ok(paired.ok);
  assert.equal(saved.devices.length, 1);
  assert.ok(!JSON.stringify(saved).includes(paired.token));
  assert.equal(access.device(`ad_device=${paired.token}`)?.name, '내 폰');
  assert.equal(access.device('ad_device=nope'), null);
  assert.equal(access.pair(second.code, 'again').ok, false, 'a code works once');
});

test('the phone listener: shell only until paired, then the API, never the PC-only parts', async () => {
  const home = tmp();
  const server = createServer({ env: { AGENT_DESK_HOME: home }, platform: 'linux', createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, pollMs: 30, remoteAddress: () => '127.0.0.2', remotePort: 0 });
  const { port, token } = await server.listen();
  try {
    const local = (method: string, url: string, body?: unknown) => call('127.0.0.1', port, method, url, { ...(body !== undefined ? { body } : {}), headers: { 'X-Agent-Desk-Token': token } });
    let view = JSON.parse((await local('GET', '/api/remote')).body) as { enabled: boolean; url: string | null; tailscale: string };
    assert.deepEqual([view.enabled, view.url, view.tailscale], [false, null, '127.0.0.2']);
    view = JSON.parse((await local('POST', '/api/remote', { enable: true })).body);
    assert.match(view.url ?? '', /^http:\/\/127\.0\.0\.2:\d+$/);
    const phonePort = Number(view.url!.split(':').pop());
    const phone = (method: string, url: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) => call('127.0.0.2', phonePort, method, url, opts);
    assert.equal((await phone('GET', '/api/state')).status, 401);
    assert.equal((await phone('GET', '/api/state', { headers: { Host: 'evil.example.com:80' } })).status, 403);
    assert.equal((await phone('POST', '/api/remote/pair', { body: { code: 'AAAAAAAA', name: 'p' } })).status, 403, 'no code open yet');
    const { pairing } = JSON.parse((await local('POST', '/api/remote', { newCode: true })).body) as { pairing: { code: string } };
    const paired = await phone('POST', '/api/remote/pair', { body: { code: pairing.code, name: '갤럭시' } });
    assert.equal(paired.status, 200);
    const cookie = String(paired.headers['set-cookie']).split(';')[0]!;
    assert.match(String(paired.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    const state = JSON.parse((await phone('GET', '/api/state', { headers: { Cookie: cookie } })).body) as { csrf: string; remote: { device: string } };
    assert.equal(state.remote.device, '갤럭시');
    assert.equal((await phone('GET', '/api/runs', { headers: { Cookie: cookie } })).status, 200);
    for (const blocked of ['/api/fs?path=C:/', '/api/telegram', '/api/remote']) assert.equal((await phone('GET', blocked, { headers: { Cookie: cookie } })).status, 403, blocked);
    assert.equal((await phone('POST', '/api/runs', { headers: { Cookie: cookie }, body: { project: 'x', request: 'y' } })).status, 403, 'POST still needs the CSRF token');
    assert.equal((await phone('GET', '/api/state', { headers: { Cookie: cookie, Origin: 'http://evil.example.com' } })).status, 403);
    // the PC removes the device: its cookie stops working; turning it off closes the listener
    const devices = (JSON.parse((await local('GET', '/api/remote')).body) as { devices: { id: string }[] }).devices;
    await local('POST', '/api/remote', { remove: devices[0]!.id });
    assert.equal((await phone('GET', '/api/state', { headers: { Cookie: cookie } })).status, 401);
    view = JSON.parse((await local('POST', '/api/remote', { enable: false })).body);
    assert.equal(view.url, null);
    await assert.rejects(phone('GET', '/api/state'));
  } finally { await server.close(); }
});

test('preview: config first, then what package.json says; addresses read from the output', () => {
  const project = tmp();
  assert.equal(detectPreview(project), null);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '7' } }));
  assert.deepEqual(detectPreview(project), { command: 'npm run dev', kind: 'web', url: 'http://localhost:5173', source: 'package.json (vite)' });
  assert.equal(detectPreview(project, '100.1.2.3')!.command, 'npm run dev -- --host 0.0.0.0');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { expo: '54' } }));
  assert.deepEqual(detectPreview(project, '100.1.2.3'), { command: 'npx expo start', kind: 'expo', source: 'package.json (expo)', url: 'exp://100.1.2.3:8081', env: { REACT_NATIVE_PACKAGER_HOSTNAME: '100.1.2.3' } });
  assert.equal(detectPreview(project)!.url, undefined, 'no phone address, no exp:// guess');
  fs.mkdirSync(path.join(project, '.agent-desk'));
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ preview: { command: 'make run', url: 'http://localhost:9000' } }));
  assert.deepEqual(detectPreview(project), { command: 'make run', kind: 'script', source: 'config.preview', url: 'http://localhost:9000' });
  assert.deepEqual(urlsInOutput('\x1b[32m➜\x1b[0m  Local:   http://localhost:5173/\n  Network: http://100.1.2.3:5173/.\nMetro waiting on exp://100.1.2.3:8081\nsee https://docs.expo.dev/x'), ['http://localhost:5173/', 'http://100.1.2.3:5173/', 'exp://100.1.2.3:8081']);
});

test('preview over HTTP: starts the configured command, shows what it printed, stops it', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.agent-desk'));
  fs.writeFileSync(path.join(project, '.agent-desk', 'config.json'), JSON.stringify({ preview: { command: `node -e "console.log('ready at http://localhost:7777/'); setInterval(() => {}, 1000)"` } }));
  const server = createServer({ env: { ...process.env, AGENT_DESK_HOME: tmp() }, platform: process.platform, createRuntime: () => new FakeRuntime({ scripts: {} }), port: 0, pollMs: 30 });
  const { port, token } = await server.listen();
  const local = (method: string, url: string, body?: unknown) => call('127.0.0.1', port, method, url, { ...(body !== undefined ? { body } : {}), headers: { 'X-Agent-Desk-Token': token } });
  try {
    type View = { plan: { command: string } | null; state: { status: string; urls: string[]; log: string[] }; phoneUrls: string[] };
    const idle = JSON.parse((await local('GET', `/api/preview?path=${encodeURIComponent(project)}`)).body) as View;
    assert.equal(idle.state.status, 'idle');
    assert.match(idle.plan!.command, /^node -e/);
    await local('POST', '/api/preview', { project, action: 'start' });
    let view = idle;
    for (let i = 0; i < 100 && !view.state.urls.length; i++) { await new Promise(r => setTimeout(r, 50)); view = JSON.parse((await local('GET', `/api/preview?path=${encodeURIComponent(project)}`)).body) as View; }
    assert.equal(view.state.status, 'running');
    assert.deepEqual(view.state.urls, ['http://localhost:7777/']);
    assert.deepEqual(view.phoneUrls, ['http://localhost:7777/'], 'no phone address while phone access is off');
    view = JSON.parse((await local('POST', '/api/preview', { project, action: 'stop' })).body) as View;
    assert.equal(view.state.status, 'exited');
    // the port: saved in config.json, used by the plan; the dashboard's own port is refused
    const pkgProject = tmp();
    fs.writeFileSync(path.join(pkgProject, 'package.json'), JSON.stringify({ dependencies: { expo: '57' } }));
    const ported = JSON.parse((await local('POST', '/api/preview', { project: pkgProject, action: 'port', port: 8095 })).body) as { plan: { command: string }; port: number; portChosen: number };
    assert.deepEqual([ported.plan.command, ported.port, ported.portChosen], ['npx expo start --port 8095', 8095, 8095]);
    assert.equal((JSON.parse(fs.readFileSync(path.join(pkgProject, '.agent-desk', 'config.json'), 'utf8')) as { preview: { port: number } }).preview.port, 8095);
    assert.equal((await local('POST', '/api/preview', { project: pkgProject, action: 'port', port: port })).status, 422);
    assert.equal((await local('POST', '/api/preview', { project: pkgProject, action: 'port', port: 80 })).status, 422);
    const reset = JSON.parse((await local('POST', '/api/preview', { project: pkgProject, action: 'port', port: null })).body) as { plan: { command: string }; port: number; portChosen: number | null };
    assert.deepEqual([reset.plan.command, reset.port, reset.portChosen], ['npx expo start', 8081, null]);
    const empty = tmp();
    assert.equal((await local('POST', '/api/preview', { project: empty, action: 'start' })).status, 422);
  } finally { await server.close(); }
});
