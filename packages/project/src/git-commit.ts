// Commit and push from the dashboard. The builder writes a commit message with its report, following the project's
// commit rules; the user picks the files, checks the message and presses the button. The harness never commits on
// its own, never commits secrets, and refuses messages that name an AI tool or carry attribution lines.

import { execFileSync } from 'node:child_process';
import type { ProjectConfig } from './config.ts';

export interface GitFile { path: string; code: string; untracked: boolean; secret: boolean; harness: boolean }
export interface GitInfo { repo: boolean; branch: string | null; upstream: string | null; ahead: number; behind: number; files: GitFile[] }
export interface GitStepResult { ok: boolean; output: string }

const RULES: Record<'en' | 'ko', string[]> = {
  ko: [
    '한국어로 씁니다. 코드 식별자, 파일 경로, 명령어만 원래대로 둡니다.',
    '첫 줄은 50자 안팎으로 무엇을 바꿨는지 요약하고 마침표를 붙이지 않습니다.',
    '필요하면 한 줄을 비우고 본문에 왜 바꿨는지와 주의할 점을 씁니다.',
    'AI, Codex, Claude 같은 도구나 모델 이름, 누가 작성했는지는 쓰지 않습니다. Co-Authored-By, Generated with 같은 줄도 넣지 않습니다.',
  ],
  en: [
    'Write in English. Keep code identifiers, file paths and commands as they are.',
    'The first line summarizes what changed in about 50 characters, without a final period.',
    'If needed, leave a blank line and explain why in the body.',
    'Never name an AI tool or model (Codex, Claude, ...) or who wrote it; no Co-Authored-By or "Generated with" lines.',
  ],
};

/** The commit rules for this project: the built-in ones for the language, then the project's own. */
export function commitRules(config: ProjectConfig, lang: 'en' | 'ko'): string[] {
  return [...RULES[config.commit?.language ?? lang], ...(config.commit?.rules ?? [])];
}

const TOOL_NAMES = /\b(codex|claude|chatgpt|openai|anthropic|copilot|gemini|gpt-?\d[\w.-]*)\b(?!\.md)/i;
const ATTRIBUTION = /co-authored-by|generated (with|by)|🤖|claude-session|made with|written by (ai|an ai)/i;

/** Lines that only credit a tool are removed; the rest of the message stays as written. */
export function cleanCommitMessage(message: string): string {
  return message.replace(/\r\n/g, '\n').split('\n').filter(line => !ATTRIBUTION.test(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** What is wrong with a message under the rules the harness enforces itself. */
export function commitMessageProblems(message: string, language: 'en' | 'ko'): string[] {
  const problems: string[] = [];
  const text = message.trim();
  const ko = language === 'ko';
  if (!text) return [ko ? '커밋 메시지가 비어 있습니다.' : 'The commit message is empty.'];
  const subject = text.split('\n')[0]!;
  if (ATTRIBUTION.test(text)) problems.push(ko ? '작성자나 도구를 밝히는 줄(Co-Authored-By, Generated with 등)은 넣을 수 없습니다.' : 'Attribution lines (Co-Authored-By, Generated with, ...) are not allowed.');
  const tool = TOOL_NAMES.exec(text);
  if (tool) problems.push(ko ? `도구나 모델 이름("${tool[0]}")은 쓰지 않습니다.` : `Do not name a tool or model ("${tool[0]}").`);
  if (ko && !/[가-힣]/.test(subject)) problems.push('첫 줄을 한국어로 써 주세요.');
  if (subject.length > 100) problems.push(ko ? '첫 줄이 너무 깁니다(100자 이하).' : 'The first line is too long (100 characters at most).');
  return problems;
}

const SECRET = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]+)?|[^/]+\.(keystore|jks|pem|p12|pfx|key)|google-services\.json|GoogleService-Info\.plist|id_(rsa|ed25519)[^/]*|service-account[^/]*\.json|credentials[^/]*\.json)$/i;

export const isSecretPath = (file: string): boolean => SECRET.test(file);

