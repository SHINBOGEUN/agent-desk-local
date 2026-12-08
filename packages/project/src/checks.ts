// Things to check by hand (on a phone, against the live service): what runs could not verify themselves, kept in
// .agent-desk/checks.json so they can be ticked off while testing. Runs add to it; the user marks each one.

import fs from 'node:fs';
import path from 'node:path';

export type CheckStatus = 'open' | 'ok' | 'fail' | 'skip';
export interface CheckItem { id: string; text: string; runId: number | null; status: CheckStatus; note?: string; addedAt: string; doneAt?: string }
export interface CheckList { items: CheckItem[]; updatedAt: string | null }

const MAX_ITEMS = 300;
const STATUSES: readonly CheckStatus[] = ['open', 'ok', 'fail', 'skip'];

export const checksPath = (project: string): string => path.join(project, '.agent-desk', 'checks.json');

const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
/** Two lines that say the same thing in slightly different spacing or punctuation are one check. */
const sameKey = (text: string): string => text.toLowerCase().replace(/[`*"'“”‘’]/g, '').replace(/\s+/g, ' ').replace(/[.。!]+$/, '').trim();

export function loadChecks(project: string): CheckList {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(checksPath(project), 'utf8')); } catch { return { items: [], updatedAt: null }; }
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const items: CheckItem[] = [];
  for (const entry of Array.isArray(record.items) ? record.items : []) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = clean(item.id, 20);
    const text = clean(item.text, 1000);
    if (!id || !text || items.some(existing => existing.id === id)) continue;
    const note = clean(item.note, 2000);
    items.push({
      id, text, runId: Number.isInteger(item.runId) ? item.runId as number : null,
      status: STATUSES.includes(item.status as CheckStatus) ? item.status as CheckStatus : 'open',
      addedAt: typeof item.addedAt === 'string' ? item.addedAt : new Date(0).toISOString(),
      ...(note ? { note } : {}), ...(typeof item.doneAt === 'string' ? { doneAt: item.doneAt } : {}),
    });
  }
  return { items, updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null };
}

function saveChecks(project: string, list: CheckList): CheckList {
  let items = list.items;
  // over the cap: drop the oldest finished ones first, never an open or failed one while others can go
  while (items.length > MAX_ITEMS) {
    const at = items.findIndex(item => item.status === 'ok' || item.status === 'skip');
    items = at >= 0 ? items.filter((_, index) => index !== at) : items.slice(1);
  }
  const next: CheckList = { items, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(checksPath(project)), { recursive: true });
  fs.writeFileSync(checksPath(project), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Adds lines as open checks. A line that is already open (or failed) is not added twice. */
export function addChecks(project: string, runId: number | null, lines: readonly string[]): { list: CheckList; added: number } {
  const list = loadChecks(project);
  const waiting = new Set(list.items.filter(item => item.status === 'open' || item.status === 'fail').map(item => sameKey(item.text)));
  let n = list.items.reduce((max, item) => Math.max(max, Number(/^C(\d+)$/.exec(item.id)?.[1] ?? 0)), 0);
  const now = new Date().toISOString();
  let added = 0;
  for (const line of lines) {
    const text = clean(line, 1000);
    if (!text || waiting.has(sameKey(text))) continue;
    waiting.add(sameKey(text));
    list.items.push({ id: `C${++n}`, text, runId, status: 'open', addedAt: now });
    added++;
  }
  return { list: added ? saveChecks(project, list) : list, added };
}

export function editCheck(project: string, change: { id: string; status?: CheckStatus; note?: string; remove?: boolean }): CheckList {
  const list = loadChecks(project);
  const item = list.items.find(entry => entry.id === change.id);
  if (!item) throw new Error(`check ${change.id} not found`);
  if (change.remove) return saveChecks(project, { ...list, items: list.items.filter(entry => entry !== item) });
  if (change.status !== undefined) {
    if (!STATUSES.includes(change.status)) throw new Error('status must be open, ok, fail or skip');
    item.status = change.status;
    if (change.status === 'open') delete item.doneAt; else item.doneAt = new Date().toISOString();
  }
  if (change.note !== undefined) { const note = clean(change.note, 2000); if (note) item.note = note; else delete item.note; }
  return saveChecks(project, list);
}

/** The lines of a run report worth checking by hand: what the builder could not check, without per-requirement echoes. */
export function checksFromReport(report: { builder?: { unverified?: unknown }; unverified?: unknown } | null | undefined): string[] {
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string' && !!line.trim()) : []);
  const own = strings(report?.builder?.unverified);
  return [...own, ...strings(report?.unverified).filter(line => !/^(Requirement|요구사항) R\d+/.test(line) && !own.includes(line))];
}
