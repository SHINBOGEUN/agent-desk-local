// Thin client for the local Agent Desk server. Every POST carries the per-start token from /api/state.

import type { BenchSummary, FeedbackCause, RuntimeMode, StoredEvent } from './model.ts';

export interface RunRow {
  id: number;
  project: string;
  request: string;
  workflow: string | null;
  status: string;
  reason: string | null;
  brief: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface Pending { question: string; options?: string[] }
export interface ActiveRun { runId: number; project: string; request: string; pending: Pending | null }
export interface ServerState { csrf: string; active: ActiveRun | null; installed?: { codex: boolean; claude: boolean }; remote?: { device: string } | null }
export interface RunReport {
  answer?: { answer: string; sources: string[]; headline?: string; next?: NextStep[] };
  builder?: { summary: string; changedFiles: string[]; commandsRun: { command: string; exitCode: number }[]; requirements: { id: string; status: string; evidence: string }[]; unverified: string[] };
  plan?: { approach: string; steps: string[]; files: string[]; risks: string[] };
  research?: { angle: string; summary: string; findings: { claim: string; evidence: string }[]; sources: string[] }[];
  review?: { verdict: string; blocking: { file?: string; line?: number; reason: string; evidence: string }[]; optional: string[] };
  reviewSkipped?: string;
  requirements?: { id: string; text: string }[];
  warnings?: string[];
  unverified?: string[];
  failureType?: string;
  redo?: number;
  restorePoint?: { files: number; bytes: number };
  memorySuggestions?: string[];
  skillsRead?: { step: string; role: string; skill: string }[];
  resume?: { step: string; redo: number; note: string };
  attempts?: { attempt: number; summary: string; changedFiles: string[]; sentBackFor: string[] }[];
}

export interface RunDetail {
  run: RunRow;
  steps: { step: string; role: string; ok: boolean | null; detail: string | null }[];
  usage: { stepId: string; turn: number; usage: { totalTokens: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number } }[];
  usageTotal: number;
  report: RunReport | null;
  settings?: RunSettings | null;
  feedback?: Feedback | null;
}

export interface ModelChoice { id: string; label: string; isDefault: boolean }
export interface NoteLinkView { target: string; resolved: string | null }
export interface NoteRow { path: string; title: string; folder: string; tags: string[]; links: NoteLinkView[]; status: string | null; type: string | null; generated?: boolean; mtimeMs: number }
export interface NotesInfo {
  root: string;
  /** The vault's path inside the project, or null when it lives elsewhere (a central Obsidian vault). */
  inProject: string | null;
  notes: NoteRow[];
  graph: { nodes: { id: string; title: string; folder: string; kind: 'note' | 'missing'; links: number }[]; edges: { from: string; to: string }[] };
}
export interface ModelChoices { codex: { models: ModelChoice[]; default: string | null; reason?: string }; claude: { models: ModelChoice[]; default: string | null } }

export interface Feedback { runId: number; rating: 1 | -1; cause: FeedbackCause | null; target: string | null; note: string | null; at: string }
export interface QualityRow { runId: number; project: string; request: string; workflow: string | null; status: string; startedAt: string; tokens: number; redo: number; rejectedReports: number; rating: 1 | -1 | null; cause: FeedbackCause | null; target: string | null; note: string | null }
export interface QualitySummary { runs: number; rated: number; up: number; down: number; approval: number | null; byCause: Record<string, number>; targets: { target: string; count: number }[]; byWorkflow: { workflow: string; runs: number; up: number; down: number }[]; meanTokensUp: number | null; meanTokensDown: number | null; rejectedReports: number; redoRuns: number }

/** What a run started with (recorded by the server). */
export interface RunSettings { mode?: string | null; runtimes?: Record<string, string>; fallback?: string; review?: string; verify?: string[]; skills?: Record<string, string[]>; images?: number; resumeOf?: number; noSkills?: boolean; notes?: string[] }
export interface ProjectFiles { config: { exists: boolean; text: string }; roles: Record<string, { exists: boolean; text: string }>; skills: { id: string; text: string }[] }
export interface SaveReply { ok: boolean; warnings?: string[]; errors?: string[] }
export interface ProjectConfigView { mode?: string; runtimes?: { primary?: string; review?: string }; verify?: string[]; review?: string; skills?: string[]; limits?: { redo?: number; tokens?: number; minutes?: number; codexUsagePercent?: number } }
export interface ProjectInfo { config: ProjectConfigView; mode?: string | null; errors: string[]; warnings: string[]; memory: string[]; skills: { id: string; description: string }[]; skillFindings: { level: string; skill: string; message: string }[] }
export interface LimitWindowView { kind: string; windowDurationMins: number | null; usedPercent: number; remainingPercent: number; resetsAt: number | null }
export interface UsageInfo { limits: { windows: LimitWindowView[]; checkedAt: string } | null; reason?: string; claude?: { last5h: number; last7d: number; runs5h: number } }
export interface StartRequest { project: string; request: string; runtime?: 'codex' | 'claude'; mode?: RuntimeMode; images?: string[]; resumeOf?: number; review?: 'always' | 'auto' | 'never' | 'self'; language?: 'en' | 'ko'; verify?: string[]; todoId?: string }
export interface RevertPlan { applied: boolean; restore: string[]; remove: string[] }

export interface ProjectStartInfo { kind: 'new' | 'existing'; entries: number; stack: string[]; verifyCandidates: { command: string; source: string }[]; verify: string[]; hasTests: boolean; git: { repo: boolean; commits: number | null; uncommitted: number | null }; hasRuns: boolean }

export interface CloneReply { ok: boolean; path: string; steps: { step: 'clone' | 'branch' | 'install'; ok: boolean; command: string; output: string; skipped?: string }[]; error?: string }

export interface FolderEntry { name: string; path: string; isProject: boolean }
export interface FolderListing { path: string; parent: string | null; home: string; entries: FolderEntry[] }

export class ApiError extends Error {
  readonly status: number;
  readonly details: string[];
  constructor(status: number, message: string, details: string[] = []) { super(message); this.status = status; this.details = details; }
}

let token = '';
export const setToken = (value: string): void => { token = value; };

async function request<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method === 'POST' ? { 'X-Agent-Desk-Token': token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown) : {};
  if (!response.ok) throw new ApiError(response.status, (data as { error?: string }).error ?? `request failed (${response.status})`, (data as { errors?: string[] }).errors ?? []);
  return data as T;
}

