// Autopilot: the to-do list run end to end. Each item is started as a run; the plan is approved, an agent's
// question is answered with "decide safely and say what you chose", and a completed run is committed (and
// pushed) on its own files. It stops where a person is needed: a run that did not complete, a commit or push
// that failed, or the user's stop. These helpers hold the decisions; the server drives the loop.

import { cleanCommitMessage, commitMessageProblems, isSecretPath } from '#project';

export interface AutopilotOptions { commit: boolean; push: boolean; continueOnReview: boolean; lang: 'en' | 'ko' }
export interface AutopilotEntry { item: string; title: string; runId: number | null; status: string; commit?: string; pushed?: boolean; note?: string }
export interface AutopilotState {
  project: string;
  items: string[];
  options: AutopilotOptions;
  state: 'running' | 'stopping' | 'stopped' | 'done';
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
  if (status === 'needs_review' && options.continueOnReview) return { go: true };
  const word = ko ? ({ needs_review: '검토 필요', failed: '실패', interrupted: '중단', needs_user: '답변 필요' } as Record<string, string>)[status] ?? status : status;
  return { go: false, reason: ko ? `실행이 "${word}"(으)로 끝나 멈췄습니다. 결과를 확인한 뒤 다시 시작하세요.` : `A run ended as "${word}"; check its result, then start again.` };
}
