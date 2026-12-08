// One preview process at a time: the project's dev server (or Expo) started from the dashboard, its last output
// lines and the addresses it printed. Stopping kills the whole process tree, so a dev server does not linger.

import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { urlsInOutput } from '#project';
import type { PreviewPlan } from '#project';

const MAX_LINES = 200;

/** NO_COLOR alone: Node warns on every child when FORCE_COLOR is also set. */
function withoutForceColor(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv { const { FORCE_COLOR: _drop, ...rest } = env; return rest; }

export interface PreviewState {
  project: string | null;
  status: 'idle' | 'starting' | 'running' | 'exited';
  command: string | null;
  kind: PreviewPlan['kind'] | null;
  source: string | null;
  /** Addresses the command printed, then the planned one when it printed none. */
  urls: string[];
  log: string[];
  exitCode: number | null;
  startedAt: string | null;
}

export class PreviewProcess {
  #child: ChildProcess | null = null;
  #state: PreviewState = { project: null, status: 'idle', command: null, kind: null, source: null, urls: [], log: [], exitCode: null, startedAt: null };
  #planned: string | null = null;
  #partial = '';
  readonly #platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform = process.platform) { this.#platform = platform; }

  state(): PreviewState {
    const printed = urlsInOutput(this.#state.log.join('\n'));
    const planned = this.#planned && this.#state.status !== 'idle' ? [this.#planned] : [];
    // an exp:// address from the plan always shows (Expo Go needs it); an http one only when nothing was printed
    const urls = this.#planned?.startsWith('exp') ? [...new Set([...planned, ...printed])] : printed.length ? printed : planned;
    return { ...this.#state, urls, log: this.#state.log.slice(-60) };
  }

  start(project: string, plan: PreviewPlan, env: NodeJS.ProcessEnv): PreviewState {
    this.stop();
    this.#planned = plan.url ?? null;
    this.#partial = '';
    this.#state = { project, status: 'starting', command: plan.command, kind: plan.kind, source: plan.source, urls: [], log: [`$ ${plan.command}`], exitCode: null, startedAt: new Date().toISOString() };
    const child = spawn(plan.command, {
      cwd: project, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      // no CI flag: it turns off Metro's reloads (and stdin is closed anyway, so nothing waits for keys);
      // NO_COLOR keeps the log readable; BROWSER=none keeps dev servers from opening a window on the PC
      env: { ...withoutForceColor(env), ...plan.env, NO_COLOR: '1', BROWSER: 'none' },
      detached: this.#platform !== 'win32',
    });
    this.#child = child;
    const take = (chunk: Buffer): void => {
      const text = this.#partial + chunk.toString('utf8');
      const lines = text.split(/\r?\n/);
      this.#partial = lines.pop() ?? '';
      if (lines.length) {
        this.#state.log.push(...lines.filter(line => line.trim()).map(line => line.slice(0, 500)));
        if (this.#state.log.length > MAX_LINES) this.#state.log.splice(0, this.#state.log.length - MAX_LINES);
        if (this.#state.status === 'starting') this.#state.status = 'running';
      }
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.on('error', error => { this.#state.log.push(String(error.message)); this.#state.status = 'exited'; });
    child.on('exit', code => {
      if (this.#child !== child) return;
      if (this.#partial.trim()) this.#state.log.push(this.#partial);
      this.#state.status = 'exited'; this.#state.exitCode = code; this.#child = null;
    });
    return this.state();
  }

  stop(): void {
    const child = this.#child;
    this.#child = null;
    if (child?.pid && child.exitCode === null) {
      if (this.#platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }
    }
    if (this.#state.status === 'starting' || this.#state.status === 'running') { this.#state.status = 'exited'; this.#state.log.push('(stopped)'); }
  }
}
