import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cleanCommitMessage, commitFiles, commitMessageProblems, commitRules, gitInfo, isSecretPath, pushBranch, validateConfig } from '#project';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester'); git(dir, 'config', 'user.email', 't@example.test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

test('commit rules: built-in rules by language, then the project\'s own; config validates the commit block', () => {
  assert.match(commitRules({}, 'ko')[0]!, /한국어/);
  assert.equal(commitRules({ commit: { rules: ['feat: 접두어를 씁니다'] } }, 'ko').at(-1), 'feat: 접두어를 씁니다');
  assert.match(commitRules({ commit: { language: 'en' } }, 'ko')[0]!, /English/);
  assert.equal(validateConfig({ commit: { language: 'ko', rules: ['x'], push: false } }).ok, true);
  const bad = validateConfig({ commit: { language: 'jp', push: 'yes', style: 1 } });
  assert.equal(bad.ok, false);
});

test('messages: attribution lines are removed, tool names and non-Korean subjects are refused', () => {
  assert.equal(cleanCommitMessage('정산 요청 추가\n\n본문\n\nCo-Authored-By: Claude <x>\n🤖 Generated with Codex'), '정산 요청 추가\n\n본문');
  assert.deepEqual(commitMessageProblems('정산 요청 화면 연결', 'ko'), []);
  assert.deepEqual(commitMessageProblems('CLAUDE.md 규칙 정리', 'ko'), []);
  assert.match(commitMessageProblems('Codex로 정산 구현', 'ko').join(), /도구나 모델 이름/);
  assert.match(commitMessageProblems('Add settlement requests', 'ko').join(), /한국어/);
  assert.deepEqual(commitMessageProblems('Add settlement requests', 'en'), []);
  assert.match(commitMessageProblems('', 'ko').join(), /비어/);
});

test('secrets are recognised; .env.example is not a secret', () => {
  for (const file of ['.env', '.env.local', 'android/app/debug.keystore', 'android/app/google-services.json', 'keys/server.pem']) assert.equal(isSecretPath(file), true, file);
  for (const file of ['.env.example', 'src/env.ts', 'docs/keystore.md']) assert.equal(isSecretPath(file), false, file);
});

test('gitInfo lists changes; commitFiles commits only the chosen files, never secrets; push without a remote fails cleanly', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
  fs.mkdirSync(path.join(dir, 'docs')); fs.writeFileSync(path.join(dir, 'docs', '설정.md'), '# 설정\n');
  fs.writeFileSync(path.join(dir, '.env'), 'KEY=secret\n');
  fs.mkdirSync(path.join(dir, '.agent-desk')); fs.writeFileSync(path.join(dir, '.agent-desk', 'todo.json'), '{}');
  const info = gitInfo(dir);
  assert.equal(info.branch, 'main');
  assert.deepEqual(info.files.map(file => [file.path, file.untracked, file.secret, file.harness]).sort(), [['.agent-desk/todo.json', true, false, true], ['.env', true, true, false], ['a.txt', false, false, false], ['docs/설정.md', true, false, false]]);
  assert.match(commitFiles(dir, ['a.txt', '.env'], '설정 정리').output, /secrets/);
  const done = commitFiles(dir, ['a.txt', 'docs/설정.md'], '설정 문서 추가\n\n집 PC 설정 순서를 적었습니다');
  assert.equal(done.ok, true, done.output);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), '설정 문서 추가\n');
  assert.deepEqual(gitInfo(dir).files.map(file => file.path).sort(), ['.agent-desk/todo.json', '.env']);
  assert.equal(commitFiles(dir, ['nope.txt'], '없는 파일').ok, false);
  assert.equal(gitInfo(fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'))).repo, false);
  assert.equal(pushBranch(dir).ok, false);
});

test('diffStat summarises tracked changes and names new files; lastCommitTime reads the last commit', async () => {
  const { diffStat, lastCommitTime } = await import('#project');
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\nb\n');
  fs.writeFileSync(path.join(dir, 'new.md'), 'x');
  fs.writeFileSync(path.join(dir, '.env'), 'K=1');
  const stat = diffStat(dir, ['a.txt', 'new.md', '.env']);
  assert.match(stat, /a\.txt \| 1 \+/);
  assert.match(stat, / new\.md \(new\)/);
  assert.doesNotMatch(stat, /\.env/);
  assert.match(lastCommitTime(dir) ?? '', /^\d{4}-\d{2}-\d{2}T/);
});
