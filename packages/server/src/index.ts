// Local HTTP + SSE server for the dashboard. Same security stance as v1:
// loopback only, Host/Origin checks, a per-start CSRF token on every POST,
// strict response headers, secrets masked in anything shown. One run at a time.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Runtime, UserQuestion } from '#core';
import { revertToRestorePoint } from '#orchestrator';
import type { ReviewPolicy } from '#orchestrator';
import { syncTeamNotes, approveProposal, buildGraph, initVault, listNotes, moveNote, readNote, recordDecision, trashNote, vaultRoot, writeNote, addMemory, replaceMemory, MEMORY_MAX_CHARS, checkSkills, draftFromInspection, inspectProject, loadMemory, loadProject, memoryFacts, modeOf, projectFiles, RUNTIME_MODES, saveProjectFile, writeDraft, projectStart, setVerifyCommands, overviewNote, planRuntimes, loadTodo, addTodoItems, replaceTodo, editTodo, linkTodoRun, finishTodoRun, noteRunInTodo, appendTodoNote, todoNoteText, gitInfo, commitFiles, pushBranch, cleanCommitMessage, commitMessageProblems, commitRules, diffStat, lastCommitTime, loadChecks, addChecks, editCheck, checksFromReport, listDocs, readDoc, detectPreview, previewPort, setPreviewPort } from '#project';
import type { CheckStatus, NewTodo, TodoPlan, TodoStatus } from '#project';
import type { RuntimeKind, RuntimeMode } from '#project';
import { DEFAULT_SWITCH_AT_PERCENT, applyTeamDraft, runTeamDraft, runDesign, suggestCommitMessage, runSupervisor, writeMachineSettings, dataDirectory, executeRun, findRunNote, importHistory, skillUsage, locate, normalizeRateLimits, readMachineSettings } from '#service';
import type { Limits } from '#service';
import { summarizeBench } from './bench-results.ts';
import { pickFolderNative } from './pick-folder.ts';
import type { PickResult } from './pick-folder.ts';
import { FEEDBACK_CAUSES, RunStore, redactSecrets } from '#store';
import type { FeedbackCause, QualityRow } from '#store';
import { qualityCsv, qualitySummary } from './quality.ts';
import { cloneProject } from './clone.ts';
import { afterRun, autopilotAnswer, canAccept, commitFor, leftoverNote, itemDoneText, questionText, runDoneText, runQuestionText, resumeTime, statusText } from './autopilot.ts';
import type { AutopilotAction, AutopilotEntry, AutopilotOptions, AutopilotQuestion, AutopilotState } from './autopilot.ts';
import { TelegramBridge } from './telegram.ts';
import { DEVICE_COOKIE, RemoteAccess, remoteHostOk, tailscaleAddress } from './remote.ts';
import type { RemoteDevice } from './remote.ts';
import { PreviewProcess } from './preview.ts';
import { SupabaseDb, applySql, detectRef, hasMigrations, listMigrations, markSql, rollbackSql } from './supabase-db.ts';
import type { FetchLike as DbFetch, MigrationStatus } from './supabase-db.ts';
import type { TelegramSettings } from './telegram.ts';

export interface ServerOptions {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  createRuntime(kind: RuntimeKind, command?: string): Runtime;
  /** 0 picks a free port (tests). */
  port?: number;
  /** How often SSE streams look for new events. */
  pollMs?: number;
  /** Folder with the built dashboard (index.html and assets). Omitted: only the API is served. */
  staticDir?: string;
  /** Opens the OS folder dialog (tests replace it). Default: the native dialog on Windows and macOS. */
  pickFolder?: (startPath: string, title: string) => Promise<PickResult>;
  /** Folder with saved benchmark runs (bench/results/runs). Omitted: the benchmark screen is empty. */
  benchDir?: string;
  /** Reads the Codex account rate limits (tests replace it). Default: a short-lived Codex app-server. */
  readRateLimits?: () => Promise<unknown>;
  /** Lists the models the Codex account can use (tests replace it). Default: "model/list" on a short-lived Codex app-server. */
  listCodexModels?: () => Promise<ModelChoice[]>;
  /** fetch for the Telegram bridge (tests replace it). */
  telegramFetch?: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  /** The address the phone listener binds (tests use a loopback alias). Default: the PC's Tailscale address. */
  remoteAddress?: () => string | null;
  /** Port of the phone listener. Default: the dashboard's own port. */
  remotePort?: number;
  /** fetch for the Supabase Management API (tests replace it). */
  supabaseFetch?: DbFetch;
}

interface ModelChoice { id: string; label: string; isDefault: boolean }
// Claude Code takes these aliases for its current models; the default depends on the account, so it is shown as the model last seen running.
const CLAUDE_MODELS: ModelChoice[] = [{ id: 'opus', label: 'Opus', isDefault: false }, { id: 'sonnet', label: 'Sonnet', isDefault: false }, { id: 'haiku', label: 'Haiku', isDefault: false }];

interface ActiveRun {
  runId: number;
  project: string;
  request: string;
  controller: AbortController;
  pending: { question: UserQuestion; resolve(answer: string): void; id?: string } | null;
}

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const REVIEWS = new Set(['always', 'auto', 'never', 'self']);
/** What a paired phone cannot do: browse the PC's folders, open or clone projects, touch Telegram or the pairing itself. */
const PC_ONLY = ['/api/fs', '/api/pick-folder', '/api/telegram', '/api/remote', '/api/project/clone', '/api/history/delete'];
const RUNTIMES = new Set(['codex', 'claude', 'fake']);
const MODES = new Set<string>(RUNTIME_MODES);
/** Workspaces made by bench/run.mjs live under <tmp>/agent-desk-bench/<label>/<task>-r<n>-<stamp>. */
export const isBenchWorkspace = (project: string): boolean => /[\\/]agent-desk-bench(?:-validate-[^\\/]*)?[\\/]/.test(project);
const MAX_BODY = 256 * 1024;
/** Run requests may carry images (data URLs): up to 4, 5 MB each. */
const MAX_RUN_BODY = 28 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.md': 'text/markdown; charset=utf-8', '.map': 'application/json; charset=utf-8' };

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export interface LocalServer {
  listen(): Promise<{ port: number; token: string }>;
  close(): Promise<void>;
  readonly token: string;
}

