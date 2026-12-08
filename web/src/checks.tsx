// Hand checks: what runs could not verify (a real phone, the live service), ticked off while testing.
// A failed check becomes a fix request in the composer, with the note the user wrote.

import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { CheckItem, CheckList, CheckStatus } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';

export function useChecks(project: string): { list: CheckList | null; reload: () => void } {
  const [list, setList] = useState<CheckList | null>(null);
  const reload = useCallback(() => { api.checks(project).then(setList).catch(() => setList(null)); }, [project]);
  useEffect(() => { reload(); }, [reload]);
  return { list, reload };
}

type View = 'open' | 'fail' | 'done';

/** The request a failed check turns into. */
export function fixRequest(items: readonly CheckItem[], lang: 'en' | 'ko'): string {
  const ko = lang === 'ko';
  const lines = items.map(item => `- ${item.text}${item.note ? `\n  ${ko ? '상황' : 'What happened'}: ${item.note}` : ''}${item.runId ? ` (${ko ? '관련 실행' : 'from run'} #${item.runId})` : ''}`);
  return ko
    ? `직접 확인해 보니 아래가 제대로 되지 않았습니다. 원인을 찾아 고치고, 다시 확인할 방법을 알려 주세요.\n${lines.join('\n')}`
    : `I checked these by hand and they did not work. Find the cause, fix it, and tell me how to check again.\n${lines.join('\n')}`;
}

export function ChecksPanel({ project, onClose, onChanged, onDraft, onOpenRun }: {
  project: string; onClose: () => void; onChanged: () => void; onDraft: (text: string) => void; onOpenRun: (runId: number) => void;
}) {
  const { t, lang } = useI18n();
  const [list, setList] = useState<CheckList | null>(null);
  const [view, setView] = useState<View>('open');
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState('');
  const [message, setMessage] = useState('');
  const load = useCallback(() => { api.checks(project).then(setList).catch(caught => setMessage(errorText(caught))); }, [project]);
  useEffect(load, [load]);
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const apply = async (job: Promise<CheckList>): Promise<void> => {
    setMessage('');
    try { setList(await job); onChanged(); } catch (caught) { setMessage(errorText(caught)); }
  };
  const mark = (item: CheckItem, status: CheckStatus, withNote?: string): void => {
    void apply(api.checkEdit(project, item.id, { status, ...(withNote !== undefined ? { note: withNote } : {}) }));
    setNoteFor(null); setNote('');
  };
  const items = list?.items ?? [];
  const open = items.filter(item => item.status === 'open');
  const failed = items.filter(item => item.status === 'fail');
  const done = items.filter(item => item.status === 'ok' || item.status === 'skip').reverse();
  const shown = view === 'open' ? open : view === 'fail' ? failed : done;
  const draft = (picked: readonly CheckItem[]): void => { onDraft(fixRequest(picked, lang)); onClose(); };
  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel checks-panel" role="dialog" aria-modal="true" aria-label={t('checksTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head">
          <h2>{t('checksTitle')}</h2>
          <button className="ghost push" onClick={onClose}>{t('close')}</button>
        </header>
        <div className="todo-body">
          <p className="muted small">{t('checksIntro')}</p>
          <div className="seg" role="tablist">
            {([['open', t('checksOpen', { n: open.length })], ['fail', t('checksFail', { n: failed.length })], ['done', t('checksDone', { n: done.length })]] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={view === id} className={view === id ? 'on' : ''} onClick={() => setView(id)}>{label}</button>
            ))}
          </div>
          {view === 'fail' && failed.length ? <button className="primary" onClick={() => draft(failed)}>{t('checksFixAll', { n: failed.length })}</button> : null}
          {!shown.length ? (
            <div className="checks-empty">
              <p className="muted">{view === 'open' ? t('checksEmptyOpen') : view === 'fail' ? t('checksEmptyFail') : t('checksEmptyDone')}</p>
              {view === 'open' && !items.length ? <button onClick={() => { void api.checkImport(project).then(next => { setList(next); onChanged(); setMessage(t('checksImported', { n: next.added })); }).catch(caught => setMessage(errorText(caught))); }}>{t('checksImport')}</button> : null}
            </div>
          ) : (
            <ul className="checks-list">{shown.map(item => (
              <li key={item.id} className={`check check-${item.status}`}>
                <div className="check-text">
                  <span>{item.text}</span>
                  <span className="check-meta">
                    {item.runId ? <button className="link" onClick={() => { onOpenRun(item.runId!); onClose(); }}>#{item.runId}</button> : <span>{t('checksManual')}</span>}
                    {item.status === 'skip' ? <span> · {t('checksSkipped')}</span> : item.status === 'ok' ? <span> · {t('checksOk')}</span> : null}
                  </span>
                  {item.note ? <span className="check-note">{item.note}</span> : null}
                </div>
                {noteFor === item.id ? (
                  <div className="check-fail-form">
                    <textarea rows={2} value={note} autoFocus placeholder={t('checksNotePlaceholder')} onChange={event => setNote(event.target.value)} />
                    <div className="draft-actions"><button className="small danger" onClick={() => mark(item, 'fail', note)}>{t('checksSaveFail')}</button><button className="small ghost" onClick={() => { setNoteFor(null); setNote(''); }}>{t('cancel')}</button></div>
                  </div>
                ) : (
                  <div className="check-actions">
                    {item.status !== 'ok' ? <button className="small" onClick={() => mark(item, 'ok')}>✓ {t('checksMarkOk')}</button> : null}
                    {item.status !== 'fail' ? <button className="small" onClick={() => { setNoteFor(item.id); setNote(item.note ?? ''); }}>✕ {t('checksMarkFail')}</button> : <button className="small primary" onClick={() => draft([item])}>{t('checksFixOne')}</button>}
                    {item.status === 'open' ? <button className="small ghost" onClick={() => mark(item, 'skip')}>{t('checksMarkSkip')}</button> : <button className="small ghost" onClick={() => mark(item, 'open')}>{t('checksReopen')}</button>}
                  </div>
                )}
              </li>
            ))}</ul>
          )}
          <form className="tg-row" onSubmit={event => { event.preventDefault(); if (adding.trim()) { void apply(api.checkAdd(project, adding)); setAdding(''); } }}>
            <input value={adding} onChange={event => setAdding(event.target.value)} placeholder={t('checksAddPlaceholder')} />
            <button disabled={!adding.trim()}>{t('checksAdd')}</button>
          </form>
          {message ? <p className="editor-note">{message}</p> : null}
        </div>
      </section>
    </div>
  );
}
