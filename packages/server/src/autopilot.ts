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

export interface AutopilotQuestion { id: string; item: string; title: string; runId: number; question: string; options: { label: string; action: 'retry' | 'accept' | 'revert' | 'skip'; request?: string }[]; askedAt: string; answer?: number; via?: string }
export interface AutopilotAction { item: string; action: 'retry' | 'accept' | 'revert' | 'skip'; request?: string; runId: number }
export interface AutopilotEntry { item: string; title: string; runId: number | null; status: string; commit?: string; pushed?: boolean; note?: string }
export interface AutopilotState {
  project: string;
  items: string[];
  options: AutopilotOptions;
  state: 'running' | 'stopping' | 'waiting' | 'stopped' | 'done';
  /** While waiting for a usage limit to reset: when it resumes (ISO) and which run it resumes. */
  resumeAt?: string;
  resumeRun?: { item: string; runId: number };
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
export function questionText(question: AutopilotQuestion, project: string, lang: 'en' | 'ko'): string {
  const name = project.split(/[\\/]/).filter(Boolean).at(-1) ?? project;
  const head = lang === 'ko' ? `Agent Desk · ${name}\n${question.item} ${question.title} (실행 #${question.runId})` : `Agent Desk · ${name}\n${question.item} ${question.title} (run #${question.runId})`;
  const options = question.options.map((option, index) => `${index + 1}. ${option.label}`).join('\n');
  return `${head}\n\n${question.question}\n\n${options}\n\n${lang === 'ko' ? '번호를 누르거나 숫자로 답해 주세요.' : 'Tap a number or reply with it.'}`;
}