export function createServer(options: ServerOptions): LocalServer {
  const token = randomBytes(32).toString('hex');
  const dir = dataDirectory(options.env, options.platform);
  const dbFile = path.join(dir, 'agent-desk.db');
  const pollMs = options.pollMs ?? 400;
  let active: ActiveRun | null = null;
  let host = '';
  let origin = '';
  const streams = new Set<http.ServerResponse>();

  const withStore = <T>(fn: (store: RunStore) => T): T => {
    fs.mkdirSync(dir, { recursive: true });
    const store = new RunStore(dbFile);
    try { return fn(store); } finally { store.close(); }
  };
  const send = (res: http.ServerResponse, status: number, data: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const tokenOk = (given: string | string[] | undefined): boolean => {
    if (typeof given !== 'string' || given.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(given), Buffer.from(token));
  };
  const readBody = async (req: http.IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> => {
    if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON body required');
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new HttpError(413, 'request too large');
      chunks.push(chunk as Buffer);
    }
    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed as Record<string, unknown>;
    } catch { throw new HttpError(400, 'invalid JSON'); }
  };
  const pendingView = () => active?.pending ? { question: redactSecrets(active.pending.question.question), ...(active.pending.question.options ? { options: active.pending.question.options } : {}) } : null;
  const activeView = () => active ? { runId: active.runId, project: active.project, request: redactSecrets(active.request), pending: pendingView() } : null;

  type RunHooks = { answer?: (question: UserQuestion) => string; onFinish?: (outcome: Awaited<ReturnType<typeof executeRun>> | null) => void };
  function startRun(body: Record<string, unknown>, hooks: RunHooks = {}): Promise<number> {
    if (active) throw new HttpError(409, `run ${active.runId} is still active`);
    const project = typeof body.project === 'string' ? body.project : '';
    const request = typeof body.request === 'string' ? body.request : '';
    if (!path.isAbsolute(project)) throw new HttpError(400, 'project must be an absolute path');
    if (!request.trim()) throw new HttpError(400, 'request is empty');
    const runtime = body.runtime;
    if (runtime !== undefined && !(typeof runtime === 'string' && RUNTIMES.has(runtime))) throw new HttpError(400, 'unknown runtime');
    const mode = body.mode;
    if (mode !== undefined && !(typeof mode === 'string' && MODES.has(mode))) throw new HttpError(400, 'unknown mode');
    const review = body.review;
    if (review !== undefined && !(typeof review === 'string' && REVIEWS.has(review))) throw new HttpError(400, 'review must be always, auto, never or self');
    const language = body.language;
    if (language !== undefined && language !== 'en' && language !== 'ko') throw new HttpError(400, 'language must be en or ko');
    const verify = Array.isArray(body.verify) ? body.verify.filter((item): item is string => typeof item === 'string') : [];
    const resumeOf = body.resumeOf;
    if (resumeOf !== undefined && !(Number.isInteger(resumeOf) && (resumeOf as number) > 0)) throw new HttpError(400, 'resumeOf must be a run id');
    const todoId = typeof body.todoId === 'string' && body.todoId ? body.todoId : null;
    const images = saveImages(body.images);
    const controller = new AbortController();
    const ask = (question: UserQuestion): Promise<string> => new Promise(resolve => {
      if (hooks.answer) return resolve(hooks.answer(question));
      const done = (answer: string): void => { if (active) active.pending = null; resolve(answer); };
      if (controller.signal.aborted) return done('');
      controller.signal.addEventListener('abort', () => done(''), { once: true });
      if (active) {
        const id = `run${active.runId}x${Date.now().toString(36)}`;
        active.pending = { question, resolve: done, id };
        const choices = question.options ?? [];
        void telegram.send(runQuestionText({ project, runId: active.runId, question: redactSecrets(question.question), options: choices }, language === 'en' ? 'en' : 'ko'), choices.length ? { id, count: Math.min(choices.length, 8) } : undefined);
      }
    });
    return new Promise<number>((resolveId, rejectId) => {
      let started = false;
      let finished: Awaited<ReturnType<typeof executeRun>> | null = null;
      executeRun({
        project, request, env: options.env, platform: options.platform, createRuntime: options.createRuntime,
        ...(runtime ? { runtime: runtime as RuntimeKind } : {}),
        ...(mode ? { mode: mode as RuntimeMode } : {}),
        ...(review ? { review: review as ReviewPolicy } : {}),
        ...(language ? { language } : {}),
        ...(images.length ? { images } : {}),
        ...(resumeOf ? { resumeOf: resumeOf as number } : {}),
        verify, ask, signal: controller.signal,
        onStarted: ({ runId }) => {
          started = true; active = { runId, project, request, controller, pending: null };
          if (todoId) { try { const plan = linkTodoRun(project, todoId, runId); if (plan) writeTodoNote(project, plan, language === 'ko' ? 'ko' : 'en'); } catch { /* the run goes on */ } }
          resolveId(runId);
        },
      }).then(outcome => {
        finished = outcome;
        if (todoId && outcome.ok) { try { if (finishTodoRun(project, outcome.runId, outcome.result.status, outcome.result.unverified ?? [], language === 'ko' ? 'ko' : 'en')) writeTodoNote(project, loadTodo(project), language === 'ko' ? 'ko' : 'en'); } catch { /* the run result stands */ } }
        if (!outcome.ok && !started) rejectId(new HttpError(outcome.code === 64 ? 400 : 500, outcome.message));
      }).catch(error => {
        if (!started) rejectId(error as Error);
      }).finally(() => {
        active = null;
        if (started && finished?.ok) { try { addChecks(project, finished.runId, checksFromReport(finished.result as never)); } catch { /* the run result stands */ } }
        // a run you started yourself: say how it ended (the autopilot sends its own lines)
        if (started && !hooks.answer && finished?.ok) void telegram.send(runDoneText({ project, runId: finished.runId, request, result: finished.result as never }, language === 'en' ? 'en' : 'ko'));
        if (started) hooks.onFinish?.(finished);
      });
    });
  }

  // ---- autopilot: the to-do list run end to end (see autopilot.ts) ----
  let autopilot: AutopilotState | null = null;
  const telegram = new TelegramBridge({
    load: () => readMachineSettings(dir).telegram ?? null,
    save: (next: TelegramSettings | null) => { const machine = readMachineSettings(dir); if (next) machine.telegram = next; else delete machine.telegram; writeMachineSettings(dir, machine); },
    onAnswer: (question, choice) => {
      if (question?.startsWith('run') || (!question && active?.pending)) return answerRunQuestion(question, choice);
      if (question?.startsWith('new') || (!question && telegramDraft)) return answerDraft(question, choice);
      return autopilotAnswerQuestion(question, choice, 'telegram');
    },
    onText: text => {
      const pending = active?.pending;
      if (pending) { pending.resolve(text); return `보냈습니다: ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`; }
      return draftFromTelegram(text);
    },
    onStatus: () => { if (active && !(autopilot && (autopilot.state === 'running' || autopilot.state === 'waiting'))) { return `Agent Desk · 실행 #${active.runId} 진행 중\n${active.request.length > 200 ? `${active.request.slice(0, 200)}…` : active.request}${active.pending ? '\n\n팀이 답을 기다리고 있습니다.' : ''}`; } const pilot = autopilot; let titles: Record<string, string> = {}; try { if (pilot) titles = Object.fromEntries(loadTodo(pilot.project).items.map(item => [item.id, item.title])); } catch { /* titles are optional */ } return statusText(pilot, titles, pilot?.options.lang ?? 'ko'); },
    ...(options.telegramFetch ? { fetch: options.telegramFetch } : {}),
  });
  let autopilotTimer: ReturnType<typeof setTimeout> | null = null;
  function autopilotStop(reason: string, state: 'stopped' | 'done' = 'stopped'): void {
    if (!autopilot) return;
    if (autopilotTimer) { clearTimeout(autopilotTimer); autopilotTimer = null; }
    autopilot.state = state; autopilot.current = null; autopilot.reason = reason;
    delete autopilot.resumeAt; delete autopilot.resumeRun;
    const pilot = autopilot;
    const ko = pilot.options.lang === 'ko';
    const done = pilot.log.filter(row => row.status === 'completed' || row.status === 'accepted').length;
    const open = pilot.questions.filter(question => question.answer === undefined).length;
    void telegram.send(ko ? `Agent Desk · 자동 진행 ${state === 'done' ? '완료' : '멈춤'}\n${reason}\n완료 ${done}/${pilot.items.length}${open ? ` · 답을 기다리는 질문 ${open}개` : ''}` : `Agent Desk · autopilot ${state}\n${reason}\n${done}/${pilot.items.length} done${open ? ` · ${open} question(s) waiting` : ''}`);
  }
  function autopilotNext(): void {
    const pilot = autopilot;
    if (!pilot || pilot.state !== 'running') return;
    const ko = pilot.options.lang === 'ko';
    const plan = loadTodo(pilot.project);
    const queued = pilot.queue.shift();
    if (queued) { autopilotAct(queued); return; }
    const item = pilot.items.map(id => plan.items.find(entry => entry.id === id)).find(entry => entry && entry.status !== 'done' && !pilot.log.some(row => row.item === entry.id));
    if (!item) {
      const open = pilot.questions.filter(question => question.answer === undefined).length;
      autopilotStop(open ? (ko ? `맡긴 항목을 다 돌았습니다. 답을 기다리는 질문이 ${open}개 있습니다.` : `Every item was tried; ${open} question(s) wait for an answer.`) : (ko ? '맡긴 항목을 모두 마쳤습니다.' : 'Every item is done.'), 'done');
      return;
    }
    autopilotRun(item.id, item.title, item.request);
  }

  const autopilotResults = new Map<number, Awaited<ReturnType<typeof executeRun>> extends infer O ? O extends { ok: true; result: infer R } ? R : never : never>();
  const memo = (project: string, item: string, text: string, lang: 'en' | 'ko'): void => { try { appendTodoNote(project, item, text); writeTodoNote(project, loadTodo(project), lang); } catch { /* the log still says it */ } };
  function revertRun(project: string, runId: number): boolean {
    const ignore = loadProject(project).config.ignore;
    const result = revertToRestorePoint(project, path.join(dir, 'restore', String(runId)), { ...(ignore ? { ignore } : {}) });
    return result.ok;
  }
  /** Commits a run's own files under the autopilot's options; false when it had to stop. */
  function autopilotCommit(pilot: AutopilotState, title: string, result: { status: string }, row: AutopilotEntry): boolean {
    if (!pilot.options.commit) return true;
    const ko = pilot.options.lang === 'ko';
    const commit = commitFor(result as never, title, pilot.options.lang);
    if (!commit.files.length) return true;
    if (commit.problems.length) { row.note = commit.problems.join(' '); autopilotStop(ko ? `커밋 메시지가 규칙에 맞지 않아 멈췄습니다: ${commit.problems[0]}` : `Stopped: the commit message breaks the rules: ${commit.problems[0]}`); return false; }
    const made = commitFiles(pilot.project, commit.files, commit.message);
    if (!made.ok) { row.note = made.output; autopilotStop(ko ? `커밋하지 못해 멈췄습니다: ${made.output.slice(0, 200)}` : `Stopped: the commit failed: ${made.output.slice(0, 200)}`); return false; }
    row.commit = commit.message.split('\n')[0] ?? commit.message;
    if (pilot.options.push) {
      const pushed = pushBranch(pilot.project);
      row.pushed = pushed.ok;
      if (!pushed.ok) { row.note = pushed.output; autopilotStop(ko ? `푸시하지 못해 멈췄습니다: ${pushed.output.slice(0, 200)}` : `Stopped: the push failed: ${pushed.output.slice(0, 200)}`); return false; }
    }
    return true;
  }
  /** Carries out a decided follow-up (from the supervisor or the user's answer). */
  function autopilotAct(action: AutopilotAction): void {
    const pilot = autopilot;
    if (!pilot) return;
    const ko = pilot.options.lang === 'ko';
    const lang = pilot.options.lang;
    const item = loadTodo(pilot.project).items.find(entry => entry.id === action.item);
    if (!item) { autopilotTimer = setTimeout(autopilotNext, 200); return; }
    if (action.action === 'retry' && action.request) { autopilotRun(item.id, item.title, action.request); return; }
    const row: AutopilotEntry = { item: item.id, title: item.title, runId: action.runId, status: action.action === 'accept' ? 'accepted' : action.action === 'revert' ? 'reverted' : 'skipped' };
    pilot.log.push(row);
    if (action.action === 'accept') {
      try { editTodo(pilot.project, { id: item.id, status: 'done' }); } catch { /* the item may be gone */ }
      const result = autopilotResults.get(action.runId);
      memo(pilot.project, item.id, ko ? `#${action.runId} 받아들여 완료 처리했습니다.` : `#${action.runId} accepted as done.`, lang);
      if (result && !autopilotCommit(pilot, item.title, result, row)) return;
    } else if (action.action === 'revert') {
      const ok = revertRun(pilot.project, action.runId);
      memo(pilot.project, item.id, ok ? (ko ? `#${action.runId}의 변경을 되돌렸습니다.` : `Reverted the changes of #${action.runId}.`) : (ko ? `#${action.runId}를 되돌리지 못했습니다(복원 지점 없음).` : `Could not revert #${action.runId} (no restore point).`), lang);
    } else {
      memo(pilot.project, item.id, ko ? `#${action.runId} 건너뛰었습니다. 나중에 직접 확인하세요.` : `Skipped #${action.runId}; check it later.`, lang);
    }
    autopilotTimer = setTimeout(autopilotNext, 300);
  }
  /** The supervisor's call on a run that did not complete; falls back to a memo when it cannot decide. */
  async function autopilotSupervise(itemId: string, runId: number, result: NonNullable<ReturnType<typeof autopilotResults.get>>, row: AutopilotEntry): Promise<void> {
    const pilot = autopilot;
    if (!pilot) return;
    const ko = pilot.options.lang === 'ko';
    const lang = pilot.options.lang;
    const item = loadTodo(pilot.project).items.find(entry => entry.id === itemId);
    const retries = pilot.retries[itemId] ?? 0;
    const go = (): void => { if (pilot.state === 'stopping') { autopilotStop(ko ? '사용자가 멈췄습니다.' : 'Stopped by the user.'); return; } if (pilot.state === 'running') autopilotTimer = setTimeout(autopilotNext, 300); };
    let decision: Awaited<ReturnType<typeof runSupervisor>>['decision'];
    try {
      const config = loadProject(pilot.project).config;
      const kind = planRuntimes(config).assignment.verifier;
      let command: string | undefined;
      if (kind !== 'fake') { const found = locate(kind, options.env, options.platform, readMachineSettings(dir)); if (!found) throw new Error(`${kind} was not found`); command = found.path; }
      const reqText = new Map((result.requirements ?? []).map(entry => [entry.id, entry.text]));
      const supervised = await runSupervisor({
        project: pilot.project, runtime: options.createRuntime(kind, command), language: lang,
        summary: {
          item: { id: itemId, title: item?.title ?? itemId, ...(item?.detail ? { detail: item.detail } : {}), request: item?.request ?? '' },
          runId, status: result.status, reason: result.reason,
          requirements: (result.builder?.requirements ?? []).map(entry => ({ id: entry.id, text: reqText.get(entry.id) ?? entry.id, status: entry.status, evidence: entry.evidence })),
          blocking: (result.review?.blocking ?? []).map(finding => `${finding.reason}${finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : ''}`),
          unverified: result.unverified ?? [],
          checks: result.gates.slice(-6).map(gate => `${gate.gate} ${gate.ok ? 'ok' : gate.skipped ? 'skipped' : 'failed'}: ${gate.detail}`),
          changedFiles: result.builder?.changedFiles ?? [], attempt: retries + 1,
        },
      });
      decision = supervised.decision;
      if (!decision) throw new Error(supervised.error ?? 'no decision');
    } catch (error) {
      memo(pilot.project, itemId, leftoverNote(runId, result as never, lang), lang);
      row.note = ko ? `감독관이 판단하지 못해 메모만 남겼습니다: ${error instanceof Error ? error.message : String(error)}` : `The supervisor could not decide; noted in the memo: ${error instanceof Error ? error.message : String(error)}`;
      go(); return;
    }
    if (decision.decision === 'retry' && retries >= 2) {
      decision = { decision: 'ask', reason: decision.reason, question: ko ? `${item?.title ?? itemId}을(를) 두 번 다시 시켰지만 끝나지 않았습니다. 어떻게 할까요?` : `${item?.title ?? itemId} was retried twice and still did not complete. What next?`,
        options: [{ label: ko ? '한 번 더 시키기' : 'Try once more', action: 'retry', request: decision.request }, { label: ko ? '건너뛰고 다음으로 (변경은 그대로)' : 'Skip it, keep the changes', action: 'skip' }, { label: ko ? '이번 변경 되돌리기' : 'Revert this change', action: 'revert' }] };
    }
    if (decision.decision === 'accept' && !canAccept(result as never)) {
      decision = { decision: 'ask', reason: decision.reason, question: ko ? `감독관은 완료로 보지만 하네스 검사가 동의하지 않습니다. 어떻게 할까요?` : 'The supervisor sees it as done but the harness checks disagree. What next?',
        options: [{ label: ko ? '완료로 받아들이고 커밋' : 'Accept as done and commit', action: 'accept' }, { label: ko ? '건너뛰기 (변경은 그대로)' : 'Skip, keep the changes', action: 'skip' }, { label: ko ? '되돌리기' : 'Revert', action: 'revert' }] };
    }
    const why = `${ko ? '감독관' : 'Supervisor'}: ${decision.reason}`;
    if (decision.decision === 'retry') {
      pilot.retries[itemId] = retries + 1;
      memo(pilot.project, itemId, `#${runId} ${why}\n${ko ? '→ 다시 시킵니다' : '→ retrying'}: ${decision.request.slice(0, 300)}`, lang);
      row.note = ko ? '감독관이 다시 시키기로 했습니다.' : 'The supervisor retries it.';
      pilot.queue.unshift({ item: itemId, action: 'retry', request: decision.request, runId });
    } else if (decision.decision === 'accept') {
      row.note = ko ? '감독관이 완료로 받아들였습니다.' : 'The supervisor accepted it.';
      memo(pilot.project, itemId, `#${runId} ${why}`, lang);
      pilot.queue.unshift({ item: itemId, action: 'accept', runId });
    } else if (decision.decision === 'revert') {
      row.note = ko ? '감독관이 되돌리기로 했습니다.' : 'The supervisor reverts it.';
      memo(pilot.project, itemId, `#${runId} ${why}`, lang);
      pilot.queue.unshift({ item: itemId, action: 'revert', runId });
    } else {
      const question: AutopilotQuestion = { id: `q${Date.now().toString(36)}`, item: itemId, title: item?.title ?? itemId, runId, question: decision.question, options: decision.options, askedAt: new Date().toISOString() };
      pilot.questions.push(question);
      row.note = ko ? '사용자에게 물었습니다. 다른 항목은 계속합니다.' : 'Asked the user; other items go on.';
      memo(pilot.project, itemId, `#${runId} ${why}\n${ko ? '질문' : 'Question'}: ${decision.question}\n${decision.options.map((option, index) => `${index + 1}. ${option.label}`).join('\n')}`, lang);
      void telegram.send(questionText(question, pilot.project, lang), { id: question.id, count: question.options.length });
    }
    go();
  }
  /** A numbered answer to an open question (dashboard or Telegram); returns the reply to show. */
  // ---- Telegram as a chat: a message becomes a request to the last project, after a numbered confirmation ----
  let telegramDraft: { id: string; project: string; request: string } | null = null;
  function draftFromTelegram(text: string): string | null {
    const request = text.trim();
    if (!request || request.startsWith('/')) return null;
    if (active) return `실행 #${active.runId}이 진행 중입니다. 끝나면 다시 보내 주세요. ("상태"로 확인)`;
    if (autopilot && (autopilot.state === 'running' || autopilot.state === 'stopping' || autopilot.state === 'waiting')) return '자동 진행 중입니다. 끝나면 다시 보내 주세요. ("상태"로 확인)';
    const project = withStore(store => store.listRuns(undefined, 1)[0]?.project);
    if (!project || !fs.existsSync(project)) return '보낼 프로젝트를 찾지 못했습니다. 대시보드에서 한 번 실행한 뒤 다시 보내 주세요.';
    const id = `new${Date.now().toString(36)}`;
    telegramDraft = { id, project, request };
    const name = project.split(/[\\/]/).filter(Boolean).at(-1) ?? project;
    void telegram.send(`Agent Desk · ${name}\n이 요청으로 실행할까요?\n\n${request.length > 1500 ? `${request.slice(0, 1500)}…` : request}\n\n1. 보내기\n2. 취소`, { id, count: 2 });
    return '';
  }
  function answerDraft(id: string | null, choice: number): string {
    const draft = telegramDraft;
    if (!draft || (id && draft.id !== id)) return '이미 보냈거나 취소한 요청입니다.';
    telegramDraft = null;
    if (choice !== 1) return '취소했습니다.';
    if (active) return `실행 #${active.runId}이 진행 중이라 보내지 못했습니다.`;
    startRun({ project: draft.project, request: draft.request, language: 'ko' })
      .then(runId => { void telegram.send(`실행 #${runId}을 시작했습니다. 질문이 있으면 여기로 묻고, 끝나면 알려 드립니다.`); })
      .catch(error => { void telegram.send(`시작하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`); });
    return '보냅니다.';
  }

  /** A Telegram number for a manual run's open question. */
  function answerRunQuestion(id: string | null, choice: number): string {
    const pending = active?.pending;
    if (!pending || (id && pending.id !== id)) return '이미 답했거나 끝난 질문입니다.';
    const options = pending.question.options ?? [];
    const option = options[choice - 1];
    if (!option) return options.length ? `1~${options.length} 중에서 골라 주세요.` : '이 질문은 글로 답해 주세요.';
    pending.resolve(option);
    return `${choice}번(${option})으로 답했습니다.`;
  }
  function autopilotAnswerQuestion(questionId: string | null, choice: number, via: string): string {
    const pilot = autopilot;
    const ko = (pilot?.options.lang ?? 'ko') === 'ko';
    const open = pilot?.questions.filter(question => question.answer === undefined) ?? [];
    const question = questionId ? pilot?.questions.find(entry => entry.id === questionId) : open.at(-1);
    if (!pilot || !question) return ko ? '답을 기다리는 질문이 없습니다.' : 'No question is waiting.';
    if (question.answer !== undefined) return ko ? `이미 ${question.answer}번으로 답한 질문입니다.` : `Already answered with ${question.answer}.`;
    const option = question.options[choice - 1];
    if (!option) return ko ? `1~${question.options.length} 중에서 골라 주세요.` : `Pick 1 to ${question.options.length}.`;
    question.answer = choice; question.via = via;
    if (option.action === 'claude_now' || option.action === 'wait' || option.action === 'stop') {
      memo(pilot.project, question.item, ko ? `답: ${choice}. ${option.label}` : `Answer: ${choice}. ${option.label}`, pilot.options.lang);
      if (option.action === 'stop') { autopilotStop(ko ? '사용량 한도에서 사용자가 멈췄습니다.' : 'Stopped by the user at the usage limit.'); return ko ? '자동 진행을 멈췄습니다.' : 'The autopilot stopped.'; }
      if (option.action === 'wait') return ko ? `${option.label.replace('까지 기다렸다가 Codex로 하기', '')}에 이어서 합니다.` : 'Waiting for the reset.';
      if (pilot.state !== 'waiting' || !pilot.resumeRun) return ko ? '이미 이어서 진행 중입니다.' : 'It is already running again.';
      if (autopilotTimer) { clearTimeout(autopilotTimer); autopilotTimer = null; }
      autopilotResume();
      return ko ? 'Claude로 이어서 합니다. ("상태"로 확인)' : 'Claude continues now.';
    }
    pilot.queue.push({ item: question.item, action: option.action, runId: question.runId, ...(option.request ? { request: option.request } : {}) });
    memo(pilot.project, question.item, ko ? `답: ${choice}. ${option.label}` : `Answer: ${choice}. ${option.label}`, pilot.options.lang);
    if (pilot.state === 'done' || pilot.state === 'stopped') { pilot.state = 'running'; delete pilot.reason; if (!active) autopilotTimer = setTimeout(autopilotNext, 300); }
    return ko ? `${choice}번(${option.label})으로 진행합니다.` : `Going with ${choice} (${option.label}).`;
  }
  /** Runs one item (or resumes its interrupted run) and decides what comes next when it ends. */
  function autopilotRun(itemId: string, title: string, request: string, resumeOf?: number): void {
    const pilot = autopilot;
    if (!pilot) return;
    const ko = pilot.options.lang === 'ko';
    const lang = pilot.options.lang;
    pilot.current = itemId;
    let entry = resumeOf ? pilot.log.find(row => row.item === itemId) : undefined;
    if (!entry) { entry = { item: itemId, title, runId: null, status: 'running' }; pilot.log.push(entry); }
    entry.status = 'running'; entry.startedAt = new Date().toISOString();
    const row = entry;
    startRun({ project: pilot.project, request, todoId: itemId, language: lang, ...(resumeOf ? { resumeOf } : {}) }, {
      answer: question => autopilotAnswer(question, lang),
      onFinish: outcome => {
        if (!outcome || !outcome.ok) { row.status = 'failed'; autopilotStop(ko ? '실행을 시작하지 못했습니다.' : 'The run could not start.'); return; }
        const result = outcome.result;
        row.status = result.status;
        // a used-up limit: wait for the reset, then resume this same run
        if (result.failureType === 'limit' && pilot.state === 'running') {
          void codexLimits().then(reading => {
            if (!autopilot || autopilot !== pilot || pilot.state !== 'running') return;
            const at = resumeTime(reading.limits?.windows ?? null);
            const when = ko ? new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : new Date(at).toISOString();
            pilot.state = 'waiting'; pilot.resumeAt = new Date(at).toISOString(); pilot.resumeRun = { item: itemId, runId: outcome.runId };
            row.note = ko ? `사용량 한도: ${when}에 이어서 합니다.` : `Usage limit: resumes at ${when}.`;
            autopilotTimer = setTimeout(() => autopilotResume(), at - Date.now());
            // Codex is used up but Claude is here: ask (once per item) whether Claude should continue now.
            // No answer means it simply waits for the reset.
            const codexFull = (reading.limits?.windows ?? []).some(window => window.usedPercent >= DEFAULT_SWITCH_AT_PERCENT);
            const switched = pilot.switched ?? (pilot.switched = []);
            if (codexFull && !switched.includes(itemId) && locate('claude', options.env, options.platform, readMachineSettings(dir))) {
              switched.push(itemId);
              const question: AutopilotQuestion = {
                id: `q${Date.now().toString(36)}`, item: itemId, title, runId: outcome.runId, askedAt: new Date().toISOString(),
                question: ko ? `Codex 사용량이 다 되어 멈췄습니다. Claude는 아직 쓸 수 있습니다. 답이 없으면 ${when}에 Codex로 이어서 합니다.` : `Codex is used up. Claude is still available. With no answer it resumes with Codex at ${when}.`,
                options: ko
                  ? [{ label: 'Claude로 지금 이어서 하기', action: 'claude_now' }, { label: `${when}까지 기다렸다가 Codex로 하기`, action: 'wait' }, { label: '자동 진행 멈추기', action: 'stop' }]
                  : [{ label: 'Continue now with Claude', action: 'claude_now' }, { label: `Wait until ${when} for Codex`, action: 'wait' }, { label: 'Stop the autopilot', action: 'stop' }],
              };
              pilot.questions.push(question);
              void telegram.send(questionText(question, pilot.project, lang), { id: question.id, count: question.options.length });
              return;
            }
            void telegram.send(ko ? `Agent Desk · 사용량 한도에 걸렸습니다. ${when}에 ${itemId}를 이어서 합니다.` : `Agent Desk · usage limit reached. Resuming ${itemId} at ${when}.`);
          });
          return;
        }
        void telegram.send(itemDoneText(row, pilot.log.filter(entry => entry.status === 'completed' || entry.status === 'accepted').length, pilot.items.length, lang), undefined, true);
        if (result.status === 'completed') {
          if (!autopilotCommit(pilot, title, result, row)) return;
        } else if (pilot.options.supervise && pilot.state === 'running') {
          // not finished: the supervisor decides (retry, accept, revert, or ask the user) and the loop goes on
          autopilotResults.set(outcome.runId, result);
          row.note = ko ? '감독관이 판단하는 중입니다.' : 'The supervisor is deciding.';
          void autopilotSupervise(itemId, outcome.runId, result, row);
          return;
        } else if (pilot.options.untilEnd) {
          // not finished: leave an account in the item's memo and go on
          try { appendTodoNote(pilot.project, itemId, leftoverNote(outcome.runId, result as never, lang)); writeTodoNote(pilot.project, loadTodo(pilot.project), lang); } catch { /* the log still says it */ }
          row.note = ko ? '끝나지 않아 메모에 정리하고 다음으로 넘어갔습니다.' : 'Did not complete; noted in the memo, moved on.';
        }
        const next = afterRun(result.status, pilot.options, pilot.state === 'stopping');
        if (!next.go) { autopilotStop(next.reason ?? ''); return; }
        autopilotTimer = setTimeout(autopilotNext, 500);
      },
    }).then(runId => { row.runId = runId; }).catch(error => {
      row.status = 'failed';
      autopilotStop(ko ? `실행을 시작하지 못해 멈췄습니다: ${error instanceof Error ? error.message : String(error)}` : `Stopped: the run could not start: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  /** After a usage-limit wait: resume the interrupted run of the same item. */
  function autopilotResume(): void {
    const pilot = autopilot;
    autopilotTimer = null;
    if (!pilot || pilot.state !== 'waiting' || !pilot.resumeRun) return;
    if (active) { autopilotTimer = setTimeout(autopilotResume, 60_000); return; }
    // the limit question (if any) is settled once the run resumes, by an answer or by the reset
    for (const question of pilot.questions) if (question.answer === undefined && question.options.some(option => option.action === 'claude_now')) { question.answer = 2; question.via = 'reset'; }
    const { item: itemId, runId } = pilot.resumeRun;
    const item = loadTodo(pilot.project).items.find(entry => entry.id === itemId);
    pilot.state = 'running'; delete pilot.resumeAt; delete pilot.resumeRun;
    if (!item) { autopilotNext(); return; }
    autopilotRun(item.id, item.title, item.request, runId);
  }

  /** The plan's copy in the vault (specs/), which the roles read as a spec. A vault problem never blocks the list. */
  function writeTodoNote(project: string, plan: TodoPlan, lang: 'en' | 'ko'): void {
    try { const note = todoNoteText(plan, lang); writeNote(vaultOf(project), note.path, note.text); } catch { /* the list is the source */ }
  }

  /** Writes attached images (data URLs) to the data folder and returns their paths. */
  function saveImages(raw: unknown): string[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new HttpError(400, 'images must be a list');
    if (raw.length > MAX_IMAGES) throw new HttpError(400, `at most ${MAX_IMAGES} images`);
    const folder = path.join(dir, 'attachments', `${Date.now()}-${randomBytes(4).toString('hex')}`);
    return raw.map((item, index) => {
      const match = typeof item === 'string' ? /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(item) : null;
      if (!match) throw new HttpError(400, 'images must be PNG, JPEG, WebP or GIF data URLs');
      const bytes = Buffer.from(match[2]!, 'base64');
      if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(400, 'an image is larger than 5 MB');
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `image-${index + 1}${IMAGE_EXT[match[1]!]}`);
      fs.writeFileSync(file, bytes);
      return file;
    });
  }

  /** Tokens Agent Desk spent on Claude from this PC (Claude Code does not report the account's limit share). */
  function claudeUsage(): { last5h: number; last7d: number; runs5h: number } {
    const roleOf = (stepId: string, settings: Record<string, unknown>): string => {
      const step = stepId.split(/[#:]/)[0];
      if (step === 'build') return 'builder';
      if (step === 'review') return settings.review === 'self' ? 'builder' : 'verifier';
      if (step === 'research') return 'researcher';
      return 'lead';
    };
    const total = (sinceMs: number): { tokens: number; runs: number } => {
      const runs = new Set<number>();
      let tokens = 0;
      for (const row of withStore(store => store.usageSince(new Date(Date.now() - sinceMs).toISOString()))) {
        let settings: Record<string, unknown> = {};
        try { settings = row.settings ? JSON.parse(row.settings) as Record<string, unknown> : {}; } catch { /* old run */ }
        const runtimes = (settings.runtimes ?? {}) as Record<string, string>;
        if (runtimes[roleOf(row.stepId, settings)] === 'claude') { tokens += row.tokens; runs.add(row.runId); }
      }
      return { tokens, runs: runs.size };
    };
    const recent = total(5 * 3600_000);
    return { last5h: recent.tokens, runs5h: recent.runs, last7d: total(7 * 24 * 3600_000).tokens };
  }

  const projectDir = (value: unknown): string => {
    const project = typeof value === 'string' ? value : '';
    if (!path.isAbsolute(project) || !fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new HttpError(400, 'path must be an existing absolute folder');
    return project;
  };
  const vaultOf = (project: string): string => vaultRoot(project, loadProject(project).config.vault);
  const notWhileRunning = (project: string): void => { if (active && active.project === project) throw new HttpError(409, 'another run is active; wait for it to finish'); };

  function streamEvents(req: http.IncomingMessage, res: http.ServerResponse, runId: number, url: URL): void {
    const header = req.headers['last-event-id'];
    let last = Number(url.searchParams.get('afterSeq') ?? (typeof header === 'string' ? header : 0)) || 0;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    streams.add(res);
    let lastPending = '';
    const tick = (): void => {
      try {
        const { events, status } = withStore(store => ({ events: store.events(runId, last), status: store.getRun(runId)?.status ?? 'missing' }));
        for (const stored of events) { res.write(`id: ${stored.seq}\nevent: run-event\ndata: ${JSON.stringify(stored)}\n\n`); last = stored.seq; }
        const pending = JSON.stringify(active?.runId === runId ? pendingView() : null);
        if (pending !== lastPending) { lastPending = pending; res.write(`event: pending\ndata: ${pending}\n\n`); }
        if (status !== 'running' && !events.length) { res.write(`event: done\ndata: ${JSON.stringify({ status })}\n\n`); cleanup(); res.end(); }
      } catch { cleanup(); res.end(); }
    };
    const timer = setInterval(tick, pollMs);
    const cleanup = (): void => { clearInterval(timer); streams.delete(res); };
    req.on('close', cleanup);
    tick();
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, device: RemoteDevice | null = null): Promise<void> {
    const method = req.method ?? 'GET';
    const p = url.pathname;
    if (method === 'POST' && !tokenOk(req.headers['x-agent-desk-token'])) throw new HttpError(403, 'reload the page and try again');
    if (method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, activeRunId: active?.runId ?? null, pid: process.pid });
    if (method === 'GET' && p === '/api/state') {
      const saved = readMachineSettings(dataDirectory(options.env, options.platform));
      const installed = { codex: !!locate('codex', options.env, options.platform, saved), claude: !!locate('claude', options.env, options.platform, saved) };
      return send(res, 200, { csrf: token, active: activeView(), installed, remote: device ? { device: device.name } : null });
    }
    if (method === 'GET' && p === '/api/runs') {
      const project = url.searchParams.get('project') ?? undefined;
      return send(res, 200, { runs: withStore(store => store.listRuns(project, 100)).map(run => ({ ...run, request: redactSecrets(run.request), brief: run.brief ? redactSecrets(run.brief) : null })) });
    }
    const runMatch = /^\/api\/runs\/(\d+)(?:\/(events|revert))?$/.exec(p);
    if (runMatch) {
      const runId = Number(runMatch[1]);
      const sub = runMatch[2];
      if (method === 'GET' && !sub) {
        const detail = withStore(store => { const run = store.getRun(runId); return run ? { run, steps: store.steps(runId), usage: store.usage(runId), usageTotal: store.usageTotal(runId), report: store.getReport(runId), settings: store.getSettings(runId), feedback: store.getFeedback(runId) } : null; });
        if (!detail) throw new HttpError(404, 'run not found');
        return send(res, 200, { ...detail, run: { ...detail.run, request: redactSecrets(detail.run.request), brief: detail.run.brief ? redactSecrets(detail.run.brief) : null } });
      }
      if (method === 'GET' && sub === 'events') {
        if (!withStore(store => store.getRun(runId))) throw new HttpError(404, 'run not found');
        return streamEvents(req, res, runId, url);
      }
      if (method === 'POST' && sub === 'revert') {
        const body = await readBody(req);
        const row = withStore(store => store.getRun(runId));
        if (!row) throw new HttpError(404, 'run not found');
        if (row.status === 'running') throw new HttpError(409, 'run is still running');
        if (active) throw new HttpError(409, 'another run is active; wait for it to finish');
        const ignore = loadProject(row.project).config.ignore;
        const point = path.join(dir, 'restore', String(runId));
        const result = revertToRestorePoint(row.project, point, { ...(ignore ? { ignore } : {}), ...(body.yes === true ? {} : { dryRun: true }) });
        if (!result.ok) throw new HttpError(404, result.error ?? 'no restore point');
        return send(res, 200, { applied: body.yes === true, restore: result.restore, remove: result.remove });
      }
    }
    if (method === 'GET' && (p === '/api/quality' || p === '/api/quality/export')) {
      const project = url.searchParams.get('project') ?? undefined;
      const rows: QualityRow[] = withStore(store => store.qualityRows(project)).map(row => ({ ...row, request: redactSecrets(row.request), note: row.note ? redactSecrets(row.note) : null }));
      if (p === '/api/quality') return send(res, 200, { rows, summary: qualitySummary(rows) });
      const stamp = new Date().toISOString().slice(0, 10);
      if (url.searchParams.get('format') === 'json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="agent-desk-quality-${stamp}.json"`, 'Cache-Control': 'no-store' });
        return void res.end(JSON.stringify({ exportedAt: new Date().toISOString(), project: project ?? null, summary: qualitySummary(rows), rows }, null, 2));
      }
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="agent-desk-quality-${stamp}.csv"`, 'Cache-Control': 'no-store' });
      return void res.end(qualityCsv(rows));
    }
    if (method === 'POST' && p === '/api/feedback') {
      const body = await readBody(req);
      const runId = Number(body.runId);
      if (!Number.isInteger(runId)) throw new HttpError(400, 'runId must be a run number');
      const row = withStore(store => store.getRun(runId));
      if (!row) throw new HttpError(404, 'run not found');
      if (row.status === 'running') throw new HttpError(409, 'rate the run after it finishes');
      if (body.rating === 0) { withStore(store => store.clearFeedback(runId)); return send(res, 200, { feedback: null }); }
      if (body.rating !== 1 && body.rating !== -1) throw new HttpError(400, 'rating must be 1, -1 or 0 (clear)');
      const cause = body.cause === undefined || body.cause === null ? null : String(body.cause);
      if (cause !== null && !(FEEDBACK_CAUSES as readonly string[]).includes(cause)) throw new HttpError(400, `cause must be one of ${FEEDBACK_CAUSES.join(', ')}`);
      const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
      const target = text(body.target);
      if (target && (path.isAbsolute(target) || target.split(/[\\/]/).includes('..'))) throw new HttpError(400, 'target must be a path inside the project');
      const feedback = withStore(store => store.setFeedback({ runId, rating: body.rating as 1 | -1, cause: cause as FeedbackCause | null, target, note: text(body.note) }));
      return send(res, 200, { feedback });
    }
    if (method === 'POST' && p === '/api/history/delete') {
      // Forgets runs: one project's ({ project }) or every benchmark workspace's ({ benchWorkspaces: true }).
      // Only the dashboard history goes; project files and bench/results are not touched.
      const body = await readBody(req);
      const project = typeof body.project === 'string' ? body.project : null;
      if (!project && body.benchWorkspaces !== true) throw new HttpError(400, 'say which history to delete');
      if (active && (!project || active.project === project)) throw new HttpError(409, 'another run is active; wait for it to finish');
      const deleted = withStore(store => {
        const projects = project ? [project] : store.projects().map(entry => entry.project).filter(isBenchWorkspace);
        return store.deleteRuns(projects.flatMap(name => store.runIdsForProject(name)));
      });
      for (const id of deleted) fs.rmSync(path.join(dir, 'restore', String(id)), { recursive: true, force: true });
      return send(res, 200, { deleted: deleted.length });
    }
    if (method === 'POST' && p === '/api/runs') {
      const runId = await startRun(await readBody(req, MAX_RUN_BODY));
      return send(res, 202, { runId });
    }
    if (method === 'POST' && p === '/api/runs/active/cancel') {
      if (!active) throw new HttpError(409, 'no active run');
      active.controller.abort();
      return send(res, 202, { ok: true });
    }
    if (method === 'POST' && p === '/api/runs/active/answer') {
      const body = await readBody(req);
      if (!active?.pending) throw new HttpError(409, 'no question is waiting');
      if (typeof body.answer !== 'string') throw new HttpError(400, 'answer must be text');
      active.pending.resolve(body.answer);
      return send(res, 200, { ok: true });
    }
    if (method === 'GET' && p === '/api/project') {
      const project = url.searchParams.get('path') ?? '';
      if (!path.isAbsolute(project) || !fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new HttpError(400, 'path must be an existing absolute folder');
      const loaded = loadProject(project);
      const skills = checkSkills(project, loaded.config, loaded.roles);
      return send(res, 200, { config: loaded.config, mode: modeOf(loaded.config), errors: loaded.errors, warnings: loaded.warnings, memory: memoryFacts(loadMemory(project)).map(redactSecrets), skills: skills.skills.map(skill => ({ id: skill.id, description: skill.description })), skillFindings: skills.findings });
    }
    if (method === 'GET' && p === '/api/project/start') {
      const project = projectDir(url.searchParams.get('path'));
      return send(res, 200, { ...projectStart(project), hasRuns: withStore(store => store.listRuns(project, 1)).length > 0 });
    }
    if (method === 'POST' && p === '/api/project/verify') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      if (!Array.isArray(body.commands) || !body.commands.every((command: unknown) => typeof command === 'string')) throw new HttpError(400, 'commands must be a list of strings');
      const saved = setVerifyCommands(project, body.commands as string[]);
      return send(res, saved.ok ? 200 : 422, saved.ok ? { ok: true } : { ok: false, errors: saved.errors, error: saved.errors[0] });
    }
    if (method === 'POST' && p === '/api/project/overview') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
      if (!goal) throw new HttpError(400, 'goal is required');
      const rules = Array.isArray(body.rules) ? (body.rules as unknown[]).filter((rule): rule is string => typeof rule === 'string' && rule.trim().length > 0) : [];
      const lang = body.lang === 'ko' ? 'ko' : 'en';
      const vault = vaultOf(project);
      initVault(vault);
      const note = overviewNote({ goal, stack: typeof body.stack === 'string' ? body.stack : '', rules }, lang, new Date().toISOString().slice(0, 10));
      const written = writeNote(vault, note.path, note.text);
      if (!written.ok) throw new HttpError(400, written.error);
      // the rules also go into memory, so every role sees them from the first run
      const memory = rules.map(rule => recordDecision(project, vault, rule.trim(), { lang })).filter(result => !result.ok).map(result => ('error' in result ? result.error : ''));
      return send(res, 200, { ok: true, note: note.path, memoryErrors: memory });
    }
    if (method === 'GET' && p === '/api/project/files') return send(res, 200, projectFiles(projectDir(url.searchParams.get('path'))));
    if (method === 'POST' && p === '/api/project/files') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      if (body.kind !== 'config' && body.kind !== 'role' && body.kind !== 'skill') throw new HttpError(400, 'kind must be config, role or skill');
      const result = saveProjectFile(project, { kind: body.kind, ...(typeof body.id === 'string' ? { id: body.id } : {}), ...(typeof body.text === 'string' ? { text: body.text } : {}), ...(body.remove === true ? { remove: true } : {}) });
      return send(res, result.ok ? 200 : 422, result.ok ? { ok: true, warnings: result.warnings } : { ok: false, errors: result.errors, error: result.errors[0] });
    }
    if (method === 'POST' && p === '/api/project/init') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const saved = readMachineSettings(dir);
      const available = (['codex', 'claude'] as const).filter(kind => locate(kind, options.env, options.platform, saved));
      const draft = draftFromInspection(inspectProject(project), available);
      return send(res, 200, { written: writeDraft(project, draft), rationale: draft.rationale });
    }
    if (method === 'GET' && p === '/api/autopilot') return send(res, 200, { autopilot });
    if (method === 'POST' && p === '/api/autopilot/answer') {
      const body = await readBody(req);
      const choice = Number(body.choice);
      if (!Number.isInteger(choice) || choice < 1) throw new HttpError(400, 'choice must be a number from 1');
      const reply = autopilotAnswerQuestion(typeof body.question === 'string' ? body.question : null, choice, 'dashboard');
      return send(res, 200, { reply, autopilot });
    }
    if (method === 'GET' && p === '/api/telegram') return send(res, 200, telegram.status());
    if (method === 'POST' && p === '/api/telegram') {
      const body = await readBody(req);
      if (body.remove === true) { telegram.remove(); return send(res, 200, telegram.status()); }
      if (body.test === true) { const ok = await telegram.send('Agent Desk 알림 시험입니다. 이 메시지가 보이면 연결된 것입니다.'); return send(res, ok ? 200 : 422, { ...telegram.status(), ok }); }
      if (typeof body.token !== 'string') throw new HttpError(400, 'token is required');
      try { return send(res, 200, await telegram.configure(body.token)); } catch (error) { throw new HttpError(422, error instanceof Error ? error.message : String(error)); }
    }
    if (method === 'POST' && p === '/api/autopilot/start') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      if (active) throw new HttpError(409, `run ${active.runId} is still active`);
      if (autopilot && (autopilot.state === 'running' || autopilot.state === 'stopping' || autopilot.state === 'waiting')) throw new HttpError(409, 'autopilot is already running');
      const plan = loadTodo(project);
      const wanted = Array.isArray(body.items) ? body.items.filter((id): id is string => typeof id === 'string') : plan.items.filter(item => item.status !== 'done').map(item => item.id);
      const items = plan.items.filter(item => wanted.includes(item.id) && item.status !== 'done').map(item => item.id);
      if (!items.length) throw new HttpError(400, 'no open to-do items to run');
      const options: AutopilotOptions = { commit: body.commit !== false, push: body.push === true, untilEnd: body.untilEnd === true, supervise: body.supervise !== false, lang: body.lang === 'ko' ? 'ko' : 'en' };
      autopilot = { project, items, options, state: 'running', current: null, log: [], questions: [], queue: [], retries: {}, startedAt: new Date().toISOString() };
      autopilotNext();
      return send(res, 200, { autopilot });
    }
    if (method === 'POST' && p === '/api/autopilot/stop') {
      const body = await readBody(req);
      if (autopilot?.state === 'waiting') {
        if (body.resume === true) { if (autopilotTimer) clearTimeout(autopilotTimer); autopilotResume(); }
        else autopilotStop(autopilot.options.lang === 'ko' ? '사용자가 멈췄습니다.' : 'Stopped by the user.');
        return send(res, 200, { autopilot });
      }
      if (!autopilot || autopilot.state !== 'running') return send(res, 200, { autopilot });
      const ko = autopilot.options.lang === 'ko';
      if (body.now === true && active) { autopilot.state = 'stopping'; active.controller.abort(); }
      else if (active) autopilot.state = 'stopping';
      else autopilotStop(ko ? '사용자가 멈췄습니다.' : 'Stopped by the user.');
      return send(res, 200, { autopilot });
    }
    if (method === 'GET' && p === '/api/project/git') {
      // What would be committed, and the message the run's builder suggested (cleaned of attribution lines).
      const project = projectDir(url.searchParams.get('path'));
      const config = loadProject(project).config;
      const language = config.commit?.language ?? config.language ?? (url.searchParams.get('lang') === 'ko' ? 'ko' : 'en');
      const runId = Number(url.searchParams.get('runId'));
      const report = Number.isInteger(runId) && runId > 0 ? withStore(store => store.getReport(runId)) as { builder?: { commitMessage?: string; changedFiles?: string[] } } | null : null;
      const suggested = report?.builder?.commitMessage ? cleanCommitMessage(report.builder.commitMessage) : '';
      return send(res, 200, { ...gitInfo(project), language, push: config.commit?.push ?? true, suggested, suggestedProblems: suggested ? commitMessageProblems(suggested, language) : [], runFiles: report?.builder?.changedFiles ?? [] });
    }
    if (method === 'POST' && p === '/api/project/commit/suggest') {
      // One message for everything chosen: the single run's own message, or a short lead turn over the runs since
      // the last commit and the diff summary.
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const config = loadProject(project).config;
      const language = config.commit?.language ?? config.language ?? (body.lang === 'ko' ? 'ko' : 'en');
      const since = lastCommitTime(project);
      const runs = withStore(store => store.listRuns(project, 50)
        .filter(run => run.status !== 'running' && (!since || run.startedAt > new Date(since).toISOString()))
        .map(run => ({ run, report: store.getReport(run.id) as { builder?: { commitMessage?: string; changedFiles?: string[] } } | null }))
        .filter(entry => entry.report?.builder?.changedFiles?.length)
        .slice(0, 10)
        .map(entry => ({ id: entry.run.id, request: redactSecrets(entry.run.request), ...(entry.report?.builder?.commitMessage ? { message: entry.report.builder.commitMessage } : {}) })))
        .reverse();
      const files = Array.isArray(body.files) ? body.files.filter((file): file is string => typeof file === 'string') : [];
      const kind = planRuntimes(config).assignment.lead;
      let command: string | undefined;
      if (kind !== 'fake') {
        const found = locate(kind, options.env, options.platform, readMachineSettings(dir));
        if (!found) throw new HttpError(422, `${kind === 'codex' ? 'Codex' : 'Claude'} was not found`);
        command = found.path;
      }
      const result = await suggestCommitMessage({ project, runtime: options.createRuntime(kind, command), language, rules: commitRules(config, language), runs, diffStat: diffStat(project, files) });
      return send(res, result.ok ? 200 : 422, result);
    }
    if (method === 'POST' && p === '/api/project/commit') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const config = loadProject(project).config;
      const language = config.commit?.language ?? config.language ?? (body.lang === 'ko' ? 'ko' : 'en');
      const message = cleanCommitMessage(typeof body.message === 'string' ? body.message : '');
      const problems = commitMessageProblems(message, language);
      if (problems.length) return send(res, 422, { ok: false, error: problems[0], errors: problems });
      const files = Array.isArray(body.files) ? body.files.filter((file): file is string => typeof file === 'string') : [];
      const commit = commitFiles(project, files, message);
      if (!commit.ok) return send(res, 422, { ok: false, error: commit.output, commit });
      const push = body.push === true ? pushBranch(project) : null;
      return send(res, 200, { ok: true, commit, ...(push ? { push } : {}), info: gitInfo(project) });
    }
    if (method === 'GET' && p === '/api/remote') return send(res, 200, remoteView());
    if (method === 'POST' && p === '/api/remote') {
      const body = await readBody(req);
      if (typeof body.enable === 'boolean') { remoteAccess.setEnabled(body.enable); syncRemote(); await new Promise(resolve => setTimeout(resolve, 150)); }
      if (body.newCode === true) remoteAccess.newCode();
      if (typeof body.remove === 'string') remoteAccess.remove(body.remove);
      if (body.sendTelegram === true) {
        const view = remoteView();
        if (!view.url) throw new HttpError(409, 'the phone address is not ready');
        const ok = await telegram.send(`Agent Desk · 폰에서 대시보드 열기\n${view.url}\n\n(Tailscale 앱이 켜져 있어야 열립니다. 처음이면 PC에 보이는 연결 코드를 입력하세요.)`);
        if (!ok) throw new HttpError(422, 'Telegram is not linked');
      }
      return send(res, 200, remoteView());
    }
    if (method === 'GET' && p === '/api/db') {
      const project = projectDir(url.searchParams.get('path'));
      return send(res, 200, await dbView(project, url.searchParams.get('check') === '1'));
    }
    if (method === 'POST' && p === '/api/db') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      const machine = readMachineSettings(dir);
      const supa = machine.supabase ?? {};
      if (body.action === 'token') {
        if (device) throw new HttpError(403, 'this can only be done on the PC');
        const value = typeof body.token === 'string' ? body.token.trim() : '';
        if (!value) { delete supa.token; } else {
          // classic tokens start with sbp_; scoped tokens may look different, so only the shape is checked here and Supabase decides
          if (!/^[A-Za-z0-9_.-]{20,}$/.test(value)) throw new HttpError(422, 'that does not look like a Supabase access token');
          const ref = refFor(project);
          if (ref) { try { await new SupabaseDb({ token: value, ref, ...(options.supabaseFetch ? { fetch: options.supabaseFetch } : {}) }).project(); } catch (error) { throw new HttpError(422, error instanceof Error ? error.message : String(error)); } }
          supa.token = value;
        }
        machine.supabase = supa; writeMachineSettings(dir, machine);
        return send(res, 200, await dbView(project, false));
      }
      if (body.action === 'ref') {
        const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
        if (ref && !/^[a-z0-9]{20}$/.test(ref)) throw new HttpError(422, 'a project ref is 20 lowercase letters and digits');
        supa.refs = { ...supa.refs }; if (ref) supa.refs[path.resolve(project)] = ref; else delete supa.refs[path.resolve(project)];
        machine.supabase = supa; writeMachineSettings(dir, machine);
        return send(res, 200, await dbView(project, false));
      }
      if (dbBusy) throw new HttpError(409, 'a database step is already running');
      dbBusy = true;
      try { return send(res, 200, await dbAct(project, body)); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, `Supabase: ${error instanceof Error ? error.message : String(error)}`); }
      finally { dbBusy = false; }
    }
    if (method === 'GET' && p === '/api/preview') {
      const project = projectDir(url.searchParams.get('path'));
      return send(res, 200, previewView(project));
    }
    if (method === 'POST' && p === '/api/preview') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      if (body.action === 'stop') { preview.stop(); return send(res, 200, previewView(project)); }
      if (body.action === 'port') {
        if (device) throw new HttpError(403, 'this can only be done on the PC');
        const port = body.port === null ? null : Number(body.port);
        if (port !== null && (port === localPort || port === remotePort)) throw new HttpError(422, `port ${port} is the dashboard's own`);
        const saved = setPreviewPort(project, port);
        if (!saved.ok) throw new HttpError(422, saved.errors.join(' '));
        return send(res, 200, previewView(project));
      }
      if (body.action !== 'start') throw new HttpError(400, 'action must be start, stop or port');
      const plan = detectPreview(project, phoneHost());
      if (!plan) throw new HttpError(422, 'no way to start this project was found; set "preview": { "command": "..." } in .agent-desk/config.json');
      preview.start(project, plan, options.env, previewPort(project, plan));
      return send(res, 200, previewView(project));
    }
    if (method === 'GET' && p === '/api/project/checks') {
      return send(res, 200, loadChecks(projectDir(url.searchParams.get('path'))));
    }
    if (method === 'POST' && p === '/api/project/checks') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      try {
        if (body.op === 'add' && typeof body.text === 'string') return send(res, 200, addChecks(project, null, [body.text]).list);
        if (body.op === 'import') {
          // earlier runs' unverified lines, oldest first, so a list started today still has what is left to check
          const runs = withStore(store => store.listRuns(project, 200)).filter(run => run.status !== 'running').reverse();
          let added = 0;
          for (const run of runs) added += addChecks(project, run.id, checksFromReport(withStore(store => store.getReport(run.id)) as never)).added;
          return send(res, 200, { ...loadChecks(project), added });
        }
        if (body.op === 'edit' && typeof body.id === 'string') return send(res, 200, editCheck(project, { id: body.id, ...(typeof body.status === 'string' ? { status: body.status as CheckStatus } : {}), ...(typeof body.note === 'string' ? { note: body.note } : {}), ...(body.remove === true ? { remove: true } : {}) }));
      } catch (error) { throw new HttpError(422, error instanceof Error ? error.message : String(error)); }
      throw new HttpError(400, 'op must be add (with text), import or edit (with id)');
    }
    if (method === 'GET' && p === '/api/project/docs') {
      return send(res, 200, { files: listDocs(projectDir(url.searchParams.get('path'))) });
    }
    if (method === 'GET' && p === '/api/project/doc') {
      const read = readDoc(projectDir(url.searchParams.get('path')), url.searchParams.get('file') ?? '');
      if (!read.ok) throw new HttpError(404, read.error);
      return send(res, 200, { text: read.text });
    }
    if (method === 'GET' && p === '/api/project/todo') {
      return send(res, 200, loadTodo(projectDir(url.searchParams.get('path'))));
    }
    if (method === 'POST' && p === '/api/project/todo') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      const lang = body.lang === 'ko' ? 'ko' : 'en';
      const entries = (value: unknown): NewTodo[] => (Array.isArray(value) ? value.filter((item): item is NewTodo => !!item && typeof item === 'object' && typeof (item as NewTodo).title === 'string') : []);
      let plan: TodoPlan;
      try {
        if (body.op === 'add') plan = addTodoItems(project, entries(body.items));
        else if (body.op === 'replace') plan = replaceTodo(project, typeof body.goal === 'string' ? body.goal : '', entries(body.items));
        else if (body.op === 'run-note' && Number.isInteger(body.runId)) plan = noteRunInTodo(project, body.runId as number, Array.isArray(body.lines) ? body.lines.filter((line): line is string => typeof line === 'string') : [], lang);
        else if (body.op === 'edit' && typeof body.id === 'string') plan = editTodo(project, { id: body.id, ...(typeof body.status === 'string' ? { status: body.status as TodoStatus } : {}), ...(typeof body.title === 'string' ? { title: body.title } : {}), ...(typeof body.detail === 'string' ? { detail: body.detail } : {}), ...(typeof body.request === 'string' ? { request: body.request } : {}), ...(typeof body.phase === 'string' ? { phase: body.phase } : {}), ...(typeof body.note === 'string' ? { note: body.note } : {}), ...(body.remove === true ? { remove: true } : {}) });
        else throw new HttpError(400, 'op must be add, replace or edit (with id)');
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(422, error instanceof Error ? error.message : String(error));
      }
      writeTodoNote(project, plan, lang);
      return send(res, 200, plan);
    }
    if (method === 'POST' && p === '/api/project/todo/design') {
      // A design draft: one read-only model session, nothing written until the user saves it with op "replace".
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const kind = planRuntimes(loadProject(project).config).assignment.lead;
      let command: string | undefined;
      if (kind !== 'fake') {
        const found = locate(kind, options.env, options.platform, readMachineSettings(dir));
        if (!found) throw new HttpError(422, `${kind === 'codex' ? 'Codex' : 'Claude'} was not found`);
        command = found.path;
      }
      const result = await runDesign({ project, runtime: options.createRuntime(kind, command), brief: typeof body.brief === 'string' ? body.brief : '', language: body.language === 'ko' ? 'ko' : 'en' });
      return send(res, result.ok ? 200 : 422, result);
    }
    if (method === 'POST' && p === '/api/project/team-draft') {
      // AI draft of role rules and project skills: one read-only model session, nothing written.
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const kind = planRuntimes(loadProject(project).config).assignment.lead;
      let command: string | undefined;
      if (kind !== 'fake') {
        const found = locate(kind, options.env, options.platform, readMachineSettings(dir));
        if (!found) throw new HttpError(422, `${kind === 'codex' ? 'Codex' : 'Claude'} was not found`);
        command = found.path;
      }
      const result = await runTeamDraft({ project, runtime: options.createRuntime(kind, command), language: body.language === 'ko' ? 'ko' : 'en' });
      return send(res, result.ok ? 200 : 422, { ...result, runtime: kind });
    }
    if (method === 'POST' && p === '/api/project/team-draft/apply') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const rules = body.rules && typeof body.rules === 'object' ? body.rules : {};
      const skills = Array.isArray(body.skills) ? body.skills : [];
      const result = applyTeamDraft(project, { rules, skills });
      return send(res, result.errors.length && !result.written.length ? 422 : 200, result);
    }
    if (method === 'POST' && p === '/api/project/memory') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      // "facts": the whole edited list (dashboard memory tab). "fact": one entry added from a run.
      if (body.facts !== undefined) {
        if (!Array.isArray(body.facts) || !body.facts.every((fact: unknown) => typeof fact === 'string')) throw new HttpError(400, 'facts must be a list of strings');
        const replaced = replaceMemory(project, body.facts as string[]);
        return send(res, replaced.ok ? 200 : 422, replaced.ok ? { ok: true, chars: replaced.chars } : { ok: false, errors: replaced.errors, error: replaced.errors[0] });
      }
      notWhileRunning(project);
      const fact = typeof body.fact === 'string' ? body.fact : '';
      const runId = typeof body.runId === 'number' && Number.isInteger(body.runId) ? body.runId : undefined;
      // With a vault, the fact is added through its inbox note (or a new decision note), so it keeps its source.
      const vault = vaultOf(project);
      const recorded = recordDecision(project, vault, fact, { ...(runId !== undefined ? { run: runId } : {}), ...(runId !== undefined && findRunNote(vault, runId) ? { runNote: findRunNote(vault, runId)! } : {}), lang: body.lang === 'ko' ? 'ko' : 'en' });
      if (!recorded.ok) { const result = addMemory(project, fact); if (!result.ok) throw new HttpError(400, result.error); }
      return send(res, 200, { ok: true });
    }
    if (method === 'GET' && p === '/api/notes') {
      const project = projectDir(url.searchParams.get('path'));
      const vault = vaultOf(project);
      initVault(vault);
      const lang = url.searchParams.get('lang') === 'ko' ? 'ko' : 'en';
      try { syncTeamNotes(project, vault, loadProject(project), { usage: withStore(store => skillUsage(store, project, vault)), lang }); } catch { /* the notes still list */ }
      const notes = listNotes(vault);
      const rel = path.relative(project, vault).split(path.sep).join('/');
      return send(res, 200, { root: vault, inProject: rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null, notes: notes.map(note => ({ path: note.path, title: note.title, folder: note.folder, tags: note.tags, links: note.links, status: typeof note.frontmatter.status === 'string' ? note.frontmatter.status : null, generated: note.frontmatter.generated === 'true', type: typeof note.frontmatter.type === 'string' ? note.frontmatter.type : null, mtimeMs: note.mtimeMs })), graph: buildGraph(notes) });
    }
    if (method === 'GET' && p === '/api/notes/read') {
      const project = projectDir(url.searchParams.get('project'));
      const vault = vaultOf(project);
      const read = readNote(vault, url.searchParams.get('path') ?? '');
      if ('error' in read) throw new HttpError(read.error === 'note not found' ? 404 : 400, read.error);
      const backlinks = listNotes(vault).filter(note => note.links.some(link => link.resolved === read.path)).map(note => note.path);
      return send(res, 200, { ...read, backlinks });
    }
    if (method === 'POST' && p === '/api/notes/import') {
      const body = await readBody(req);
      const project = projectDir(body.project);
      notWhileRunning(project);
      const vault = vaultOf(project);
      initVault(vault);
      const lang = body.lang === 'ko' ? 'ko' : 'en';
      const imported = withStore(store => importHistory(store, project, vault, lang));
      try { syncTeamNotes(project, vault, loadProject(project), { usage: withStore(store => skillUsage(store, project, vault)), lang }); } catch { /* counted above */ }
      return send(res, 200, imported);
    }
    if (method === 'POST' && (p === '/api/notes/write' || p === '/api/notes/move' || p === '/api/notes/trash' || p === '/api/notes/approve')) {
      const body = await readBody(req);
      const project = projectDir(body.project);
      const vault = vaultOf(project);
      const notePath = typeof body.path === 'string' ? body.path : '';
      if (p === '/api/notes/write') {
        if (typeof body.text !== 'string') throw new HttpError(400, 'text must be a string');
        const written = writeNote(vault, notePath, body.text, { ...(body.create === true ? { create: true } : {}), ...(typeof body.expectedMtimeMs === 'number' ? { expectedMtimeMs: body.expectedMtimeMs } : {}) });
        if (!written.ok) throw new HttpError(written.conflict ? 409 : 400, written.error);
        return send(res, 200, written);
      }
      if (p === '/api/notes/move') {
        const moved = moveNote(vault, notePath, typeof body.to === 'string' ? body.to : '');
        if (!moved.ok) throw new HttpError(400, moved.error);
        return send(res, 200, moved);
      }
      if (p === '/api/notes/trash') {
        const gone = trashNote(vault, notePath);
        if (!gone.ok) throw new HttpError(400, gone.error);
        return send(res, 200, { ok: true });
      }
      notWhileRunning(project);
      const approved = approveProposal(project, vault, notePath);
      if (!approved.ok) throw new HttpError(400, approved.error);
      return send(res, 200, approved);
    }
    if (method === 'GET' && p === '/api/project/memory') {
      const project = projectDir(url.searchParams.get('path'));
      return send(res, 200, { facts: memoryFacts(loadMemory(project)), maxChars: MEMORY_MAX_CHARS });
    }
    if (method === 'POST' && p === '/api/project/clone') {
      const body = await readBody(req);
      if (typeof body.url !== 'string' || typeof body.parent !== 'string') throw new HttpError(400, 'url and parent are required');
      const result = await cloneProject({ url: body.url, parent: body.parent, ...(typeof body.name === 'string' ? { name: body.name } : {}), ...(typeof body.branch === 'string' ? { branch: body.branch } : {}), install: body.install === true }, options.env);
      // a clone that succeeded is reported as success even if a later step (branch, install) failed: the folder is usable
      return send(res, result.path ? 200 : 422, { ...result, steps: result.steps.map(step => ({ ...step, command: redactSecrets(step.command), output: redactSecrets(step.output) })) });
    }
    if (method === 'POST' && p === '/api/pick-folder') {
      const body = await readBody(req);
      const start = typeof body.start === 'string' && path.isAbsolute(body.start) && fs.existsSync(body.start) ? body.start : '';
      const title = typeof body.title === 'string' ? body.title.slice(0, 100) : 'Select project folder';
      const result = await (options.pickFolder ?? ((startPath, label) => pickFolderNative(options.platform, startPath, label, options.env)))(start, title);
      if (result.supported && result.path && (!path.isAbsolute(result.path) || !fs.existsSync(result.path))) throw new HttpError(400, 'the chosen folder does not exist');
      return send(res, 200, result);
    }
    if (method === 'GET' && p === '/api/bench') return send(res, 200, { summaries: options.benchDir ? summarizeBench(options.benchDir) : [] });
    if (method === 'GET' && p === '/api/models') return send(res, 200, await modelChoices());
    if (method === 'GET' && p === '/api/usage') return send(res, 200, { ...await codexLimits(), claude: claudeUsage() });
    if (method === 'GET' && p === '/api/fs') return send(res, 200, listFolder(url.searchParams.get('path') ?? ''));
    if (method === 'GET' && !p.startsWith('/api/') && options.staticDir) return serveStatic(res, p);
    throw new HttpError(404, 'not found');
  }

  let limitsCache: { at: number; value: { limits: Limits | null; reason?: string } } | null = null;
  /** Codex 5-hour account usage. Starts a short-lived Codex process, so the answer is cached for 20 seconds. */
  async function codexLimits(): Promise<{ limits: Limits | null; reason?: string }> {
    if (limitsCache && Date.now() - limitsCache.at < 20_000) return limitsCache.value;
    let value: { limits: Limits | null; reason?: string };
    try {
      let read = options.readRateLimits;
      if (!read) {
        const found = locate('codex', options.env, options.platform, readMachineSettings(dir));
        if (!found) throw new Error('Codex was not found');
        const runtime = options.createRuntime('codex', found.path) as Runtime & { readRateLimits?: () => Promise<unknown> };
        if (!runtime.readRateLimits) throw new Error('this runtime cannot report usage');
        read = () => runtime.readRateLimits!();
      }
      const limits = normalizeRateLimits(await read());
      value = limits.status === 'available' ? { limits } : { limits: null, reason: 'Codex did not report usage' };
    } catch (error) { value = { limits: null, reason: error instanceof Error ? error.message : String(error) }; }
    limitsCache = { at: Date.now(), value };
    return value;
  }

  let modelsCache: { at: number; value: unknown } | null = null;
  /** Models to choose per role and runtime. The Codex list comes from the account (cached 10 minutes); the default shown
   *  is the account default, or else the model last seen running. */
  async function modelChoices(): Promise<{ codex: { models: ModelChoice[]; default: string | null; reason?: string }; claude: { models: ModelChoice[]; default: string | null } }> {
    if (modelsCache && Date.now() - modelsCache.at < 600_000) return modelsCache.value as Awaited<ReturnType<typeof modelChoices>>;
    const last = withStore(store => store.lastModels());
    let codex: ModelChoice[] = [];
    let reason: string | undefined;
    try {
      let list = options.listCodexModels;
      if (!list) {
        const found = locate('codex', options.env, options.platform, readMachineSettings(dir));
        if (!found) throw new Error('Codex was not found');
        const runtime = options.createRuntime('codex', found.path) as Runtime & { listModels?: () => Promise<ModelChoice[]> };
        if (!runtime.listModels) throw new Error('this runtime cannot list models');
        list = () => runtime.listModels!();
      }
      codex = await list();
      if (!codex.length) reason = 'Codex returned no models';
    } catch (error) { reason = error instanceof Error ? error.message : String(error); }
    const value = {
      codex: { models: codex, default: codex.find(model => model.isDefault)?.id ?? last.codex ?? null, ...(reason ? { reason } : {}) },
      claude: { models: CLAUDE_MODELS, default: last.claude ?? null },
    };
    if (!reason) modelsCache = { at: Date.now(), value };
    return value;
  }

  /** Folder picker for the dashboard: subfolders only, never file names or contents. An empty path lists the roots (drives on Windows). */
  function listFolder(requested: string): { path: string; parent: string | null; home: string; entries: { name: string; path: string; isProject: boolean }[] } {
    const home = os.homedir();
    if (requested === '') {
      const roots = options.platform === 'win32'
        ? Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`).filter(root => fs.existsSync(root))
        : ['/'];
      return { path: '', parent: null, home, entries: roots.map(root => ({ name: root, path: root, isProject: false })) };
    }
    if (!path.isAbsolute(requested)) throw new HttpError(400, 'path must be absolute');
    let names: fs.Dirent[];
    try { names = fs.readdirSync(requested, { withFileTypes: true }); } catch { throw new HttpError(400, 'cannot open this folder'); }
    const entries = names
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 500)
      .map(name => {
        const full = path.join(requested, name);
        return { name, path: full, isProject: fs.existsSync(path.join(full, '.agent-desk')) || fs.existsSync(path.join(full, '.git')) || fs.existsSync(path.join(full, 'package.json')) };
      });
    const parent = path.dirname(requested);
    return { path: requested, parent: parent === requested ? '' : parent, home, entries };
  }

  function serveStatic(res: http.ServerResponse, urlPath: string): void {
    const root = path.resolve(options.staticDir!);
    let relative: string;
    try { relative = decodeURIComponent(urlPath); } catch { throw new HttpError(400, 'bad path'); }
    if (relative.includes('\0')) throw new HttpError(400, 'bad path');
    let file = path.resolve(root, `.${relative}`);
    if (file !== root && !file.startsWith(root + path.sep)) throw new HttpError(404, 'not found');
    const isFile = (candidate: string): boolean => { try { return fs.statSync(candidate).isFile(); } catch { return false; } };
    if (!isFile(file)) {
      // Single-page app: unknown paths without an extension get the shell; missing assets stay 404.
      if (path.extname(relative)) throw new HttpError(404, 'not found');
      file = path.join(root, 'index.html');
      if (!isFile(file)) throw new HttpError(404, 'The dashboard is not built. Run "npm run web:build" first.');
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600' });
    fs.createReadStream(file).pipe(res);
  }

  const handle = (req: http.IncomingMessage, res: http.ServerResponse, onPhone: boolean): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    const fail = (error: unknown): void => {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof HttpError) return send(res, error.status, { error: error.message });
      send(res, 500, { error: 'internal error' });
    };
    if (!onPhone) {
      if (req.headers.host !== host) return send(res, 403, { error: 'use the local address' });
      if (req.headers.origin && req.headers.origin !== origin) return send(res, 403, { error: 'requests from other sites are not allowed' });
      route(req, res, new URL(req.url ?? '/', origin)).catch(fail);
      return;
    }
    // the phone listener: its own address (or the MagicDNS name) only, and only paired devices past the shell
    if (!remoteAddress || !remoteHostOk(req.headers.host, remoteAddress, remotePort)) return send(res, 403, { error: 'use the Tailscale address' });
    const base = `http://${req.headers.host}`;
    if (req.headers.origin && req.headers.origin !== base) return send(res, 403, { error: 'requests from other sites are not allowed' });
    const url = new URL(req.url ?? '/', base);
    const method = req.method ?? 'GET';
    const device = remoteAccess.device(req.headers.cookie);
    if (!device) {
      if (method === 'POST' && url.pathname === '/api/remote/pair') { pairDevice(req, res).catch(fail); return; }
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'pair this device first', pair: true });
      if (method === 'GET' && options.staticDir) { try { serveStatic(res, url.pathname); } catch (error) { fail(error); } return; }
      return send(res, 403, { error: 'pair this device first' });
    }
    if (PC_ONLY.some(prefix => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) return send(res, 403, { error: 'this can only be done on the PC' });
    route(req, res, url, device).catch(fail);
  };
  const server = http.createServer((req, res) => handle(req, res, false));

  // ---- the phone listener (Tailscale) ----
  const remoteAccess = new RemoteAccess({
    load: () => { const saved = readMachineSettings(dir).remote; return { enabled: saved?.enabled ?? false, devices: saved?.devices ?? [] }; },
    save: next => { const machine = readMachineSettings(dir); machine.remote = next; writeMachineSettings(dir, machine); },
  });
  let remoteServer: http.Server | null = null;
  let remoteAddress: string | null = null;
  let remotePort = 0;
  let remoteError: string | null = null;
  let localPort = 0;
  let remoteTimer: ReturnType<typeof setInterval> | null = null;
  const findAddress = (): string | null => (options.remoteAddress ? options.remoteAddress() : tailscaleAddress());
  /** Opens, moves or closes the phone listener to match the setting and the current Tailscale address. */
  function syncRemote(): void {
    const wanted = remoteAccess.settings().enabled;
    const address = wanted ? findAddress() : null;
    if (remoteServer && (!wanted || address !== remoteAddress)) {
      const old = remoteServer;
      remoteServer = null; remoteAddress = null;
      old.close(); old.closeAllConnections();
    }
    if (!wanted || !address || remoteServer || !localPort) return;
    const listener = http.createServer((req, res) => handle(req, res, true));
    remoteServer = listener; remoteAddress = address;
    listener.once('error', error => { if (remoteServer === listener) { remoteServer = null; remoteAddress = null; } remoteError = error.message; });
    listener.listen(options.remotePort ?? localPort, address, () => { remotePort = (listener.address() as AddressInfo).port; remoteError = null; });
  }
  const phoneHost = (): string | null => (remoteAccess.settings().enabled ? remoteAddress ?? findAddress() : null);
  function remoteView() {
    const settings = remoteAccess.settings();
    const detected = findAddress();
    return {
      enabled: settings.enabled,
      tailscale: detected,
      listening: !!remoteServer && remotePort > 0,
      url: remoteServer && remoteAddress && remotePort ? `http://${remoteAddress}:${remotePort}` : null,
      error: remoteError,
      pairing: remoteAccess.pending(),
      devices: settings.devices.map(device => ({ id: device.id, name: device.name, createdAt: device.createdAt, lastSeen: device.lastSeen ?? null })),
      telegram: telegram.status().linked,
    };
  }
  async function pairDevice(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req);
    const result = remoteAccess.pair(typeof body.code === 'string' ? body.code : '', typeof body.name === 'string' ? body.name : '');
    if (!result.ok) throw new HttpError(403, result.error);
    res.setHeader('Set-Cookie', `${DEVICE_COOKIE}=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
    void telegram.send(`Agent Desk · 새 기기가 연결되었습니다: ${result.device.name}\n모르는 기기라면 PC의 "폰에서 보기"에서 지우세요.`);
    send(res, 200, { ok: true, device: result.device.name });
  }

  // ---- the project's Supabase database: status, backup, apply in one checked transaction, rollback ----
  let dbBusy = false;
  const refFor = (project: string): string | null => readMachineSettings(dir).supabase?.refs?.[path.resolve(project)] ?? detectRef(project);
  function dbClient(project: string): SupabaseDb {
    const token = readMachineSettings(dir).supabase?.token;
    const ref = refFor(project);
    if (!token) throw new HttpError(409, 'add a Supabase access token first');
    if (!ref) throw new HttpError(409, 'the Supabase project ref was not found; enter it');
    return new SupabaseDb({ token, ref, ...(options.supabaseFetch ? { fetch: options.supabaseFetch } : {}) });
  }
  const backupDir = (ref: string): string => path.join(dir, 'db-backups', ref);
  function backups(ref: string | null): { file: string; takenAt: string }[] {
    if (!ref) return [];
    try { return fs.readdirSync(backupDir(ref)).filter(file => file.endsWith('.json')).sort().reverse().slice(0, 20).map(file => ({ file: path.join(backupDir(ref), file), takenAt: fs.statSync(path.join(backupDir(ref), file)).mtime.toISOString() })); } catch { return []; }
  }
  async function dbView(project: string, check: boolean) {
    const supa = readMachineSettings(dir).supabase;
    const ref = refFor(project);
    const view: Record<string, unknown> = {
      hasMigrations: hasMigrations(project), tokenSet: !!supa?.token, ref,
      refSource: supa?.refs?.[path.resolve(project)] ? 'saved' : ref ? 'detected' : null,
      files: listMigrations(project).map(migration => ({ version: migration.version, name: migration.name, hasCheck: !!migration.check, hasRollback: !!migration.rollback })),
      backups: backups(ref),
    };
    if (check && supa?.token && ref) {
      try {
        const db = dbClient(project);
        view.project = await db.project();
        if ((view.project as { status: string }).status === 'ACTIVE_HEALTHY') view.migrations = await db.status(listMigrations(project));
      } catch (error) { view.error = error instanceof Error ? error.message : String(error); }
    }
    return view;
  }
  async function dbAct(project: string, body: Record<string, unknown>) {
    const db = dbClient(project);
    const ref = refFor(project)!;
    const migrations = listMigrations(project);
    const say = (text: string): void => { void telegram.send(`Agent Desk · DB (${ref})\n${text}`, undefined, true); };
    const state = await db.status(migrations);
    const byVersion = new Map(state.map(entry => [entry.version, entry]));
    const log: string[] = [];
    if (body.action === 'mark') {
      // migrations applied by hand earlier: those whose check passes, plus (when the user says so) every unknown one up to a version
      const upTo = typeof body.upTo === 'string' ? body.upTo : null;
      const picked = migrations.filter(migration => { const entry = byVersion.get(migration.version)!; return entry.how === 'check' || (upTo !== null && entry.state === 'unknown' && migration.version <= upTo); });
      if (!picked.length) return { ok: true, log: ['nothing to mark'], migrations: state };
      await db.query(markSql(picked));
      log.push(`marked as applied: ${picked.map(migration => migration.version).join(', ')}`);
      return { ok: true, log, migrations: await db.status(migrations) };
    }
    const apply = async (version: string): Promise<boolean> => {
      const migration = migrations.find(entry => entry.version === version);
      const entry = byVersion.get(version);
      if (!migration || !entry) { log.push(`${version}: not found`); return false; }
      if (entry.state === 'applied') { log.push(`${version}: already applied (${entry.how}); skipped`); return true; }
      const earlier = state.filter(other => other.version < version && other.state !== 'applied');
      if (earlier.length) { log.push(`${version}: earlier migrations are not applied yet (${earlier.map(other => other.version).join(', ')}); apply or mark them first`); return false; }
      const plan = applySql(migration, null);
      if ('error' in plan) { log.push(`${version}: ${plan.error}`); return false; }
      // the state before, saved on this PC
      let saved: Record<string, unknown>;
      try { saved = await db.backup(migration); }
      catch (error) { log.push(`${version}: the backup could not be taken, so nothing was applied: ${error instanceof Error ? error.message : String(error)}`); say(`❌ ${version} 백업 실패로 적용하지 않았습니다.`); return false; }
      fs.mkdirSync(backupDir(ref), { recursive: true });
      const file = path.join(backupDir(ref), `${new Date().toISOString().replace(/[:.]/g, '-')}_${version}.json`);
      fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
      log.push(`${version}: backup saved (${path.basename(file)})`);
      const withBackup = applySql(migration, path.basename(file));
      try { await db.query((withBackup as { sql: string }).sql); }
      catch (error) { log.push(`${version}: not applied, the database is unchanged: ${error instanceof Error ? error.message : String(error)}`); say(`❌ ${version} ${migration.name} 적용 실패, DB는 그대로입니다.`); return false; }
      entry.state = 'applied';
      log.push(`${version}: applied and checked`);
      say(`✅ ${version} ${migration.name} 적용 완료 (백업 저장됨)`);
      return true;
    };
    if (body.action === 'apply' && typeof body.version === 'string') { const ok = await apply(body.version); return { ok, log, migrations: await db.status(migrations) }; }
    if (body.action === 'apply-pending') {
      let ok = true;
      for (const entry of state.filter(item => item.state !== 'applied')) { if (!(await apply(entry.version))) { ok = false; break; } }
      if (ok && !log.length) log.push('nothing to apply');
      return { ok, log, migrations: await db.status(migrations) };
    }
    if (body.action === 'rollback' && typeof body.version === 'string') {
      const version = body.version;
      const migration = migrations.find(entry => entry.version === version);
      const entry = byVersion.get(version);
      if (!migration || !entry || entry.state !== 'applied') throw new HttpError(409, `${version} is not applied`);
      const later = state.filter(other => other.version > version && other.state === 'applied');
      if (later.length) throw new HttpError(409, `roll back the later ones first (${later.map(other => other.version).join(', ')})`);
      const plan = rollbackSql(migration);
      if ('error' in plan) throw new HttpError(422, plan.error);
      try { await db.query(plan.sql); }
      catch (error) { log.push(`${version}: rollback failed, the database is unchanged: ${error instanceof Error ? error.message : String(error)}`); say(`❌ ${version} 되돌리기 실패, DB는 그대로입니다.`); return { ok: false, log, migrations: await db.status(migrations) }; }
      log.push(`${version}: rolled back`);
      say(`↩️ ${version} ${migration.name} 되돌림`);
      return { ok: true, log, migrations: await db.status(migrations) };
    }
    throw new HttpError(400, 'action must be token, ref, mark, apply, apply-pending or rollback');
  }

  // ---- preview: the project's dev server or Expo, started from the dashboard ----
  const preview = new PreviewProcess(options.platform, path.join(dir, 'preview.json'));
  function previewView(project: string) {
    const state = preview.state();
    const mine = !!state.project && path.resolve(state.project).toLowerCase() === path.resolve(project).toLowerCase();
    const host = phoneHost();
    const shown = mine ? state : { ...preview.state(), project: null, status: 'idle' as const, command: null, kind: null, source: null, urls: [], log: [], exitCode: null, startedAt: null };
    const forPhone = (address: string): string => (host ? address.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?=[:/]|$)/, `$1${host}`) : address);
    return {
      plan: detectPreview(project, host),
      port: previewPort(project, detectPreview(project, host)),
      portChosen: (() => { const loaded = loadProject(project).config.preview; return loaded?.port ?? null; })(),
      state: shown,
      otherProject: !mine && state.status !== 'idle' && state.status !== 'exited' ? state.project : null,
      phoneHost: host,
      phoneUrls: shown.urls.map(forPhone),
    };
  }

  return {
    token,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 4317, '127.0.0.1', () => {
        const port = (server.address() as AddressInfo).port;
        host = `127.0.0.1:${port}`;
        origin = `http://${host}`;
        localPort = port;
        // runs left "running" by a dashboard that stopped (an update, a restart, a crash) are marked interrupted, so they can be resumed
        try { const left = withStore(store => store.recoverInterrupted()); if (left.length) console.log(`runs marked interrupted after a restart: ${left.join(', ')}`); } catch { /* the list shows them as running until then */ }
        resolve({ port, token });
        telegram.start();
        syncRemote();
        // a preview the previous dashboard left running would hold its port
        try { preview.cleanupLeftover(); } catch { /* the next start tries again */ }
        // Tailscale may come up (or change address) after the dashboard did
        remoteTimer = setInterval(syncRemote, 60_000);
        remoteTimer.unref();
      });
    }),
    close: () => new Promise(resolve => {
      telegram.stop();
      preview.stop();
      if (remoteTimer) clearInterval(remoteTimer);
      if (remoteServer) { remoteServer.close(); remoteServer.closeAllConnections(); remoteServer = null; }
      if (autopilotTimer) clearTimeout(autopilotTimer);
      active?.controller.abort();
      for (const stream of streams) stream.end();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
