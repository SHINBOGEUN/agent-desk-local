// The project's Supabase database from the dashboard: which migrations are applied, applying the rest one checked
// transaction at a time (after a backup), and rolling back the newest one. The harness runs the SQL, not an agent.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { DbMigration, DbView } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';

export function useDbAvailable(project: string): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => { api.db(project, false).then(view => setHas(view.hasMigrations)).catch(() => setHas(false)); }, [project]);
  return has;
}

/** The request that asks the team to write the check and rollback files a migration needs before it can be applied. */
export function prepareRequest(missing: readonly { version: string; name: string; hasCheck: boolean; hasRollback: boolean }[], lang: 'en' | 'ko'): string {
  const list = missing.map(entry => `- ${entry.version}_${entry.name}.sql: ${[!entry.hasCheck ? 'supabase/checks/' + entry.version + '.sql' : '', !entry.hasRollback ? 'supabase/rollback/' + entry.version + '.sql' : ''].filter(Boolean).join(', ')}`).join('\n');
  return lang === 'ko'
    ? `아래 마이그레이션을 하네스가 적용할 수 있게 확인 SQL과 되돌리기 SQL을 만들어줘. 원격 Supabase에는 접속하지 말고 파일만 만들어.\n${list}\n\n규칙:\n1. supabase/checks/<버전>.sql: 데이터를 바꾸지 않는 SELECT 하나. 결과는 boolean 컬럼 applied 하나이고, 그 마이그레이션이 만든 대표 객체(테이블·컬럼·함수 서명·정책)가 모두 있을 때만 true. 테이블·함수는 스키마까지 적어줘(public.x).\n2. supabase/rollback/<버전>.sql: 그 마이그레이션이 만든 것만 되돌리는 SQL. BEGIN/COMMIT은 넣지 마. 이전 정의로 되돌려야 하는 함수·정책은 바로 앞 마이그레이션의 정의를 그대로 다시 만들어. 컬럼·테이블 삭제처럼 데이터가 사라지는 줄에는 "-- 데이터 삭제" 주석을 달아줘.\n3. 일회용 로컬 DB를 쓸 수 있으면 적용 → 확인(true) → 되돌리기 → 확인(false) 순서로 검증하고, 못 하면 unverified에 적어줘.`
    : `Write the check and rollback SQL for these migrations so the harness can apply them. Do not connect to the remote Supabase; only write files.\n${list}\n\nRules:\n1. supabase/checks/<version>.sql: one SELECT that changes nothing, returning one boolean column "applied", true only when the migration's main objects (tables, columns, function signatures, policies) all exist. Schema-qualify names (public.x).\n2. supabase/rollback/<version>.sql: SQL that undoes only that migration, without BEGIN/COMMIT. Functions and policies that need their earlier definition get the definition from the previous migration. Mark lines that lose data (dropping columns or tables) with "-- data loss".\n3. If a throwaway local database is available, verify apply → check (true) → rollback → check (false); otherwise say so in unverified.`;
}

const STATE_TONE: Record<DbMigration['state'], string> = { applied: 'success', pending: 'warning', unknown: 'neutral' };

