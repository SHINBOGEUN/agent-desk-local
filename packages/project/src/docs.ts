// The project's own Markdown documents (README, docs/...), listed and read for the dashboard's document viewer.
// Read only; nothing outside the project folder, and no dependency, build or tool folders.

import fs from 'node:fs';
import path from 'node:path';

export interface DocFile { path: string; size: number; modifiedAt: string }

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'Pods', 'android', 'ios', 'target', 'bin', 'obj', '__pycache__']);
const MAX_FILES = 400;
const MAX_DEPTH = 5;
export const DOC_MAX_BYTES = 1_000_000;

const isDoc = (name: string): boolean => /\.(md|markdown|mdx)$/i.test(name);
const skipDir = (name: string): boolean => name.startsWith('.') || SKIP.has(name);

export function listDocs(project: string): DocFile[] {
  const found: DocFile[] = [];
  const walk = (dir: string, depth: number): void => {
    if (found.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!skipDir(entry.name)) walk(full, depth + 1); continue; }
      if (!entry.isFile() || !isDoc(entry.name)) continue;
      try {
        const stat = fs.statSync(full);
        found.push({ path: path.relative(project, full).split(path.sep).join('/'), size: stat.size, modifiedAt: stat.mtime.toISOString() });
      } catch { /* vanished */ }
    }
  };
  walk(project, 0);
  // top-level files first, then docs/, then the rest
  const rank = (file: string): number => (!file.includes('/') ? 0 : file.startsWith('docs/') ? 1 : 2);
  return found.sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));
}

/** One document's text, or an error message for a path that is not a listed document. */
export function readDoc(project: string, file: string): { ok: true; text: string } | { ok: false; error: string } {
  if (!file || path.isAbsolute(file) || !isDoc(file)) return { ok: false, error: 'not a Markdown document' };
  const root = path.resolve(project);
  const full = path.resolve(root, file);
  if (!full.startsWith(root + path.sep)) return { ok: false, error: 'outside the project' };
  const parts = path.relative(root, full).split(path.sep);
  if (parts.slice(0, -1).some(skipDir)) return { ok: false, error: 'not a project document' };
  try {
    const real = fs.realpathSync(full);
    if (!real.startsWith(fs.realpathSync(root) + path.sep)) return { ok: false, error: 'outside the project' };
    const stat = fs.statSync(real);
    if (!stat.isFile()) return { ok: false, error: 'not a file' };
    if (stat.size > DOC_MAX_BYTES) return { ok: false, error: 'the document is too large to show' };
    return { ok: true, text: fs.readFileSync(real, 'utf8') };
  } catch { return { ok: false, error: 'document not found' }; }
}
