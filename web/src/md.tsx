// Just enough Markdown for model answers: headings, lists, paragraphs, **bold**, `code` and [links](url).
// Everything is rendered as React text (no HTML injection).

import type { ReactNode } from 'react';

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    const id = `${key}-${index++}`;
    if (token.startsWith('**')) out.push(<strong key={id}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) out.push(<code key={id}>{token.slice(1, -1)}</code>);
    else { const label = /^\[([^\]]+)\]/.exec(token)?.[1] ?? token; out.push(<a key={id} href={match[2]} target="_blank" rel="noreferrer">{label}</a>); }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Md({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = (): void => { if (para.length) { blocks.push(<p key={`p${blocks.length}`}>{inline(para.join(' '), `p${blocks.length}`)}</p>); para = []; } };
  const flushList = (): void => {
    if (!list) return;
    const items = list.items.map((item, index) => <li key={index}>{inline(item, `l${blocks.length}-${index}`)}</li>);
    blocks.push(list.ordered ? <ol key={`o${blocks.length}`}>{items}</ol> : <ul key={`u${blocks.length}`}>{items}</ul>);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^#{1,4}\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (heading) { flushPara(); flushList(); blocks.push(<h4 key={`h${blocks.length}`}>{inline(heading[1]!, `h${blocks.length}`)}</h4>); continue; }
    if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  return <div className={`md${className ? ` ${className}` : ''}`}>{blocks}</div>;
}

/** The first sentence of a text, without Markdown marks, for one-line previews. */
export function plainFirst(text: string, max = 120): string {
  const flat = text.replace(/\*\*|`|^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  const sentence = /^(.{12,}?[.!?。])(\s|$)/.exec(flat)?.[1] ?? flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}