function git(project: string, args: string[], input?: string, timeout = 30_000): string {
  return execFileSync('git', args, { cwd: project, encoding: 'utf8', timeout, input, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
}

const unquote = (value: string): string => {
  if (!value.startsWith('"')) return value;
  // git quotes paths with special characters in C style, octal escapes for UTF-8 bytes
  const bytes: number[] = [];
  const body = value.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') { bytes.push(...Buffer.from(ch)); continue; }
    const next = body[i + 1]!;
    if (/[0-7]/.test(next)) { bytes.push(parseInt(body.slice(i + 1, i + 4), 8)); i += 3; continue; }
    bytes.push(({ n: 10, t: 9, '"': 34, '\\': 92 } as Record<string, number>)[next] ?? next.charCodeAt(0)); i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
};

export function gitInfo(project: string): GitInfo {
  let status: string;
  try { status = git(project, ['status', '--porcelain=v1', '--branch', '-uall']); } catch { return { repo: false, branch: null, upstream: null, ahead: 0, behind: 0, files: [] }; }
  const lines = status.split('\n').filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines.shift()!.slice(3) : '';
  const branchMatch = /^(?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.*)\])?/.exec(head);
  const counts = branchMatch?.[3] ?? '';
  const files: GitFile[] = lines.map(line => {
    const code = line.slice(0, 2);
    let file = line.slice(3);
    if (file.includes(' -> ')) file = file.split(' -> ')[1]!;
    file = unquote(file);
    return { path: file, code: code.trim() || code, untracked: code === '??', secret: isSecretPath(file), harness: file.startsWith('.agent-desk/') };
  });
  return {
    repo: true, branch: branchMatch?.[1] ?? null, upstream: branchMatch?.[2] ?? null,
    ahead: Number(/ahead (\d+)/.exec(counts)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(counts)?.[1] ?? 0), files,
  };
}

/** Stages exactly the given files and commits them with the message. Secrets are refused. */
export function commitFiles(project: string, files: readonly string[], message: string): GitStepResult {
  const known = new Map(gitInfo(project).files.map(file => [file.path, file]));
  const picked = [...new Set(files)].filter(file => known.has(file));
  if (!picked.length) return { ok: false, output: 'no changed files were chosen' };
  const secrets = picked.filter(isSecretPath);
  if (secrets.length) return { ok: false, output: `refused: these look like secrets and must not be committed: ${secrets.join(', ')}` };
  try {
    git(project, ['add', '--', ...picked]);
    const out = git(project, ['commit', '--only', '-F', '-', '--', ...picked], `${message.trim()}\n`);
    return { ok: true, output: out.trim() };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim() || failure.message || 'git commit failed' };
  }
}

/** Pushes the current branch; a branch without an upstream is pushed to origin and tracked. */
export function pushBranch(project: string): GitStepResult {
  const info = gitInfo(project);
  if (!info.branch) return { ok: false, output: 'no branch to push' };
  try {
    const args = info.upstream ? ['push'] : ['push', '-u', 'origin', info.branch];
    const out = git(project, args, undefined, 120_000);
    return { ok: true, output: out.trim() || `pushed ${info.branch}` };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim() || failure.message || 'git push failed' };
  }
}

/** When the last commit was made (ISO), or null in a repository without commits. */
export function lastCommitTime(project: string): string | null {
  try { return git(project, ['log', '-1', '--format=%cI']).trim() || null; } catch { return null; }
}

/** A short summary of what would be committed: the diff stat of tracked files and the names of new ones. */
export function diffStat(project: string, files: readonly string[]): string {
  const chosen = [...new Set(files)].filter(file => !isSecretPath(file));
  if (!chosen.length) return '';
  const info = gitInfo(project);
  const untracked = new Set(info.files.filter(file => file.untracked).map(file => file.path));
  const tracked = chosen.filter(file => !untracked.has(file));
  let stat = '';
  try { if (tracked.length) stat = git(project, ['diff', '--stat=120', 'HEAD', '--', ...tracked]).trim(); } catch { stat = tracked.join('\n'); }
  const added = chosen.filter(file => untracked.has(file)).map(file => ` ${file} (new)`);
  return [stat, ...added].filter(Boolean).join('\n').slice(0, 6000);
}
