// Telegram link: the autopilot asks here only when a person is needed, as numbered choices.

import { useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { TelegramStatus } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';

export function TelegramButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  useEffect(() => { api.telegram().then(setStatus).catch(() => setStatus(null)); }, [open]);
  return (
    <>
      <button className="ghost small" onClick={() => setOpen(true)}><span className={`usage-dot tone-${status?.linked ? 'success' : 'neutral'}`} /> {t('tgButton')}</button>
      {open ? <TelegramPanel onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function TelegramPanel({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [token, setToken] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = (): void => { api.telegram().then(setStatus).catch(caught => setNote(errorText(caught))); };
  useEffect(load, []);
  // while waiting for the user to send the code, look again every few seconds
  useEffect(() => { if (!status?.configured || status.linked) return undefined; const timer = window.setInterval(load, 3000); return () => window.clearInterval(timer); }, [status?.configured, status?.linked]);
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const act = async (body: { token?: string; remove?: boolean; test?: boolean }, done?: string): Promise<void> => {
    setBusy(true); setNote('');
    try { const next = await api.telegramSet(body); setStatus(next); if (done) setNote(done); if (body.token) setToken(''); }
    catch (caught) { setNote(caught instanceof ApiError && caught.details.length ? caught.details.join(' ') : errorText(caught)); }
    finally { setBusy(false); }
  };
  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel tg-panel" role="dialog" aria-modal="true" aria-label={t('tgTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head"><h2>{t('tgTitle')}</h2><button className="ghost push" onClick={onClose}>{t('close')}</button></header>
        <div className="todo-body">
          <p className="muted">{t('tgIntro')}</p>
          {!status?.configured ? (
            <ol className="tg-steps">
              <li>{t('tgStep1')}</li>
              <li>{t('tgStep2')}
                <div className="tg-row"><input type="password" value={token} onChange={event => setToken(event.target.value)} placeholder="123456789:AA..." /><button className="primary" disabled={busy || !token.trim()} onClick={() => { void act({ token }); }}>{t('tgConnect')}</button></div>
              </li>
            </ol>
          ) : !status.linked ? (
            <div className="tg-code">
              <p>{t('tgSendCode', { bot: status.bot ? `@${status.bot}` : t('tgYourBot') })}</p>
              <code className="tg-code-value">{status.linkCode}</code>
              <p className="muted small">{t('tgWaiting')}</p>
              <button className="ghost small" onClick={() => { void act({ remove: true }); }}>{t('tgRemove')}</button>
            </div>
          ) : (
            <div className="tg-linked">
              <p><span className="badge tone-success">{t('tgLinked')}</span>{status.bot ? <span className="muted"> @{status.bot}</span> : null}</p>
              <p className="muted small">{t('tgLinkedHint')}</p>
              <div className="draft-actions"><button disabled={busy} onClick={() => { void act({ test: true }, t('tgTestSent')); }}>{t('tgTest')}</button><button className="ghost danger" onClick={() => { void act({ remove: true }); }}>{t('tgRemove')}</button></div>
            </div>
          )}
          {status?.error ? <p className="error">{status.error}</p> : null}
          {note ? <p className="editor-note">{note}</p> : null}
        </div>
      </section>
    </div>
  );
}
