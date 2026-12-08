import { useMemo } from 'react';
import { qrMatrix } from './qr.ts';

/** A QR code as SVG (dark on a white quiet zone, so phone cameras read it on the dark dashboard). */
export function QrCode({ text, size = 168 }: { text: string; size?: number }) {
  const grid = useMemo(() => qrMatrix(text), [text]);
  if (!grid) return null;
  const n = grid.length + 8;
  const path = grid.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={text} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