export function DbPanel({ project, onPhone, onDraft, onClose }: { project: string; onPhone: boolean; onDraft: (text: string) => void; onClose: () => void }) {
  const { t, lang } = useI18n();
  const [view, setView] = useState<DbView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const [ref, setRef] = useState('');
  const [confirm, setConfirm] = useState<'apply' | null>(null);
  const [markUpTo, setMarkUpTo] = useState('');
  const load = useCallback(async (check: boolean): Promise<void> => {
    setError('');
    if (check) setBusy('check');
    try { const next = await api.db(project, check); setView(next); setRef(current => current || next.ref || ''); } catch (caught) { setError(errorText(caught)); } finally { if (check) setBusy(null); }
  }, [project]);
  useEffect(() => { void load(false).then(() => undefined); }, [load]);
  useEffect(() => { if (view?.tokenSet && view.ref && !view.migrations && !view.error) void load(true); }, [view?.tokenSet, view?.ref]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !busy) onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose, busy]);
  const act = async (name: string, body: Record<string, unknown>): Promise<void> => {
    setBusy(name); setError(''); setConfirm(null);
    try {
      const result = await api.dbAct(project, body);
      if (result.log) setLog(result.log);
      setView(current => ({ ...(current ?? result), ...result }));
      if (body.action === 'token' || body.action === 'ref') { setToken(''); await load(true); }
    } catch (caught) { setError(caught instanceof ApiError ? caught.message : errorText(caught)); }
    finally { setBusy(null); }
  };
  const migrations = view?.migrations ?? [];
  const pending = migrations.filter(entry => entry.state !== 'applied');
  const unknown = migrations.filter(entry => entry.state === 'unknown');
  const notReady = pending.filter(entry => !entry.hasCheck || !entry.hasRollback);
  const newestApplied = [...migrations].reverse().find(entry => entry.state === 'applied');
  const paused = view?.project && view.project.status !== 'ACTIVE_HEALTHY';
  return (
    <div className="overlay" onClick={() => { if (!busy) onClose(); }}>
      <section className="todo-panel db-panel" role="dialog" aria-modal="true" aria-label={t('dbTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head"><h2>{t('dbTitle')}</h2>{view?.project ? <span className="muted small">{view.project.name} · {view.ref}</span> : null}<button className="ghost push" disabled={!!busy} onClick={onClose}>{t('close')}</button></header>
        <div className="todo-body">
          <p className="muted small">{t('dbIntro')}</p>
          {!view ? <p className="muted">…</p> : (
            <>
              {!view.tokenSet || !view.ref ? (
                <ol className="tg-steps">
                  {!view.ref || view.refSource === 'saved' ? (
                    <li>{t('dbRefStep')}
                      <div className="tg-row"><input value={ref} placeholder="abcdefghijklmnopqrst" onChange={event => setRef(event.target.value.trim())} /><button disabled={!!busy || !/^[a-z0-9]{20}$/.test(ref)} onClick={() => { void act('ref', { action: 'ref', ref }); }}>{t('dbSave')}</button></div>
                    </li>
                  ) : <li>{t('dbRefFound', { ref: view.ref })}</li>}
                  {!view.tokenSet ? (
                    <li>{t('dbTokenStep')}
                      {onPhone ? <p className="muted small">{t('dbPcOnly')}</p> : <div className="tg-row"><input type="password" value={token} placeholder="sbp_... / token" onChange={event => setToken(event.target.value)} /><button className="primary" disabled={!!busy || !token.trim()} onClick={() => { void act('token', { action: 'token', token }); }}>{t('dbConnect')}</button></div>}
                    </li>
                  ) : null}
                </ol>
              ) : (
                <div className="rm-row">
                  <span className={`badge tone-${paused ? 'warning' : view.project ? 'success' : 'neutral'}`}>{paused ? t('dbPaused') : view.project ? t('dbConnected') : t('dbNotChecked')}</span>
                  <button className="small" disabled={!!busy} onClick={() => { void load(true); }}>{busy === 'check' ? t('dbChecking') : t('dbCheck')}</button>
                  {!onPhone ? <button className="small ghost push" disabled={!!busy} onClick={() => { void act('token', { action: 'token', token: '' }); }}>{t('dbForgetToken')}</button> : null}
                </div>
              )}
              {paused ? <p className="composer-note warn">{t('dbPausedHint')}</p> : null}
              {view.error ? <p className="error">{view.error}</p> : null}
              {migrations.length ? (
                <>
                  <table className="db-table">
                    <thead><tr><th>{t('dbVersion')}</th><th>{t('dbName')}</th><th>{t('dbState')}</th><th title={t('dbFilesHint')}>{t('dbFiles')}</th><th /></tr></thead>
                    <tbody>{migrations.map(entry => (
                      <tr key={entry.version} className={`db-${entry.state}`}>
                        <td className="mono">{entry.version}</td>
                        <td>{entry.name}{entry.changedSinceApply ? <span className="muted small"> · {t('dbChanged')}</span> : null}{entry.problem ? <div className="error small">{entry.problem}</div> : null}</td>
                        <td><span className={`badge tone-${STATE_TONE[entry.state]}`}>{t(`dbState_${entry.state}` as 'dbState_applied')}</span>{entry.how === 'check' ? <span className="muted small"> · {t('dbByCheck')}</span> : null}</td>
                        <td className="mono small">{entry.hasCheck ? '✓' : '·'} {entry.hasRollback ? '↩' : '·'}</td>
                        <td>{entry === newestApplied && entry.hasRollback && entry.how === 'ledger' ? <button className="small ghost danger" disabled={!!busy} onClick={() => { void act('rollback', { action: 'rollback', version: entry.version }); }}>{t('dbRollback')}</button> : null}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                  {unknown.length ? (
                    <div className="db-mark">
                      <p className="muted small">{t('dbUnknownHint', { n: unknown.length })}</p>
                      <div className="tg-row">
                        <select value={markUpTo} onChange={event => setMarkUpTo(event.target.value)}>
                          <option value="">{t('dbMarkPick')}</option>
                          {unknown.map(entry => <option key={entry.version} value={entry.version}>{entry.version} {entry.name}</option>)}
                        </select>
                        <button disabled={!!busy || !markUpTo} onClick={() => { void act('mark', { action: 'mark', upTo: markUpTo }); }}>{t('dbMark')}</button>
                      </div>
                    </div>
                  ) : null}
                  {notReady.length ? (
                    <div className="db-ready">
                      <p className="muted small">{t('dbNotReady', { n: notReady.length })}</p>
                      <button onClick={() => { onDraft(prepareRequest(notReady, lang)); onClose(); }}>{t('dbPrepare')}</button>
                    </div>
                  ) : null}
                  {pending.length && !notReady.length && !unknown.length ? (
                    confirm === 'apply' ? (
                      <div className="db-confirm">
                        <p>{t('dbConfirm', { n: pending.length, list: pending.map(entry => entry.version).join(', ') })}</p>
                        <div className="draft-actions"><button className="primary" disabled={!!busy} onClick={() => { void act('apply', { action: 'apply-pending' }); }}>{busy === 'apply' ? t('dbApplying') : t('dbApplyNow')}</button><button className="ghost" disabled={!!busy} onClick={() => setConfirm(null)}>{t('cancel')}</button></div>
                      </div>
                    ) : <button className="primary" disabled={!!busy || !!paused} onClick={() => setConfirm('apply')}>{t('dbApplyAll', { n: pending.length })}</button>
                  ) : null}
                  {!pending.length ? <p className="muted small">{t('dbAllApplied')}</p> : null}
                </>
              ) : null}
              {log.length ? <pre className="doc-code db-log">{log.join('\n')}</pre> : null}
              {view.backups.length ? <details className="db-backups"><summary className="muted small">{t('dbBackups', { n: view.backups.length })}</summary><ul>{view.backups.map(entry => <li key={entry.file} className="mono small">{entry.file}</li>)}</ul></details> : null}
            </>
          )}
          {error ? <p className="error">{error}</p> : null}
        </div>
      </section>
    </div>
  );
}