export const api = {
  state: async (): Promise<ServerState> => { const state = await request<ServerState>('GET', '/api/state'); setToken(state.csrf); return state; },
  runs: (project?: string): Promise<{ runs: RunRow[] }> => request('GET', `/api/runs${project ? `?project=${encodeURIComponent(project)}` : ''}`),
  run: (id: number): Promise<RunDetail> => request('GET', `/api/runs/${id}`),
  pickFolder: (start: string, title: string): Promise<{ supported: boolean; path?: string | null }> => request('POST', '/api/pick-folder', { start, title }),
  bench: (): Promise<{ summaries: BenchSummary[] }> => request('GET', '/api/bench'),
  usage: (): Promise<UsageInfo> => request('GET', '/api/usage'),
  folder: (path: string): Promise<FolderListing> => request('GET', `/api/fs?path=${encodeURIComponent(path)}`),
  project: (path: string): Promise<ProjectInfo> => request('GET', `/api/project?path=${encodeURIComponent(path)}`),
  start: (body: StartRequest): Promise<{ runId: number }> => request('POST', '/api/runs', body),
  cancel: (): Promise<{ ok: boolean }> => request('POST', '/api/runs/active/cancel', {}),
  answer: (answer: string): Promise<{ ok: boolean }> => request('POST', '/api/runs/active/answer', { answer }),
  files: (project: string): Promise<ProjectFiles> => request('GET', `/api/project/files?path=${encodeURIComponent(project)}`),
  saveFile: (body: { project: string; kind: 'config' | 'role' | 'skill'; id?: string; text?: string; remove?: boolean }): Promise<SaveReply> => request('POST', '/api/project/files', body),
  projectStart: (path: string): Promise<ProjectStartInfo> => request('GET', `/api/project/start?path=${encodeURIComponent(path)}`),
  setVerify: (project: string, commands: string[]): Promise<{ ok: boolean }> => request('POST', '/api/project/verify', { project, commands }),
  writeOverview: (body: { project: string; goal: string; stack: string; rules: string[]; lang: 'en' | 'ko' }): Promise<{ ok: boolean; note: string; memoryErrors: string[] }> => request('POST', '/api/project/overview', body),
  cloneProject: (body: { url: string; parent: string; name?: string; branch?: string; install: boolean }): Promise<CloneReply> => request('POST', '/api/project/clone', body),
  git: (project: string, runId: number | null, lang: 'en' | 'ko'): Promise<GitState> => request('GET', `/api/project/git?path=${encodeURIComponent(project)}&lang=${lang}${runId ? `&runId=${runId}` : ''}`),
  commit: (body: { project: string; files: string[]; message: string; push: boolean; lang: 'en' | 'ko' }): Promise<{ ok: boolean; commit: { ok: boolean; output: string }; push?: { ok: boolean; output: string } }> => request('POST', '/api/project/commit', body),
  commitSuggest: (project: string, files: string[], lang: 'en' | 'ko'): Promise<{ ok: boolean; message?: string; source?: 'run' | 'model'; error?: string }> => request('POST', '/api/project/commit/suggest', { project, files, lang }),
  autopilot: (): Promise<{ autopilot: Autopilot | null }> => request('GET', '/api/autopilot'),
  autopilotAnswer: (question: string, choice: number): Promise<{ reply: string }> => request('POST', '/api/autopilot/answer', { question, choice }),
  telegram: (): Promise<TelegramStatus> => request('GET', '/api/telegram'),
  telegramSet: (body: { token?: string; remove?: boolean; test?: boolean }): Promise<TelegramStatus & { ok?: boolean }> => request('POST', '/api/telegram', body),
  autopilotStart: (body: { project: string; items: string[]; commit: boolean; push: boolean; untilEnd: boolean; supervise: boolean; lang: 'en' | 'ko' }): Promise<{ autopilot: Autopilot }> => request('POST', '/api/autopilot/start', body),
  autopilotStop: (now: boolean, resume = false): Promise<{ autopilot: Autopilot | null }> => request('POST', '/api/autopilot/stop', { now, resume }),
  todo: (project: string): Promise<TodoPlan> => request('GET', `/api/project/todo?path=${encodeURIComponent(project)}`),
  remote: (): Promise<RemoteView> => request('GET', '/api/remote'),
  remoteSet: (body: { enable?: boolean; newCode?: boolean; remove?: string; sendTelegram?: boolean }): Promise<RemoteView> => request('POST', '/api/remote', body),
  pair: (code: string, name: string): Promise<{ ok: boolean; device: string }> => request('POST', '/api/remote/pair', { code, name }),
  db: (project: string, check: boolean): Promise<DbView> => request('GET', `/api/db?path=${encodeURIComponent(project)}${check ? '&check=1' : ''}`),
  dbAct: (project: string, body: Record<string, unknown>): Promise<DbView & DbResult> => request('POST', '/api/db', { project, ...body }),
  preview: (project: string): Promise<PreviewView> => request('GET', `/api/preview?path=${encodeURIComponent(project)}`),
  previewSet: (project: string, action: 'start' | 'stop'): Promise<PreviewView> => request('POST', '/api/preview', { project, action }),
  previewPort: (project: string, port: number | null): Promise<PreviewView> => request('POST', '/api/preview', { project, action: 'port', port }),
  checks: (project: string): Promise<CheckList> => request('GET', `/api/project/checks?path=${encodeURIComponent(project)}`),
  checkEdit: (project: string, id: string, change: { status?: CheckStatus; note?: string; remove?: boolean }): Promise<CheckList> => request('POST', '/api/project/checks', { project, op: 'edit', id, ...change }),
  checkAdd: (project: string, text: string): Promise<CheckList> => request('POST', '/api/project/checks', { project, op: 'add', text }),
  checkImport: (project: string): Promise<CheckList & { added: number }> => request('POST', '/api/project/checks', { project, op: 'import' }),
  docs: (project: string): Promise<{ files: DocFile[] }> => request('GET', `/api/project/docs?path=${encodeURIComponent(project)}`),
  doc: (project: string, file: string): Promise<{ text: string }> => request('GET', `/api/project/doc?path=${encodeURIComponent(project)}&file=${encodeURIComponent(file)}`),
  todoAdd: (project: string, items: NewTodo[], lang: 'en' | 'ko'): Promise<TodoPlan> => request('POST', '/api/project/todo', { project, op: 'add', items, lang }),
  todoReplace: (project: string, goal: string, items: NewTodo[], lang: 'en' | 'ko'): Promise<TodoPlan> => request('POST', '/api/project/todo', { project, op: 'replace', goal, items, lang }),
  todoEdit: (project: string, edit: { id: string; status?: TodoStatus; title?: string; detail?: string; request?: string; note?: string; remove?: boolean }, lang: 'en' | 'ko'): Promise<TodoPlan> => request('POST', '/api/project/todo', { project, op: 'edit', ...edit, lang }),
  todoRunNote: (project: string, runId: number, lines: string[], lang: 'en' | 'ko'): Promise<TodoPlan> => request('POST', '/api/project/todo', { project, op: 'run-note', runId, lines, lang }),
  todoDesign: (project: string, brief: string, language: 'en' | 'ko'): Promise<{ ok: boolean; draft?: { goal: string; items: NewTodo[] }; error?: string }> => request('POST', '/api/project/todo/design', { project, brief, language }),
  teamDraft: (project: string, language: 'en' | 'ko'): Promise<{ ok: boolean; draft?: TeamDraft; error?: string; runtime?: string }> => request('POST', '/api/project/team-draft', { project, language }),
  applyTeamDraft: (body: { project: string; rules: Record<string, string[]>; skills: TeamDraftSkill[] }): Promise<{ written: string[]; errors: string[] }> => request('POST', '/api/project/team-draft/apply', body),
  initProject: (project: string): Promise<{ written: string[]; rationale: string[] }> => request('POST', '/api/project/init', { project }),
  addMemory: (project: string, fact: string, runId?: number, lang?: 'en' | 'ko'): Promise<{ ok: boolean }> => request('POST', '/api/project/memory', { project, fact, ...(runId !== undefined ? { runId } : {}), ...(lang ? { lang } : {}) }),
  notes: (project: string, lang?: 'en' | 'ko'): Promise<NotesInfo> => request('GET', `/api/notes?path=${encodeURIComponent(project)}${lang ? `&lang=${lang}` : ''}`),
  importNotes: (project: string, lang: 'en' | 'ko'): Promise<{ runs: number; decisions: number; skipped: number }> => request('POST', '/api/notes/import', { project, lang }),
  readNote: (project: string, path: string): Promise<{ path: string; text: string; mtimeMs: number; backlinks: string[] }> => request('GET', `/api/notes/read?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`),
  writeNote: (body: { project: string; path: string; text: string; create?: boolean; expectedMtimeMs?: number }): Promise<{ path: string; mtimeMs: number }> => request('POST', '/api/notes/write', body),
  moveNote: (project: string, path: string, to: string): Promise<{ path: string }> => request('POST', '/api/notes/move', { project, path, to }),
  trashNote: (project: string, path: string): Promise<{ ok: boolean }> => request('POST', '/api/notes/trash', { project, path }),
  approveNote: (project: string, path: string): Promise<{ decision: string; fact: string }> => request('POST', '/api/notes/approve', { project, path }),
  memory: (project: string): Promise<{ facts: string[]; maxChars: number }> => request('GET', `/api/project/memory?path=${encodeURIComponent(project)}`),
  saveMemory: (project: string, facts: string[]): Promise<{ ok: boolean; chars: number }> => request('POST', '/api/project/memory', { project, facts }),
  deleteHistory: (body: { project: string } | { benchWorkspaces: true }): Promise<{ deleted: number }> => request('POST', '/api/history/delete', body),
  feedback: (body: { runId: number; rating: 1 | -1 | 0; cause?: FeedbackCause | null; target?: string | null; note?: string | null }): Promise<{ feedback: Feedback | null }> => request('POST', '/api/feedback', body),
  models: (): Promise<ModelChoices> => request('GET', '/api/models'),
  quality: (project?: string): Promise<{ rows: QualityRow[]; summary: QualitySummary }> => request('GET', `/api/quality${project ? `?project=${encodeURIComponent(project)}` : ''}`),
  qualityExportUrl: (format: 'csv' | 'json', project?: string): string => `/api/quality/export?format=${format}${project ? `&project=${encodeURIComponent(project)}` : ''}`,
  revert: (id: number, yes: boolean): Promise<RevertPlan> => request('POST', `/api/runs/${id}/revert`, { yes }),
};

