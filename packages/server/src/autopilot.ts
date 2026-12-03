// Autopilot: the to-do list run end to end. Each item is started as a run; the plan is approved, an agent's
// question is answered with "decide safely and say what you chose", and a completed run is committed (and
// pushed) on its own files. It stops where a person is needed: a run that did not complete, a commit or push
// that failed, or the user's stop. These helpers hold the decisions; the server drives the loop.

import { cleanCommitMessage, commitMessageProblems, isSecretPath } from '#project';

/**
 * untilEnd: an item that does not complete gets a memo and the autopilot goes on, instead of stopping.
 * supervise: a supervisor decides what happens to an item that did not complete (retry, accept, revert, ask).
 */
export interface AutopilotOptions { commit: boolean; push: boolean; untilEnd: boolean; supervise: boolean; lang: 'en' | 'ko' }

export interface AutopilotQuestion { id: string; item: string; title: string; runId: number; question: string; options: { label: string; action: 'retry' | 'accept' | 'revert' | 'skip' | 'claude_now' | 'wait' | 'stop'; request?: string }[]; askedAt: string; answer?: number; via?: string }
export interface AutopilotAction { item: string; action: 'retry' | 'accept' | 'revert' | 'skip'; request?: string; runId: number }
export interface AutopilotEntry { item: string; title: string; runId: number | null; status: string; commit?: string; pushed?: boolean; note?: string; startedAt?: string }
export interface AutopilotState {
  project: string;
  items: string[];
  options: AutopilotOptions;
  state: 'running' | 'stopping' | 'waiting' | 'stopped' | 'done';
  /** While waiting for a usage limit to reset: when it resumes (ISO) and which run it resumes. */
  resumeAt?: string;
  resumeRun?: { item: string; runId: number };
  /** Items already offered to Claude after Codex ran out (asked once per item; a second limit just waits). */
  switched?: string[];
  /** Questions only a person can answer, by number (dashboard or Telegram). */
  questions: AutopilotQuestion[];
  /** Decided follow-ups that run before the next new item. */
  queue: AutopilotAction[];
  /** Supervisor retries per item (at most 2, then it asks). */
  retries: Record<string, number>;
  current: string | null;
  log: AutopilotEntry[];
  reason?: string;
  startedAt: string;
}

/** The answer an agent gets when it asks something while nobody is watching. */
export function autopilotAnswer(question: { question: string; options?: string[] }, lang: 'en' | 'ko'): string {
  const options = (question.options ?? []).map(option => option.toLowerCase());
  if (options.includes('진행') || options.includes('proceed')) return lang === 'ko' ? '진행' : 'proceed';
  return lang === 'ko'
    ? '사용자가 자동 진행을 맡기고 자리를 비웠습니다. 프로젝트 문서와 코드로 판단해 가장 안전하고 되돌리기 쉬운 선택으로 진행하고, 무엇을 골랐고 왜 그랬는지 보고서에 적어 주세요.'
    : 'The user left this to autopilot and is away. Decide from the project documents and code, take the safest and most reversible choice, and say in your report what you chose and why.';
}

interface GateLike { gate: string; data?: Record<string, unknown> }
interface ResultLike { status: string; gates?: GateLike[]; builder?: { commitMessage?: string; changedFiles?: string[] } }

/** What to commit for a completed run: the files the harness saw change (not the report), without secrets or .agent-desk. */
export function commitFor(result: ResultLike, fallbackTitle: string, lang: 'en' | 'ko'): { files: string[]; message: string; problems: string[] } {
  const g2 = [...(result.gates ?? [])].reverse().find(gate => gate.gate === 'G2' && Array.isArray(gate.data?.changed));
  const seen = (g2?.data?.changed as string[] | undefined) ?? result.builder?.changedFiles ?? [];
  const files = seen.filter(file => !file.startsWith('.agent-desk/') && !isSecretPath(file));
  const suggested = cleanCommitMessage(result.builder?.commitMessage ?? '');
  const message = suggested && !commitMessageProblems(suggested, lang).length ? suggested : fallbackTitle.trim();
  return { files, message, problems: commitMessageProblems(message, lang) };
}

