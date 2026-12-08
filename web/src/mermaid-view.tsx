// A Mermaid diagram from its source. The library is large, so it loads only when a document with a diagram opens.

import { useEffect, useRef, useState } from 'react';

type MermaidApi = { initialize: (config: Record<string, unknown>) => void; render: (id: string, code: string) => Promise<{ svg: string }> };
let loading: Promise<MermaidApi> | null = null;
let counter = 0;

function loadMermaid(): Promise<MermaidApi> {
  loading ??= (async () => {
    // @ts-ignore -- typed by the package once installed; kept loose so the dashboard builds before that
    const module = await import('mermaid') as { default: MermaidApi };
    const mermaid = module.default;
    // the dashboard is always dark
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark', fontFamily: 'inherit' });
    return mermaid;
  })();
  return loading;
}

export function MermaidView({ code }: { code: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [showSource, setShowSource] = useState(false);
  useEffect(() => {
    let live = true;
    setError('');
    loadMermaid()
      .then(mermaid => mermaid.render(`mmd-${++counter}`, code))
      // securityLevel "strict" sanitizes the SVG before it is returned
      .then(({ svg }) => { if (live && box.current) box.current.innerHTML = svg; })
      .catch((caught: unknown) => { if (live) setError(caught instanceof Error ? caught.message.split('\n')[0]! : String(caught)); });
    return () => { live = false; };
  }, [code]);
  return (
    <figure className="mermaid-figure">
      {error ? <p className="error small">Mermaid: {error}</p> : <div ref={box} className="mermaid-svg" />}
      <button className="link" onClick={() => setShowSource(value => !value)}>{showSource ? '−' : '+'} source</button>
      {showSource || error ? <pre className="doc-code">{code}</pre> : null}
    </figure>
  );
}
