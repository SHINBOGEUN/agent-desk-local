// "메시지 제안" in the commit dialog: one message for everything about to be committed. When exactly one run since
// the last commit left a message, that message is used as is (no model call). Otherwise one short read-only lead
// turn writes it from the runs' requests and messages and the diff summary, under the project's commit rules; the
// harness checks the result against the same rules and sends problems back for a fix.

import type { HarnessTools, Runtime } from '#core';
import { cleanCommitMessage, commitMessageProblems } from '#project';

export interface RunForCommit { id: number; request: string; message?: string }
export interface CommitSuggestion { ok: boolean; message?: string; source?: 'run' | 'model'; error?: string }

export function commitPrompt(runs: readonly RunForCommit[], diffStat: string, rules: readonly string[]): string {
  const runText = runs.length
    ? runs.map(run => `- Run #${run.id}: ${run.request.replace(/\s+/g, ' ').slice(0, 300)}${run.message ? `\n  Its suggested message: ${run.message.replace(/\n+/g, ' / ').slice(0, 400)}` : ''}`).join('\n')
    : '(no runs recorded since the last commit)';
  return `Step: commit message.
Write ONE commit message for everything that is about to be committed. Do not open files or run commands: work only from what is below.

Runs since the last commit:
${runText}

Files to commit (git diff --stat):
${diffStat || '(no summary available)'}

Commit rules:
${rules.map(rule => `- ${rule}`).join('\n')}

Submit it with \`submit_report\` as { "message": "first line\\n\\nbody" }.`;
}

export async function suggestCommitMessage(options: { project: string; runtime: Runtime; language: 'en' | 'ko'; rules: string[]; runs: RunForCommit[]; diffStat: string; signal?: AbortSignal }): Promise<CommitSuggestion> {
  const withMessage = options.runs.filter(run => run.message?.trim());
  if (withMessage.length === 1 && options.runs.length === 1) {
    const message = cleanCommitMessage(withMessage[0]!.message!);
    if (!commitMessageProblems(message, options.language).length) return { ok: true, message, source: 'run' };
  }
  let submitted: string | null = null;
  const tools: HarnessTools = {
    submitReport: async value => {
      const raw = value && typeof value === 'object' ? (value as Record<string, unknown>).message : undefined;
      const message = cleanCommitMessage(typeof raw === 'string' ? raw : '');
      const problems = commitMessageProblems(message, options.language);
      if (problems.length) return { ok: false, message: `Fix the message and submit again: ${problems.join(' ')}` };
      submitted = message;
      return { ok: true, message: 'Message received. You are done.' };
    },
    requestUserInput: async () => 'Write the message yourself; the user edits it before committing.',
  };
  const session = await options.runtime.startSession({ role: 'lead', cwd: options.project, access: 'read-only', instructions: 'Role: you write commit messages. Follow the commit rules exactly.', skills: [], tools, effort: 'low' });
  let failure = '';
  try {
    for await (const event of session.runTurn({ text: commitPrompt(options.runs, options.diffStat, options.rules) }, options.signal ?? new AbortController().signal)) {
      if (event.type === 'turn_end' && event.status === 'failed') failure = event.error ?? 'the model turn failed';
    }
  } finally {
    await session.close().catch(() => {});
    await (options.runtime as Runtime & { close?: () => Promise<void> }).close?.().catch(() => {});
  }
  if (submitted) return { ok: true, message: submitted, source: 'model' };
  return { ok: false, error: failure || 'No message was submitted.' };
}