/** After a run: go on to the next item, or stop and say why. */
export function afterRun(status: string, options: AutopilotOptions, stopping: boolean): { go: boolean; reason?: string } {
  const ko = options.lang === 'ko';
  if (stopping) return { go: false, reason: ko ? '사용자가 멈췄습니다.' : 'Stopped by the user.' };
  if (status === 'completed') return { go: true };
  if (options.untilEnd) return { go: true };
  const word = ko ? ({ needs_review: '검토 필요', failed: '실패', interrupted: '중단', needs_user: '답변 필요' } as Record<string, string>)[status] ?? status : status;
  return { go: false, reason: ko ? `실행이 "${word}"(으)로 끝나 멈췄습니다. 결과를 확인한 뒤 다시 시작하세요.` : `A run ended as "${word}"; check its result, then start again.` };
}

/** The memo an item gets when its run did not complete and the autopilot went on. */
export function leftoverNote(runId: number, result: { status: string; reason?: string; unverified?: string[]; review?: { blocking?: { reason: string }[] } }, lang: 'en' | 'ko'): string {
  const ko = lang === 'ko';
  const word = ko ? ({ needs_review: '검토 필요', failed: '실패', interrupted: '중단', needs_user: '답변 필요' } as Record<string, string>)[result.status] ?? result.status : result.status;
  const first = (text: string): string => { const flat = text.replace(/\s+/g, ' ').trim(); const cut = /^(.{20,}?[.!?。])(\s|$)/.exec(flat)?.[1] ?? flat; return cut.length > 200 ? `${cut.slice(0, 199)}…` : cut; };
  const lines = [ko ? `#${runId} 자동 진행 중 끝나지 않음 (${word}): ${first(result.reason ?? '')}` : `#${runId} did not complete during autopilot (${word}): ${first(result.reason ?? '')}`];
  for (const finding of (result.review?.blocking ?? []).slice(0, 3)) lines.push(`- ${ko ? '리뷰' : 'review'}: ${first(finding.reason)}`);
  for (const line of (result.unverified ?? []).slice(0, 3)) lines.push(`- ${ko ? '확인 못 함' : 'unverified'}: ${first(line)}`);
  lines.push(ko ? '- 변경은 커밋하지 않고 그대로 두었습니다. 결과를 확인한 뒤 커밋하거나 되돌리세요.' : '- Its changes were left uncommitted; check the result, then commit or revert them.');
  return lines.join('\n');
}

/**
 * When to resume after a usage limit: when every Codex window that is used up has reset, plus a margin.
 * Unknown limits (Claude, or no reading) are checked again in 30 minutes. Never more than 8 days ahead.
 */
export function resumeTime(windows: { usedPercent: number; resetsAt: number | null }[] | null, now = Date.now()): number {
  const marginMs = 2 * 60_000;
  const full = (windows ?? []).filter(window => window.usedPercent >= 95 && window.resetsAt);
  const at = full.length ? Math.max(...full.map(window => window.resetsAt! * 1000)) + marginMs : now + 30 * 60_000;
  return Math.min(Math.max(at, now + 60_000), now + 8 * 24 * 60 * 60_000);
}

interface ResultForAccept { status: string; gates?: GateLike[]; builder?: { requirements?: { status: string }[] } }

/** The harness's own check before accepting a run that did not complete: every requirement done, no failed tests, nothing unreported. */
export function canAccept(result: ResultForAccept): boolean {
  const reqs = result.builder?.requirements ?? [];
  if (!reqs.length || reqs.some(entry => entry.status !== 'done')) return false;
  const last = (gate: string): GateLike | undefined => [...(result.gates ?? [])].reverse().find(entry => entry.gate === gate);
  const g3 = last('G3') as (GateLike & { ok?: boolean; skipped?: boolean }) | undefined;
  if (g3 && g3.ok === false) return false;
  const unreported = (last('G2')?.data?.unreported as string[] | undefined) ?? [];
  return unreported.length === 0;
}

