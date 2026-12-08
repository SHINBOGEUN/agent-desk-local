// The project's Markdown documents (README, docs/...) in the dashboard, with Mermaid diagrams drawn.
// Rendered as React elements: no HTML from the document is injected (Mermaid's own SVG is sanitized by it).

import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from './api.ts';
import type { DocFile } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';
import { MermaidView } from './mermaid-view.tsx';

/** A relative link inside the project, resolved against the document it is in. */
function resolveLink(from: string, href: string): string | null {
  if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return null;
  const clean = href.split('#')[0]!;
  if (!/\.(md|markdown|mdx)$/i.test(clean)) return null;
  const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of clean.replace(/^\//, '').split('/')) {
    if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function inline(text: string, key: string, from: string, onLink: (file: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*|!?\[[^\]]*\]\([^)\s]+\))/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    const id = `${key}-${index++}`;
    if (token.startsWith('**') || token.startsWith('__')) out.push(<strong key={id}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) out.push(<code key={id}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('*')) out.push(<em key={id}>{token.slice(1, -1)}</em>);
    else if (token.startsWith('!')) out.push(<span key={id} className="muted">[{/^!\[([^\]]*)\]/.exec(token)?.[1] || 'image'}]</span>);
    else {
      const label = /^\[([^\]]*)\]/.exec(token)?.[1] ?? token;
      const href = /\(([^)\s]+)\)$/.exec(token)?.[1] ?? '';
      const inside = resolveLink(from, href);
      if (inside) out.push(<button key={id} className="link doc-link" onClick={() => onLink(inside)}>{label}</button>);
      else if (/^https?:\/\//.test(href)) out.push(<a key={id} href={href} target="_blank" rel="noreferrer">{label}</a>);
      else out.push(<span key={id}>{label}</span>);
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (row: string): string[] => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());

export function DocView({ text, file, onLink }: { text: string; file: string; onLink: (file: string) => void }) {
  const blocks = useMemo(() => {
    const out: ReactNode[] = [];
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const il = (value: string, key: string): ReactNode[] => inline(value, key, file, onLink);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      const key = `b${out.length}`;
      const fence = /^\s*(```|~~~)\s*([\w-]*)/.exec(line);
      if (fence) {
        const body: string[] = [];
        i++;
        while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
        i++;
        out.push(fence[2]?.toLowerCase() === 'mermaid' ? <MermaidView key={key} code={body.join('\n')} /> : <pre key={key} className="doc-code">{body.join('\n')}</pre>);
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
      if (heading) {
        const level = Math.min(heading[1]!.length, 4);
        const content = il(heading[2]!, key);
        out.push(level === 1 ? <h1 key={key}>{content}</h1> : level === 2 ? <h2 key={key}>{content}</h2> : level === 3 ? <h3 key={key}>{content}</h3> : <h4 key={key}>{content}</h4>);
        i++; continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={key} />); i++; continue; }
      if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
        const head = cells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(cells(lines[i++]!));
        out.push(
          <div key={key} className="doc-table-wrap"><table className="doc-table">
            <thead><tr>{head.map((cell, c) => <th key={c}>{il(cell, `${key}h${c}`)}</th>)}</tr></thead>
            <tbody>{rows.map((row, r) => <tr key={r}>{head.map((_, c) => <td key={c}>{il(row[c] ?? '', `${key}r${r}c${c}`)}</td>)}</tr>)}</tbody>
          </table></div>,
        );
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote: string[] = [];
        while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ''));
        out.push(<blockquote key={key}>{il(quote.join(' '), key)}</blockquote>);
        continue;
      }
      const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
      if (item.test(line)) {
        const ordered = /\d/.test(item.exec(line)![2]!);
        const entries: { depth: number; text: string; done?: boolean }[] = [];
        while (i < lines.length && (item.test(lines[i]!) || (/^\s{2,}\S/.test(lines[i]!) && entries.length))) {
          const match = item.exec(lines[i]!);
          if (match) {
            const task = /^\[( |x|X)\]\s+(.*)$/.exec(match[3]!);
            entries.push({ depth: Math.floor(match[1]!.replace(/\t/g, '  ').length / 2), text: task ? task[2]! : match[3]!, ...(task ? { done: task[1] !== ' ' } : {}) });
          } else entries[entries.length - 1]!.text += ` ${lines[i]!.trim()}`;
          i++;
        }
        const items = entries.map((entry, n) => (
          <li key={n} style={entry.depth ? { marginLeft: `${entry.depth * 18}px` } : undefined} className={entry.done !== undefined ? 'doc-task' : undefined}>
            {entry.done !== undefined ? <span className="doc-box" aria-hidden="true">{entry.done ? '☑' : '☐'}</span> : null}{il(entry.text, `${key}i${n}`)}
          </li>
        ));
        out.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
        continue;
      }
      const para: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !/^(\s*(```|~~~|#{1,6}\s|>|\|)|\s*([-*+]|\d+[.)])\s)/.test(lines[i]!)) para.push(lines[i++]!.trim());
      if (!para.length) { para.push(line.trim()); i++; }
      out.push(<p key={key}>{il(para.join(' '), key)}</p>);
    }
    return out;
  }, [text, file, onLink]);
  return <article className="doc-view">{blocks}</article>;
}

export function DocsPanel({ project, onClose }: { project: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const [files, setFiles] = useState<DocFile[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  useEffect(() => {
    api.docs(project).then(result => {
      setFiles(result.files);
      const first = result.files.find(file => /^readme\.md$/i.test(file.path)) ?? result.files[0];
      if (first) setCurrent(currentValue => currentValue ?? first.path);
    }).catch(caught => setError(errorText(caught)));
  }, [project]);
  useEffect(() => {
    if (!current) return;
    setText(''); setError('');
    api.doc(project, current).then(result => setText(result.text)).catch(caught => setError(errorText(caught)));
  }, [project, current]);
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const shown = (files ?? []).filter(file => !filter.trim() || file.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const folders = [...new Set(shown.map(file => (file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '')))];
  const date = (iso: string): string => new Date(iso).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric' });
  return (
    <div className="overlay" onClick={onClose}>
      <section className="docs-panel" role="dialog" aria-modal="true" aria-label={t('docsTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head">
          <h2>{t('docsTitle')}</h2>
          {current ? <span className="mono muted small">{current}</span> : null}
          <button className="ghost push" onClick={onClose}>{t('close')}</button>
        </header>
        <div className="docs-body">
          <nav className="docs-list" aria-label={t('docsTitle')}>
            <input value={filter} onChange={event => setFilter(event.target.value)} placeholder={t('docsFilter')} />
            {files && !files.length ? <p className="muted small">{t('docsNone')}</p> : null}
            {folders.map(folder => (
              <div key={folder || '.'} className="docs-group">
                <div className="docs-folder">{folder || t('docsRoot')}</div>
                {shown.filter(file => (file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '') === folder).map(file => (
                  <button key={file.path} className={`docs-file${file.path === current ? ' on' : ''}`} aria-current={file.path === current ? 'true' : undefined} onClick={() => setCurrent(file.path)}>
                    <span>{file.path.slice(file.path.lastIndexOf('/') + 1)}</span><span className="muted small">{date(file.modifiedAt)}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="docs-main">
            {error ? <p className="error">{error}</p> : current && !text ? <p className="muted">…</p> : current ? <DocView text={text} file={current} onLink={setCurrent} /> : null}
          </div>
        </div>
      </section>
    </div>
  );
}
