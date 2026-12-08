// The dashboard on a phone over Tailscale: turning it on (on the PC), pairing a phone with a one-time code, and the
// pairing screen a phone sees first.

import { useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { RemoteView } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';
import { QrCode } from './qr-view.tsx';

export function RemoteButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<RemoteView | null>(null);
  useEffect(() => { api.remote().then(setView).catch(() => setView(null)); }, [open]);
  const tone = view?.listening ? 'success' : view?.enabled ? 'warning' : 'neutral';
  return (
    <>
      <button className="ghost small" onClick={() => setOpen(true)}><span className={`usage-dot tone-${tone}`} /> {t('rmButton')}</button>
      {open ? <RemotePanel onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function RemotePanel({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n();
  const [view, setView] = useState<RemoteView | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const load = (): void => { api.remote().then(setView).catch(caught => setNote(errorText(caught))); };
  useEffect(load, []);
  // while a code is open, look every few seconds so a new device shows up by itself
  useEffect(() => { if (!view?.pairing) return undefined; const timer = window.setInterval(load, 3000); return () => window.clearInterval(timer); }, [view?.pairing?.code]);
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const act = async (body: Parameters<typeof api.remoteSet>[0], done?: string): Promise<void> => {
    setBusy(true); setNote('');
    try { setView(await api.remoteSet(body)); if (done) setNote(done); } catch (caught) { setNote(errorText(caught)); } finally { setBusy(false); }
  };
  const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel rm-panel" role="dialog" aria-modal="true" aria-label={t('rmTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head"><h2>{t('rmTitle')}</h2><button className="ghost push" onClick={onClose}>{t('close')}</button></header>
        <div className="todo-body">
          <p className="muted">{t('rmIntro')}</p>
          {!view ? null : !view.tailscale ? (
            <ol className="tg-steps">
              <li>{t('rmStep1')} <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a></li>
              <li>{t('rmStep2')}</li>
              <li>{t('rmStep3')} <button className="small" onClick={load}>{t('rmCheckAgain')}</button></li>
            </ol>
          ) : (
            <>
              <div className="rm-row">
                <span className={`badge tone-${view.listening ? 'success' : view.enabled ? 'warning' : 'neutral'}`}>{view.listening ? t('rmOn') : view.enabled ? t('rmStarting') : t('rmOff')}</span>
                <span className="muted small">Tailscale {view.tailscale}</span>
                <button className={view.enabled ? 'ghost small push' : 'primary small push'} disabled={busy} onClick={() => { void act({ enable: !view.enabled }); }}>{view.enabled ? t('rmTurnOff') : t('rmTurnOn')}</button>
              </div>
              {view.error ? <p className="error small">{view.error}</p> : null}
              {view.url ? (
                <div className="rm-link">
                  <QrCode text={view.url} size={148} />
                  <div className="rm-link-text">
                    <code className="rm-url">{view.url}</code>
                    <p className="muted small">{t('rmScan')}</p>
                    <div className="draft-actions">
                      <button className="small" onClick={() => { void navigator.clipboard?.writeText(view.url!).then(() => setCopied(true)); }}>{copied ? t('rmCopied') : t('rmCopy')}</button>
                      {view.telegram ? <button className="small" disabled={busy} onClick={() => { void act({ sendTelegram: true }, t('rmSent')); }}>{t('rmSendTelegram')}</button> : null}
                    </div>
                    <p className="muted small">{t('rmFirewall')}</p>
                  </div>
                </div>
              ) : null}
              {view.listening ? (
                <div className="rm-pair">
                  <div className="label">{t('rmPairTitle')}</div>
                  {view.pairing ? (
                    <div className="tg-code">
                      <code className="tg-code-value">{view.pairing.code.replace(/(.{4})/, '$1-')}</code>
                      <p className="muted small">{t('rmPairHint', { time: when(view.pairing.expires) })}</p>
                    </div>
                  ) : <button disabled={busy} onClick={() => { void act({ newCode: true }); }}>{t('rmNewCode')}</button>}
                </div>
              ) : null}
              {view.devices.length ? (
                <div className="rm-devices">
                  <div className="label">{t('rmDevices')}</div>
                  <ul>{view.devices.map(device => (
                    <li key={device.id}><span>{device.name}</span><span className="muted small">{t('rmLastSeen', { time: when(device.lastSeen ?? device.createdAt) })}</span><button className="ghost small danger push" onClick={() => { void act({ remove: device.id }); }}>{t('rmRemove')}</button></li>
                  ))}</ul>
                </div>
              ) : null}
            </>
          )}
          {note ? <p className="editor-note">{note}</p> : null}
        </div>
      </section>
    </div>
  );
}

const guessName = (): string => {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return /SM-|Samsung/i.test(agent) ? 'Galaxy' : 'Android';
  return 'Phone';
};

/** What a phone sees before it is paired. */
export function PairScreen({ onPaired }: { onPaired: () => void }) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [name, setName] = useState(guessName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    setBusy(true); setError('');
    try { await api.pair(code, name); onPaired(); } catch (caught) { setError(caught instanceof ApiError ? caught.message : errorText(caught)); } finally { setBusy(false); }
  };
  return (
    <div className="pair-screen">
      <form className="pair-card" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><span>Agent Desk</span></div>
        <h1>{t('pairTitle')}</h1>
        <p className="muted">{t('pairIntro')}</p>
        <label>{t('pairCode')}<input value={code} autoFocus autoCapitalize="characters" autoComplete="one-time-code" inputMode="text" placeholder="ABCD-EFGH" onChange={event => setCode(event.target.value)} /></label>
        <label>{t('pairName')}<input value={name} onChange={event => setName(event.target.value)} /></label>
        {error ? <p className="error small">{error}</p> : null}
        <button className="primary" disabled={busy || code.replace(/[\s-]/g, '').length < 8}>{t('pairConnect')}</button>
      </form>
    </div>
  );
}