/** The text of a question as it goes to the messenger: which item, what happened, the numbered options. */
/** A manual run's question (plan confirmation and the like) for Telegram. */
export function runQuestionText(input: { project: string; runId: number; question: string; options: string[] }, lang: 'en' | 'ko'): string {
  const ko = lang === 'ko';
  const name = input.project.split(/[\\/]/).filter(Boolean).at(-1) ?? input.project;
  const body = input.question.length > 2800 ? `${input.question.slice(0, 2800)}\n…${ko ? ' (전체는 대시보드에서)' : ' (full text in the dashboard)'}` : input.question;
  const options = input.options.map((option, index) => `${index + 1}. ${option}`).join('\n');
  const hint = input.options.length
    ? (ko ? '번호를 누르거나, 조건을 붙이려면 글로 답해 주세요.' : 'Tap a number, or reply in words to add conditions.')
    : (ko ? '글로 답해 주세요.' : 'Reply in words.');
  return `Agent Desk · ${name}\n${ko ? `팀이 답을 기다립니다 (실행 #${input.runId})` : `The team is waiting for you (run #${input.runId})`}\n\n${body}${options ? `\n\n${options}` : ''}\n\n${hint}`;
}

export function questionText(question: AutopilotQuestion, project: string, lang: 'en' | 'ko'): string {
  const name = project.split(/[\\/]/).filter(Boolean).at(-1) ?? project;
  const head = lang === 'ko' ? `Agent Desk · ${name}\n${question.item} ${question.title} (실행 #${question.runId})` : `Agent Desk · ${name}\n${question.item} ${question.title} (run #${question.runId})`;
  const options = question.options.map((option, index) => `${index + 1}. ${option.label}`).join('\n');
  return `${head}\n\n${question.question}\n\n${options}\n\n${lang === 'ko' ? '번호를 누르거나 숫자로 답해 주세요.' : 'Tap a number or reply with it.'}`;
}

const STATUS_MARK: Record<string, string> = { completed: '✅', accepted: '✅', running: '⏳', needs_review: '⚠️', failed: '❌', interrupted: '⏸', reverted: '↩️', skipped: '⏭' };

function minutesSince(iso: string | undefined, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 60_000)) : null;
}

