import { Fragment, useMemo, type CSSProperties } from 'react';
import { tokenizeMathText } from '@lib/mathRenderer';

interface MathContentProps {
  text: string;
  className?: string;
}

export function MathContent({ text, className }: MathContentProps) {
  const segments = useMemo(() => tokenizeMathText(text), [text]);

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <Fragment key={idx}>{seg.value}</Fragment>;
        }

        if (seg.kind === 'katex') {
          return (
            <span
              key={idx}
              className={seg.displayMode ? 'nb-katex-block' : 'nb-katex-inline'}
              dangerouslySetInnerHTML={{ __html: seg.html }}
            />
          );
        }

        const maxCols = Math.max(1, ...seg.rows.map((r) => r.length));
        const gridStyle: CSSProperties = {
          gridTemplateColumns: `repeat(${maxCols}, auto)`,
        };

        return (
          <span key={idx} className="nb-matrix-scroll">
            <span
              className={`nb-matrix-box ${
                seg.bracket === 'determinant' ? 'is-determinant' : 'is-square'
              }`}
              style={gridStyle}
              role="math"
              aria-label={seg.bracket === 'determinant' ? 'নির্ণায়ক' : 'ম্যাট্রিক্স'}
            >
              {seg.rows.flatMap((row, rIdx) =>
                row.map((cell, cIdx) => (
                  <span key={`${rIdx}-${cIdx}`} className="nb-matrix-cell">
                    {cell}
                  </span>
                )),
              )}
            </span>
          </span>
        );
      })}
    </span>
  );
}
