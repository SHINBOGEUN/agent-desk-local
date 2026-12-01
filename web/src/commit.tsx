// Commit (and push) from the dashboard: the user picks the files and checks the message the builder suggested.
// Secrets cannot be picked; the harness's own folder (.agent-desk/) starts unpicked.

import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { GitState } from './api.ts';
import { useI18n } from './i18n.ts';
import { errorText } from './util.ts';

export function CommitDialog({ project, runId, busy, onClose }: { project: string; runId: number | null; busy: boolean; onClose: () => void }) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<GitState | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState('');
  const [push, setPush] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [done, setDone] = useState<{ commit: string; push?: { ok: boolean; output: string } } | null>(null);

  const load = (): void => {
    api.git(project, runId, lang).then(info => {
      setState(info);
      setPicked(Object.fromEntries(info.files.map(file => [file.path, !file.secret && !file.harness])));
      setMessage(current => current || info.suggested);
      setPush(info.push);
    }).catch(caught => setError([errorText(caught)]));
  };
  useEffect(load, [project, runId]);
  useEffect(() => { const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);

  const groups = useMemo(() => {
    const files = state?.files ?? [];
    return { project: files.filter(file => !file.harness && !file.secret), harness: files.filter(file => file.harness), secrets: files.filter(file => file.secret) };
  }, [state]);
  const chosen = Object.entries(picked).filter(([, on]) => on).map(([file]) => file);

  const commit = async (): Promise<void> => {
    setWorking(true); setError([]);
    try {
      const reply = await api.commit({ project, files: chosen, message, push, lang });
      setDone({ commit: reply.commit.output, ...(reply.push ? { push: reply.push } : {}) });
      load();
    } catch (caught) {
      setError(caught instanceof ApiError && caught.details.length ? caught.details : [errorText(caught)]);
    } finally { setWorking(false); }
  };

  const suggest = async (): Promise<void> => {
    setSuggesting(true); setError([]);
    try {
      const reply = await api.commitSuggest(project, chosen, lang);
      if (reply.ok && reply.message) setMessage(reply.message); else setError([reply.error ?? t('commitSuggestFailed')]);
    } catch (caught) { setError(caught instanceof ApiError && caught.details.length ? caught.details : [errorText(caught)]); } finally { setSuggesting(false); }
  };

  const row = (file: GitState['files'][number], disabled = false) => (
    <li key={file.path}>
      <label className={disabled ? 'muted' : ''}>
        <input type="checkbox" disabled={disabled} checked={picked[file.path] ?? false} onChange={event => setPicked(current => ({ ...current, [file.path]: event.target.checked }))} />
        <span className="commit-code">{file.untracked ? t('commitNew') : file.code.includes('D') ? t('commitDeleted') : t('commitModified')}</span>
        <span className="mono">{file.path}</span>
      </label>
    </li>
  );

  return (
    <div className="overlay" onClick={onClose}>
      <section className="todo-panel commit-dialog" role="dialog" aria-modal="true" aria-label={t('commitTitle')} onClick={event => event.stopPropagation()}>
        <header className="settings-head">
          <h2>{t('commitTitle')}</h2>
          {state?.branch ? <span className="muted small">{t('commitBranch', { branch: state.branch })}{state.upstream ? ` → ${state.upstream}` : ` (${t('commitNoUpstream')})`}{state.ahead ? ` · ${t('commitAhead', { n: state.ahead })}` : ''}</span> : null}
          <button className="ghost push" onClick={onClose}>{t('close')}</button>
        </header>
        <div className="todo-body">
          {state && !state.repo ? <p className="error">{t('commitNoRepo')}</p> : null}
          {done ? (
            <div className="todo-design">
              <p><strong>{t('commitDone')}</strong></p>
              <pre className="draft-body">{done.commit}</pre>
              {done.push ? <p className={done.push.ok ? '' : 'error'}>{done.push.ok ? t('commitPushed') : t('commitPushFailed')}</p> : null}
              {done.push && !done.push.ok ? <pre className="draft-body">{done.push.output}</pre> : null}
            </div>
          ) : null}
          {state?.repo && !state.files.length && !done ? <p className="muted">{t('commitNothing')}</p> : null}
          {state?.repo && state.files.length ? (
            <>
              <div>
                <div className="label">{t('commitFiles', { n: chosen.length })}</div>
                <ul className="commit-files">{groups.project.map(file => row(file))}</ul>
                {groups.harness.length ? <details><summary className="muted small">{t('commitHarness', { n: groups.harness.length })}</summary><ul className="commit-files">{groups.harness.map(file => row(file))}</ul></details> : null}
                {groups.secrets.length ? <><p className="editor-note warn">{t('commitSecrets')}</p><ul className="commit-files">{groups.secrets.map(file => row(file, true))}</ul></> : null}
              </div>
              <div>
                <div className="label">{t('commitMessage')}<button className="ghost small push" disabled={busy || suggesting || !chosen.length} onClick={() => { void suggest(); }}>{suggesting ? t('commitSuggesting') : t('commitSuggest')}</button></div>
                <textarea rows={5} value={message} onChange={event => setMessage(event.target.value)} placeholder={t('commitMessagePlaceholder')} />
                {state.suggested ? <p className="muted small">{t('commitSuggested')}</p> : null}
                {state.suggestedProblems.length ? <p className="editor-note warn">{state.suggestedProblems.join(' ')}</p> : null}
              </div>
              {error.length ? <ul className="error">{error.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
              <div className="draft-actions">
                <label className="commit-push"><input type="checkbox" checked={push} onChange={event => setPush(event.target.checked)} />{t('commitAlsoPush')}</label>
                <button className="primary" disabled={busy || working || !chosen.length || !message.trim()} onClick={() => { void commit(); }}>{working ? t('commitWorking') : push ? t('commitAndPush') : t('commitOnly')}</button>
              </div>
              {busy ? <p className="muted small">{t('commitBusy')}</p> : null}
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
