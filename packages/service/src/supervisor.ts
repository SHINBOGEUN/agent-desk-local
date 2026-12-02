// Supervisor: called by the autopilot only when a run did not complete. A read-only session reads what happened
// (the reason, the review's findings, what is left unverified, the checks) and decides one of four things:
//   retry   – the problems can be fixed: a follow-up request that names them exactly
//   accept  – the work is actually done and only a formality failed (the harness still checks this itself)
//   revert  – the change went the wrong way or broke things: restore the files and move on
//   ask     – only a person can settle it (a product decision, a credential, a real device): a short question
//             with 2–4 numbered options, each mapped to one of the actions above
// It never changes files. The autopilot carries out the decision.

import type { HarnessTools, Runtime } from '#core';

export type SupervisorAction = 'retry' | 'accept' | 'revert' | 'skip';
export interface SupervisorOption { label: string; action: SupervisorAction; request?: string }
export type SupervisorDecision =
  | { decision: 'retry'; reason: string; request: string }
  | { decision: 'accept'; reason: string }
  | { decision: 'revert'; reason: string }
  | { decision: 'ask'; reason: string; question: string; options: SupervisorOption[] };

export interface RunSummary {
  item: { id: string; title: string; detail?: string; request: string };
  runId: number;
  status: string;
  reason: string;
  requirements: { id: string; text: string; status: string; evidence: string }[];
  blocking: string[];
  unverified: string[];
  checks: string[];
  changedFiles: string[];
  attempt: number;
}

const ACTIONS: readonly SupervisorAction[] = ['retry', 'accept', 'revert', 'skip'];
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Reads a submitted decision; returns the problems to send back when it is not usable. */
export function readDecision(raw: unknown): { decision: SupervisorDecision | null; problems: string[] } {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const kind = record.decision;
  const reason = text(record.reason, 600);
  const problems: string[] = [];
  if (!reason) problems.push('"reason" is required: one or two sentences.');
  if (kind === 'retry') {
    const request = text(record.request, 3000);
    if (!request) problems.push('"retry" needs "request": the follow-up request that names each problem to fix.');
    return problems.length ? { decision: null, problems } : { decision: { decision: 'retry', reason, request }, problems };
  }
  if (kind === 'accept' || kind === 'revert') return problems.length ? { decision: null, problems } : { decision: { decision: kind, reason }, problems };
  if (kind === 'ask') {
    const question = text(record.question, 500);
    let list: unknown = record.options;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
    const options: SupervisorOption[] = [];
    for (const entry of Array.isArray(list) ? list.slice(0, 4) : []) {
      const option = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
      const label = text(option.label, 160);
      const action = option.action as SupervisorAction;
      const request = text(option.request, 3000);
      if (!label || !ACTIONS.includes(action)) continue;
      if (action === 'retry' && !request) continue;
      options.push({ label, action, ...(action === 'retry' ? { request } : {}) });
    }
    if (!question) problems.push('"ask" needs "question": one short question a person can answer by picking a number.');
    if (options.length < 2) problems.push('"ask" needs 2 to 4 "options", each { "label", "action": "retry" | "accept" | "revert" | "skip", "request" (only for retry) }.');
    return problems.length ? { decision: null, problems } : { decision: { decision: 'ask', reason, question, options }, problems };
  }
  problems.push('"decision" must be "retry", "accept", "revert" or "ask".');
  return { decision: null, problems };
}

function instructions(language: 'en' | 'ko'): string {
  return [
    'Role: supervisor. The user handed a to-do list to the autopilot and is away. A run for one item did not complete. Decide what happens next so the work keeps moving without the user, and involve the user only when nobody else can decide.',
    'You read; you never change files. Open project files only when the summary is not enough to judge.',
    'Choose one:',
    '- "retry": the problems can be fixed by another builder run. Write "request": a complete follow-up request for this item that names each problem (file and line when known) and what done means. Keep the original goal; do not add scope.',
    '- "accept": every requirement is done and the remaining failure is a formality (for example the report listed files it did not change, or only device checks are left unverified). The harness accepts only when its own checks agree.',
    '- "revert": the change went the wrong way or broke something that worked; retrying on top of it would make it worse.',
    '- "ask": only a person can settle it: a product decision, a credential or account, a real-device result, or a conflict with the user\'s instructions. Write "question" (one short sentence) and 2 to 4 "options", each { "label": short, "action": "retry" | "accept" | "revert" | "skip", "request" for retry }. Put the option you recommend first and say so in its label.',
    'Prefer retry for fixable problems on the first attempts; after two retries prefer ask. Never retry the same request twice.',
    'Submit with `submit_report`: { "decision", "reason", and "request" or "question"/"options" }.',
    language === 'ko' ? 'Language: write reason, request, question and option labels in Korean, in the polite 합니다 style. Keep code, paths and commands as they are.' : '',
  ].filter(Boolean).join('\n');
}

export function supervisorPrompt(summary: RunSummary): string {
  const req = summary.requirements.map(entry => `- ${entry.id} [${entry.status}] ${entry.text}${entry.evidence ? ` — ${entry.evidence.slice(0, 240)}` : ''}`).join('\n') || '(none)';
  const list = (items: string[]): string => (items.length ? items.map(line => `- ${line.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n') : '(none)');
  return `Step: supervise.
To-do item ${summary.item.id}: ${summary.item.title}${summary.item.detail ? `\nDone means: ${summary.item.detail}` : ''}
Request that was run: ${summary.item.request.slice(0, 1500)}

Run #${summary.runId} ended as "${summary.status}" (attempt ${summary.attempt} for this item).
Reason: ${summary.reason.slice(0, 800)}

Requirements:
${req}

Review findings that blocked it:
${list(summary.blocking)}

Left unverified:
${list(summary.unverified)}

Checks:
${list(summary.checks)}

Files the run changed: ${summary.changedFiles.slice(0, 30).join(', ') || '(none)'}

Decide and submit.`;
}

export async function runSupervisor(options: { project: string; runtime: Runtime; summary: RunSummary; language: 'en' | 'ko'; signal?: AbortSignal }): Promise<{ ok: boolean; decision?: SupervisorDecision; error?: string }> {
  let decision: SupervisorDecision | null = null;
  const tools: HarnessTools = {
    submitReport: async value => {
      const read = readDecision(value);
      if (!read.decision) return { ok: false, message: `Fix and submit again: ${read.problems.join(' ')}` };
      decision = read.decision;
      return { ok: true, message: 'Decision received. You are done.' };
    },
    requestUserInput: async () => 'The user is away. Decide yourself; use "ask" if only the user can settle it.',
  };
  const session = await options.runtime.startSession({ role: 'verifier', cwd: options.project, access: 'read-only', instructions: instructions(options.language), skills: [], tools, effort: 'medium' });
  let failure = '';
  try {
    for await (const event of session.runTurn({ text: supervisorPrompt(options.summary) }, options.signal ?? new AbortController().signal)) {
      if (event.type === 'turn_end' && event.status === 'failed') failure = event.error ?? 'the model turn failed';
    }
  } finally {
    await session.close().catch(() => {});
    await (options.runtime as Runtime & { close?: () => Promise<void> }).close?.().catch(() => {});
  }
  return decision ? { ok: true, decision } : { ok: false, error: failure || 'No decision was submitted.' };
}
