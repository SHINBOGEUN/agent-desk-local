// Start the project for a look: a dev server's address (and the phone's), or an Expo QR code for Expo Go.

import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { PreviewView } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';
import { projectName } from './model.ts';
import { QrCode } from './qr-view.tsx';

export function usePreview(project: string, watching: boolean): { view: PreviewView | null; reload: () => void } {
  const [view, setView] = useState<PreviewView | null>(null);
  const reload = useCallback(() => { api.preview(project).then(setView).catch(() => setView(null)); }, [project]);
  const live = view?.state.status === 'starting' || view?.state.status === 'running';
  useEffect(() => {
    reload();
    // quick while the panel is open, slow otherwise (only to keep the button's dot honest)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, watching ? 2000 : live ? 15_000 : 60_000);
    return () => window.clearInterval(timer);
  }, [reload, watching, live]);
  return { view, reload };
}

export function PreviewPanel({ project, onPhone, onClose }: { project: string; onPhone: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { view, reload } = usePreview(project, true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [portText, setPortText] = useState('');
  useEffect(() => { if (view) setPortText(current => current || String(view.port ?? '')); }, [view?.port]); // eslint-disable-line react-hooks/exhaustive-deps
  const savePort = async (port: number | null): Promise<void> => {
    setBusy(true); setError('');
    try { const next = await api.previewPort(project, port); setPortText(String(next.port ?? '')); reload(); } catch (caught) { setError(errorText(caught)); } finally { setBusy(false); }
  };
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const act = async (action: 'start' | 'stop'): Promise<void> => {
    setBusy(true); setError('');
    try { await api.previewSet(project, action); reload(); } catch (caught) { setError(errorText(caught)); } finally { setBusy(false); }
  };
  const state = view?.state;
  const live = state?.status === 'starting' || state?.status === 'running';
  const urls = view?.state.urls ?? [];
  const phoneUrls = view?.phoneUrls ?? [];
  const expo = urls.filter(url => url.startsWith('exp'));
  // Expo's http address only serves the app's manifest (JSON) to Expo Go, so it is not shown as a page to open
  const isExpo = state?.kind === 'expo' || expo.length > 0;
  const web = isExpo ? [] : urls.map((url, index) => ({ pc: url, phone: phoneUrls[index] ?? url })).filter(entry => !entry.pc.startsWith('exp'));
  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel pv-panel" role="dialog" aria-modal="true" aria-label={t('pvTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head"><h2>{t('pvTitle')}</h2><button className="ghost push" onClick={onClose}>{t('close')}</button></header>
        <div className="todo-body">
          {!view ? <p className="muted">…</p> : !view.plan ? (
            <div className="pv-none">
              <p>{t('pvNone')}</p>
              <pre className="doc-code">{'"preview": { "command": "npm run dev", "url": "http://localhost:5173" }'}</pre>
              <p className="muted small">{t('pvNoneHint')}</p>
            </div>
          ) : (
            <>
              <div className="rm-row">
                <span className={`badge tone-${live ? 'success' : state?.status === 'exited' ? 'warning' : 'neutral'}`}>{live ? t('pvRunning') : state?.status === 'exited' ? t('pvExited', { code: state.exitCode ?? '-' }) : t('pvIdle')}</span>
                <code className="small">{state?.command ?? view.plan.command}</code>
                {live ? <button className="ghost small danger push" disabled={busy} onClick={() => { void act('stop'); }}>{t('pvStop')}</button>
                  : <button className="primary small push" disabled={busy} onClick={() => { void act('start'); }}>{t('pvStart')}</button>}
              </div>
              <p className="muted small">{t('pvSource', { source: state?.source ?? view.plan.source })}</p>
              {view.plan.kind !== 'script' && !onPhone ? (
                <form className="pv-port" onSubmit={event => { event.preventDefault(); const port = Number(portText); if (Number.isInteger(port)) void savePort(port); }}>
                  <label>{t('pvPort')}<input inputMode="numeric" value={portText} onChange={event => setPortText(event.target.value.replace(/\D/g, '').slice(0, 5))} /></label>
                  <button className="small" disabled={busy || !portText || Number(portText) === view.port}>{t('pvPortSave')}</button>
                  {view.portChosen ? <button type="button" className="small ghost" disabled={busy} onClick={() => { setPortText(''); void savePort(null); }}>{t('pvPortReset')}</button> : null}
                  {live && state?.command && state.command !== view.plan.command ? <span className="muted small">{t('pvPortRestart')}</span> : null}
                </form>
              ) : null}
              {view.otherProject ? <p className="composer-note warn">{t('pvOther', { name: projectName(view.otherProject) })}</p> : null}
              {expo.length ? (
                <div className="rm-link">
                  <QrCode text={expo[expo.length - 1]!} size={168} />
                  <div className="rm-link-text">
                    <code className="rm-url">{expo[expo.length - 1]}</code>
                    <p className="muted small">{t('pvExpoHint')}</p>
                    {onPhone ? <a className="button-link" href={expo[expo.length - 1]}>{t('pvOpenExpo')}</a> : null}
                  </div>
                </div>
              ) : null}
              {web.length ? (
                <ul className="pv-urls">{web.map(entry => (
                  <li key={entry.pc}>
                    <a href={onPhone ? entry.phone : entry.pc} target="_blank" rel="noreferrer">{onPhone ? entry.phone : entry.pc}</a>
                    {!onPhone && view.phoneHost && entry.phone !== entry.pc ? <details className="pv-phone"><summary className="muted small">{t('pvPhoneQr')}</summary><QrCode text={entry.phone} size={140} /><code className="small">{entry.phone}</code></details> : null}
                  </li>
                ))}</ul>
              ) : null}
              {live && !urls.length ? <p className="muted small">{t('pvWaitingUrl')}</p> : null}
              {!view.phoneHost && !onPhone ? <p className="muted small">{t('pvNoPhone')}</p> : null}
              {state?.log.length ? <pre className="doc-code pv-log">{state.log.slice(-30).join('\n')}</pre> : null}
            </>
          )}
          {error ? <p className="error">{error}</p> : null}
        </div>
      </section>
    </div>
  );
}