/** The progress summary sent for "상태" / "/status" in Telegram. */
export function statusText(pilot: AutopilotState | null, titles: Record<string, string>, lang: 'en' | 'ko', now = Date.now()): string {
  const ko = lang === 'ko';
  if (!pilot) return ko ? 'Agent Desk · 지금 자동 진행 중인 작업이 없습니다.' : 'Agent Desk · no autopilot is running.';
  const name = pilot.project.split(/[\\/]/).filter(Boolean).at(-1) ?? pilot.project;
  const byItem = new Map(pilot.log.map(entry => [entry.item, entry]));
  const finished = pilot.log.filter(entry => entry.status === 'completed' || entry.status === 'accepted').length;
  const stateWord = ko
    ? { running: '진행 중', stopping: '멈추는 중', waiting: '사용량 한도 대기', stopped: '멈춤', done: '끝남' }[pilot.state]
    : pilot.state;
  const lines = [`Agent Desk · ${name}`, ko ? `${stateWord} · 완료 ${finished}/${pilot.items.length}` : `${stateWord} · ${finished}/${pilot.items.length} done`];
  const current = pilot.current ? byItem.get(pilot.current) : undefined;
  if (current) {
    const minutes = minutesSince(current.startedAt, now);
    lines.push(ko ? `지금: ${current.item} ${current.title}${current.runId ? ` (#${current.runId})` : ''}${minutes !== null ? ` · ${minutes}분째` : ''}` : `Now: ${current.item} ${current.title}${current.runId ? ` (#${current.runId})` : ''}${minutes !== null ? ` · ${minutes} min` : ''}`);
  }
  if (pilot.state === 'waiting' && pilot.resumeAt) lines.push(ko ? `이어서 할 시각: ${new Date(pilot.resumeAt).toLocaleString('ko-KR')}` : `Resumes at ${pilot.resumeAt}`);
  if (pilot.reason && (pilot.state === 'stopped' || pilot.state === 'done')) lines.push(pilot.reason);
  lines.push('');
  for (const id of pilot.items) {
    const entry = byItem.get(id);
    const mark = entry ? STATUS_MARK[entry.status] ?? '•' : '▫️';
    lines.push(`${mark} ${id} ${entry?.title ?? titles[id] ?? ''}${entry?.commit ? ` · ${entry.commit.slice(0, 7)}` : ''}`.trimEnd());
  }
  const open = pilot.questions.filter(question => question.answer === undefined).length;
  if (open) lines.push('', ko ? `답을 기다리는 질문 ${open}개가 있습니다.` : `${open} question(s) waiting for you.`);
  return lines.join('\n');
}

/** One quiet line when an item ends. */
export function itemDoneText(entry: AutopilotEntry, done: number, total: number, lang: 'en' | 'ko'): string {
  const ko = lang === 'ko';
  const mark = STATUS_MARK[entry.status] ?? '•';
  const word = ko
    ? ({ completed: '완료', needs_review: '검토 필요', failed: '실패', interrupted: '중단' } as Record<string, string>)[entry.status] ?? entry.status
    : entry.status;
  return `${mark} ${entry.item} ${entry.title} · ${word}${entry.runId ? ` (#${entry.runId})` : ''}\n${ko ? `완료 ${done}/${total}` : `${done}/${total} done`}`;
}

/** "상태", "진행", "/status" and the like. */
export function isStatusRequest(text: string): boolean {
  return /^\s*\/?(status|상태|진행|진행상황|진행 상황|현황)\s*\??\s*$/i.test(text);
}

/** When a run you started yourself ends: one short message. */
export function runDoneText(input: { project: string; runId: number; request: string; result: { status: string; reason: string; answer?: { headline?: string; next?: { title: string }[] }; builder?: { summary?: string }; unverified?: string[] } }, lang: 'en' | 'ko'): string {
  const ko = lang === 'ko';
  const { result } = input;
  const name = input.project.split(/[\\/]/).filter(Boolean).at(-1) ?? input.project;
  const word = ko
    ? ({ completed: '완료', needs_review: '검토 필요', failed: '실패', interrupted: '중단' } as Record<string, string>)[result.status] ?? result.status
    : result.status;
  const cut = (text: string, size: number): string => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > size ? `${line.slice(0, size)}…` : line; };
  const lines = [`${STATUS_MARK[result.status] ?? '•'} Agent Desk · ${name} · ${word} (${ko ? '실행' : 'run'} #${input.runId})`, cut(input.request, 80), ''];
  const gist = result.answer?.headline ?? result.builder?.summary;
  if (gist) lines.push(cut(gist, 600));
  if (result.status !== 'completed' || !gist) lines.push(cut(result.reason, 300));
  const next = result.answer?.next ?? [];
  if (next.length) lines.push('', ko ? '다음에 할 만한 일:' : 'Next:', ...next.slice(0, 3).map((step, index) => `${index + 1}. ${cut(step.title, 60)}`));
  const unverified = result.unverified ?? [];
  if (unverified.length) {
    lines.push('', ko ? `확인하지 못한 것 ${unverified.length}개:` : `Not checked (${unverified.length}):`, ...unverified.slice(0, 5).map(item => `• ${cut(item, 160)}`));
    if (unverified.length > 5) lines.push(ko ? `외 ${unverified.length - 5}개는 대시보드에서` : `${unverified.length - 5} more in the dashboard`);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
