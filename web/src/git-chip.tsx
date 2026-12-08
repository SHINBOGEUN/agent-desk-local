// The project's Git state at a glance: branch, files not committed yet, commits not pushed yet.

import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { GitState } from './api.ts';
import { useI18n } from './i18n.ts';

export function useGitState(project: string): { git: GitState | null; reload: () => void } {
  const { lang } = useI18n();
  const [git, setGit] = useState<GitState | null>(null);
  const reload = useCallback(() => { api.git(project, null, lang).then(setGit).catch(() => setGit(null)); }, [project, lang]);
  useEffect(() => {
    setGit(null);
    reload();
    // edits made outside the dashboard show up within a minute, and at once when the tab is visible again
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 60_000);
    const onVisible = (): void => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [reload]);
  return { git, reload };
}

export function GitChip({ project, activeRunId }: { project: string; activeRunId: number | null }) {
  const { t } = useI18n();
  const { git, reload } = useGitState(project);
  // a run that just ended may have changed files
  useEffect(() => { if (activeRunId === null) reload(); }, [activeRunId, reload]);
  if (!git?.repo) return null;
  const changed = git.files.filter(file => !file.harness).length;
  const tone = git.behind ? 'warning' : changed || git.ahead ? 'claude' : 'success';
  const parts = [
    changed ? t('gitChanged', { n: changed }) : t('gitClean'),
    ...(git.ahead ? [t('gitAhead', { n: git.ahead })] : []),
    ...(git.behind ? [t('gitBehind', { n: git.behind })] : []),
    ...(!git.upstream ? [t('gitNoUpstream')] : []),
  ];
  const title = `${git.branch ?? '?'}${git.upstream ? ` → ${git.upstream}` : ''}\n${parts.join('\n')}`;
  // short in the bar, in words in the tooltip
  const short = [changed ? t('gitChangedShort', { n: changed }) : '✓', ...(git.ahead ? [`↑${git.ahead}`] : []), ...(git.behind ? [`↓${git.behind}`] : [])];
  return (
    <span className="git-chip" title={title}>
      <span className={`usage-dot tone-${tone}`} aria-hidden="true" />
      <span className="mono">{git.branch ?? '?'}</span>
      <span className="muted">{short.join(' ')}</span>
    </span>
  );
}
