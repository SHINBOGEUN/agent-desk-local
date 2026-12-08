// How to start a project for a look: a web dev server, an Expo app for a phone, or a plain server. The config's
// "preview" wins; otherwise the command is guessed from package.json and the usual files. Detection only reads.

import fs from 'node:fs';
import path from 'node:path';
import { loadProjectConfig } from './config.ts';

export type PreviewKind = 'expo' | 'web' | 'server' | 'script';
export interface PreviewPlan {
  command: string;
  kind: PreviewKind;
  /** Where the app is expected when the command does not print it. */
  url?: string;
  /** Where the plan came from, for the user: "config.preview", "package.json (expo)", ... */
  source: string;
  /** Extra environment for the command (e.g. the address Expo should advertise). */
  env?: Record<string, string>;
}

function readJson(file: string): Record<string, unknown> | null {
  try { const value = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown; return value && typeof value === 'object' ? value as Record<string, unknown> : null; } catch { return null; }
}

/** Which package manager the lock file says, so the command matches what the project uses. */
function runner(project: string): { run: (script: string) => string; exec: string } {
  if (fs.existsSync(path.join(project, 'pnpm-lock.yaml'))) return { run: script => `pnpm ${script}`, exec: 'pnpm exec' };
  if (fs.existsSync(path.join(project, 'yarn.lock'))) return { run: script => `yarn ${script}`, exec: 'yarn' };
  if (fs.existsSync(path.join(project, 'bun.lockb')) || fs.existsSync(path.join(project, 'bun.lock'))) return { run: script => `bun run ${script}`, exec: 'bunx' };
  return { run: script => `npm run ${script}`, exec: 'npx' };
}

/**
 * The preview plan, or null when nothing fitting is found. phoneHost: an address a phone can reach this PC on
 * (the Tailscale address); dev servers are asked to listen beyond localhost only when there is one.
 */
export function detectPreview(project: string, phoneHost: string | null = null): PreviewPlan | null {
  const config = loadProjectConfig(project);
  const settings = config.ok ? config.config.preview : undefined;
  if (settings?.command) {
    return { command: settings.command, kind: 'script', source: 'config.preview', ...(settings.url ? { url: settings.url } : {}) };
  }
  const plan = guessPreview(project, phoneHost, settings?.port ?? null);
  return plan;
}

/** The detected plan, with the port the user chose (config.preview.port) when there is one. */
function guessPreview(project: string, phoneHost: string | null, port: number | null): PreviewPlan | null {
  const at = (fallback: number): number => port ?? fallback;
  const portNote = port ? ` · port ${port}` : '';
  const pkg = readJson(path.join(project, 'package.json'));
  if (pkg) {
    const deps = { ...(pkg.dependencies as Record<string, string> | undefined), ...(pkg.devDependencies as Record<string, string> | undefined) };
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const { run, exec } = runner(project);
    const plus = (script: string, extra: string): string => (extra ? (exec === 'npx' ? `${run(script)} -- ${extra}` : `${run(script)} ${extra}`) : run(script));
    const flags = (...parts: (string | false)[]): string => parts.filter(Boolean).join(' ');
    if (deps.expo) {
      // a non-interactive Expo prints no exp:// line, so the address Expo Go needs is given here
      return { command: `${exec} expo start${port ? ` --port ${port}` : ''}`, kind: 'expo', source: `package.json (expo)${portNote}`, ...(phoneHost ? { url: `exp://${phoneHost}:${at(8081)}`, env: { REACT_NATIVE_PACKAGER_HOSTNAME: phoneHost } } : {}) };
    }
    const host = phoneHost ? '0.0.0.0' : null;
    if (deps.vite && scripts.dev) return { command: plus('dev', flags(!!host && `--host ${host}`, !!port && `--port ${port}`)), kind: 'web', url: `http://localhost:${at(5173)}`, source: `package.json (vite)${portNote}` };
    if (deps.next && scripts.dev) return { command: plus('dev', flags(!!host && `-H ${host}`, !!port && `-p ${port}`)), kind: 'web', url: `http://localhost:${at(3000)}`, source: `package.json (next)${portNote}` };
    if (deps['react-scripts'] && scripts.start) return { command: run('start'), kind: 'web', url: `http://localhost:${at(3000)}`, source: `package.json (react-scripts)${portNote}`, env: { BROWSER: 'none', ...(host ? { HOST: host } : {}), ...(port ? { PORT: String(port) } : {}) } };
    if (deps.astro && scripts.dev) return { command: plus('dev', flags(!!host && `--host ${host}`, !!port && `--port ${port}`)), kind: 'web', url: `http://localhost:${at(4321)}`, source: `package.json (astro)${portNote}` };
    if (deps['@sveltejs/kit'] && scripts.dev) return { command: plus('dev', flags(!!host && `--host ${host}`, !!port && `--port ${port}`)), kind: 'web', url: `http://localhost:${at(5173)}`, source: `package.json (sveltekit)${portNote}` };
    // an unknown dev script: the port goes in PORT, which most servers read
    if (scripts.dev) return { command: run('dev'), kind: 'web', source: `package.json scripts.dev${portNote}`, ...(port ? { url: `http://localhost:${port}`, env: { PORT: String(port) } } : {}) };
    if (scripts.start) return { command: run('start'), kind: 'server', source: `package.json scripts.start${portNote}`, ...(port ? { url: `http://localhost:${port}`, env: { PORT: String(port) } } : {}) };
  }
  if (fs.existsSync(path.join(project, 'manage.py'))) return { command: `python manage.py runserver ${phoneHost ? `0.0.0.0:${at(8000)}` : at(8000)}`, kind: 'server', url: `http://localhost:${at(8000)}`, source: `manage.py (Django)${portNote}` };
  const flaskApp = ['app.py', 'wsgi.py'].find(file => { try { return /\bFlask\(/.test(fs.readFileSync(path.join(project, file), 'utf8')); } catch { return false; } });
  if (flaskApp) return { command: `python -m flask --app ${flaskApp.replace(/\.py$/, '')} run${phoneHost ? ' --host 0.0.0.0' : ''}${port ? ` --port ${port}` : ''}`, kind: 'server', url: `http://localhost:${at(5000)}`, source: `${flaskApp} (Flask)${portNote}` };
  if (fs.existsSync(path.join(project, 'index.html'))) return { command: `npx --yes http-server -p ${at(8080)} -c-1${phoneHost ? ' -a 0.0.0.0' : ''}`, kind: 'web', url: `http://localhost:${at(8080)}`, source: `index.html (static)${portNote}` };
  return null;
}

/** The port the preview uses: the chosen one, else the usual one for what was detected (null when unknown). */
export function previewPort(project: string, plan: PreviewPlan | null): number | null {
  const config = loadProjectConfig(project);
  const chosen = config.ok ? config.config.preview?.port : undefined;
  if (chosen) return chosen;
  const match = plan?.url ? /:(\d+)(?:\/|$)/.exec(plan.url) : null;
  return match ? Number(match[1]) : plan?.kind === 'expo' ? 8081 : null;
}

/** Addresses in a command's output: http(s) and exp:// URLs, newest last, without duplicates. */
export function urlsInOutput(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const found = [...plain.matchAll(/\b(?:https?|exps?):\/\/[^\s"'<>`)\]]+/g)].map(match => match[0].replace(/[.,;:]+$/, ''));
  return [...new Set(found)].filter(url => !/\/\/(registry\.npmjs|github\.com|nodejs\.org|expo\.dev\/|docs\.|reactnative\.dev)/.test(url)).slice(-6);
}
