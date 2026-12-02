// Autopilot in the dashboard: the start form in the to-do list, and a banner that follows it while it runs.

import { useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { Autopilot } from './api.ts';
import { useI18n } from './i18n.ts';
import { sameProject } from './model.ts';
import { errorText } from './util.ts';

/** The autopilot state, polled while one exists. */
export function useAutopilot(): { pilot: Autopilot | null; refresh: () => void } {
  const [pilot, setPilot] = useState<Autopilot | null>(null);
  const refresh = (): void => { api.autopilot().then(reply => setPilot(reply.autopilot)).catch(() => undefined); };
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, []);
  return { pilot, refresh };
}

export function AutopilotForm({ project, open, busy, onStarted }: { project: string; open: number; busy: boolean; onStarted: () => void }) {
  const { t, lang } = useI18n();
  const [shown, setShown] = useState(false);
  const [commit, setCommit] = useState(true);
  const [push, setPush] = useState(true);
  const [goOn, setGoOn] = useState(false);
  const [dirty, setDirty] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => { if (shown) api.git(project, null, lang).then(state => setDirty(state.files.filter(file => !file.harness && !file.secret).length)).catch(() => setDirty(0)); }, [shown, project, lang]);
  if (!open) return null;
  const start = async (): Promise<void> => {
    setError('');
    try { await api.autopilotStart({ project, commit, push: commit && push, continueOnReview: goOn, lang }); onStarted(); }
    catch (caught) { setError(caught instanceof ApiError && caught.details.length ? caught.details.join(' ') : errorText(caught)); }
  };
  return (
    <div className="autopilot-form">
      {!shown ? <button className="ghost small" disabled={busy} onClick={() => setShown(true)}>{t('apOpen', { n: open })}</button> : (
        <>
          <p className="muted small">{t('apHint')}</p>
          <label><input type="checkbox" checked={commit} onChange={event => setCommit(event.target.checked)} />{t('apCommit')}</label>
          <label className={commit ? '' : 'muted'}><input type="checkbox" disabled={!commit} checked={commit && push} onChange={event => setPush(event.target.checked)} />{t('apPush')}</label>
          <label><input type="checkbox" checked={goOn} onChange={event => setGoOn(event.target.checked)} />{t('apGoOn')}</label>
          {dirty && commit ? <p className="editor-note warn">{t('apDirty', { n: dirty })}</p> : null}
          {error ? <p className="error">{error}</p> : null}
          <div className="draft-actions">
            <button className="primary" disabled={busy} onClick={() => { void start(); }}>{t('apStart', { n: open })}</button>
            <button className="ghost" onClick={() => setShown(false)}>{t('cancel')}</button>
          </div>
        </>
      )}
    </div>
  );
}

export function AutopilotBanner({ pilot, project, onChanged, onOpenRun }: { pilot: Autopilot | null; project: string; onChanged: () => void; onOpenRun: (id: number) => void }) {
  const { t } = useI18n();
  const [hidden, setHidden] = useState<string | null>(null);
  if (!pilot || !sameProject(pilot.project, project) || hidden === pilot.startedAt) return null;
  const live = pilot.state === 'running' || pilot.state === 'stopping';
  const done = pilot.log.filter(row => row.status === 'completed').length;
  const current = pilot.log.at(-1);
  const stop = async (now: boolean): Promise<void> => { try { await api.autopilotStop(now); onChanged(); } catch { /* shown on next poll */ } };
  return (
    <div className={`autopilot-banner state-${pilot.state}`}>
      <div className="ap-line">
        <span className={`badge tone-${live ? 'warning' : pilot.state === 'done' ? 'success' : 'neutral'}`}>{t(`apState_${pilot.state}` as 'apState_running')}</span>
        <span className="ap-progress">{t('apProgress', { done, total: pilot.items.length })}</span>
        {live && current ? <button className="link" onClick={() => current.runId && onOpenRun(current.runId)}>{current.item} {current.title}{current.runId ? ` · #${current.runId}` : ''}</button> : null}
        <span className="push" />
        {live && pilot.state === 'running' ? <button className="small ghost" onClick={() => { void stop(false); }}>{t('apStopAfter')}</button> : null}
        {live ? <button className="small ghost danger" onClick={() => { void stop(true); }}>{t('apStopNow')}</button> : <button className="small ghost" onClick={() => setHidden(pilot.startedAt)}>{t('close')}</button>}
      </div>
      {!live && pilot.reason ? <p className="ap-reason">{pilot.reason}</p> : null}
      {pilot.log.length ? (
        <details className="ap-log"><summary>{t('apLog', { n: pilot.log.length })}</summary>
          <ul>{pilot.log.map(row => (
            <li key={row.item}>
              <span className={`badge tone-${row.status === 'completed' ? 'success' : row.status === 'running' ? 'warning' : 'danger'}`}>{row.item}</span>
              <span>{row.title}</span>
              {row.runId ? <button className="link" onClick={() => onOpenRun(row.runId!)}>#{row.runId}</button> : null}
              {row.commit ? <span className="muted small">{t('apCommitted', { msg: row.commit })}{row.pushed ? ` · ${t('apPushed')}` : ''}</span> : null}
            </li>
          ))}</ul>
        </details>
      ) : null}
    </div>
  );
}