export interface StreamHandlers {
  onEvent(event: StoredEvent): void;
  onPending(pending: Pending | null): void;
  onDone(status: string): void;
  onError(): void;
}

/** Follows a run over SSE. EventSource reconnects by itself and resends the last event id, so no event is shown twice or missed. */
export function followRun(id: number, handlers: StreamHandlers): () => void {
  const source = new EventSource(`/api/runs/${id}/events`);
  source.addEventListener('run-event', message => handlers.onEvent(JSON.parse((message as MessageEvent<string>).data) as StoredEvent));
  source.addEventListener('pending', message => handlers.onPending(JSON.parse((message as MessageEvent<string>).data) as Pending | null));
  source.addEventListener('done', message => { handlers.onDone((JSON.parse((message as MessageEvent<string>).data) as { status: string }).status); source.close(); });
  source.onerror = () => handlers.onError();
  return () => source.close();
}

export interface TeamDraftSkill { id: string; role: string; description: string; body: string; should: string[]; shouldNot: string[]; exists: boolean }
export interface TeamDraft { rules: Partial<Record<string, string[]>>; skills: TeamDraftSkill[]; sources: string[] }

export interface NextStep { title: string; request: string }
export type TodoStatus = 'todo' | 'doing' | 'done';
export interface TodoItem { id: string; title: string; detail?: string; request: string; phase?: string; status: TodoStatus; runs: number[]; evidence?: string; note?: string }
export interface TodoPlan { goal: string; items: TodoItem[]; updatedAt: string | null }
export interface NewTodo { title: string; request: string; detail?: string; phase?: string; status?: TodoStatus; evidence?: string }
export interface GitState { repo: boolean; branch: string | null; upstream: string | null; ahead: number; behind: number; files: { path: string; code: string; untracked: boolean; secret: boolean; harness: boolean }[]; language: 'en' | 'ko'; push: boolean; suggested: string; suggestedProblems: string[]; runFiles: string[] }
export interface Autopilot { project: string; items: string[]; options: { commit: boolean; push: boolean; untilEnd: boolean; supervise: boolean; lang: 'en' | 'ko' }; questions: { id: string; item: string; title: string; runId: number; question: string; options: { label: string; action: string }[]; askedAt: string; answer?: number; via?: string }[]; state: 'running' | 'stopping' | 'waiting' | 'stopped' | 'done'; resumeAt?: string; resumeRun?: { item: string; runId: number }; current: string | null; log: { item: string; title: string; runId: number | null; status: string; commit?: string; pushed?: boolean; note?: string }[]; reason?: string; startedAt: string }
export interface TelegramStatus { configured: boolean; linked: boolean; linkCode: string | null; error: string | null; bot: string | null }
export type CheckStatus = 'open' | 'ok' | 'fail' | 'skip';
export interface CheckItem { id: string; text: string; runId: number | null; status: CheckStatus; note?: string; addedAt: string; doneAt?: string }
export interface CheckList { items: CheckItem[]; updatedAt: string | null }
export interface DocFile { path: string; size: number; modifiedAt: string }
export interface RemoteView { enabled: boolean; tailscale: string | null; listening: boolean; url: string | null; error: string | null; pairing: { code: string; expires: string } | null; devices: { id: string; name: string; createdAt: string; lastSeen: string | null }[]; telegram: boolean }
export interface PreviewView {
  plan: { command: string; kind: 'expo' | 'web' | 'server' | 'script'; url?: string; source: string } | null;
  port: number | null;
  portChosen: number | null;
  state: { project: string | null; status: 'idle' | 'starting' | 'running' | 'exited'; command: string | null; kind: string | null; source: string | null; urls: string[]; log: string[]; exitCode: number | null; startedAt: string | null };
  otherProject: string | null;
  phoneHost: string | null;
  phoneUrls: string[];
}
export interface DbMigration { version: string; name: string; state: 'applied' | 'pending' | 'unknown'; how: string | null; appliedAt: string | null; hasCheck: boolean; hasRollback: boolean; changedSinceApply: boolean; problem?: string }
export interface DbView { hasMigrations: boolean; tokenSet: boolean; ref: string | null; refSource: 'saved' | 'detected' | null; files: { version: string; name: string; hasCheck: boolean; hasRollback: boolean }[]; backups: { file: string; takenAt: string }[]; project?: { name: string; status: string }; migrations?: DbMigration[]; error?: string }
export interface DbResult { ok?: boolean; log?: string[] }
