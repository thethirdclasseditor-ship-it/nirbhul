import katex from 'katex';

export type MathSegment =
  | { kind: 'text'; value: string }
  | { kind: 'katex'; html: string; displayMode: boolean }
  | { kind: 'matrix'; rows: string[][]; bracket: 'square' | 'determinant' };

const KATEX_SAFE_OPTIONS = {
  throwOnError: false,
  strict: 'ignore' as const,
  trust: false, // Strictly disables \href, \url, \htmlClass to eliminate XSS vectors
  maxSize: 10,
  maxExpand: 100,
};

/**
 * Safely renders a LaTeX string to HTML via KaTeX with `trust: false`.
 */
export function renderSafeKatex(latex: string, displayMode = false): string {
  const trimmed = latex.trim();
  if (!trimmed) return '';
  try {
    return katex.renderToString(trimmed, {
      ...KATEX_SAFE_OPTIONS,
      displayMode,
    });
  } catch {
    return trimmed;
  }
}

/**
 * Parses legacy textbook matrix notation like `[[1, 2], [3, 4]]` into structured grid rows.
 */
function parseSquareMatrix(raw: string): string[][] | null {
  const inner = raw.slice(1, -1).trim();
  const rowMatches = inner.match(/\[[^\]]+\]/g);
  if (!rowMatches || rowMatches.length === 0) return null;

  const rows: string[][] = [];
  for (const rowStr of rowMatches) {
    const cells = rowStr
      .slice(1, -1)
      .split(',')
      .map((cell) => cell.trim())
      .filter((cell) => cell.length > 0);
    if (cells.length === 0) return null;
    rows.push(cells);
  }
  return rows.length > 0 ? rows : null;
}

/**
 * Splits a single line into plain text, inline `$...$` / display `$$...$$` KaTeX,
 * and `[[a, b], [c, d]]` matrix blocks so mobile iPhone 12 screens render crisp grids.
 */
function tokenizeInline(line: string): MathSegment[] {
  const segments: MathSegment[] = [];
  const tokenRe =
    /(\$\$[\s\S]+?\$\$|\$(?!\s)[^$\n]+?(?<!\s)\$|\[\[\s*[^\]]+\](?:\s*,\s*\[[^\]]+\])*\s*\])/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(line)) !== null) {
    const start = match.index;
    const token = match[0];

    if (start > lastIndex) {
      segments.push({ kind: 'text', value: line.slice(lastIndex, start) });
    }

    if (token.startsWith('$$') && token.endsWith('$$')) {
      const expr = token.slice(2, -2);
      segments.push({
        kind: 'katex',
        html: renderSafeKatex(expr, true),
        displayMode: true,
      });
    } else if (token.startsWith('$') && token.endsWith('$')) {
      const expr = token.slice(1, -1);
      segments.push({
        kind: 'katex',
        html: renderSafeKatex(expr, false),
        displayMode: false,
      });
    } else if (token.startsWith('[[')) {
      const rows = parseSquareMatrix(token);
      if (rows) {
        segments.push({ kind: 'matrix', rows, bracket: 'square' });
      } else {
        segments.push({ kind: 'text', value: token });
      }
    } else {
      segments.push({ kind: 'text', value: token });
    }

    lastIndex = start + token.length;
  }

  if (lastIndex < line.length) {
    segments.push({ kind: 'text', value: line.slice(lastIndex) });
  }

  return segments;
}

/**
 * Full block tokenizer supporting:
 * 1. Multi-line determinant blocks where consecutive lines look like `| a  b  c |`
 * 2. Display & inline KaTeX (`$$...$$`, `$...$`)
 * 3. Pure-CSS textbook square matrices (`[[a,b],[c,d]]`)
 * 4. Plain Bangla / Unicode text (zero raw HTML passthrough)
 */
export function tokenizeMathText(input: string): MathSegment[] {
  if (!input) return [];

  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const output: MathSegment[] = [];
  let i = 0;

  const isDetLine = (line: string): boolean => {
    const t = line.trim();
    return t.length >= 3 && t.startsWith('|') && t.endsWith('|') && !t.startsWith('||');
  };

  while (i < lines.length) {
    const currentLine = lines[i] ?? '';

    if (isDetLine(currentLine)) {
      const detRows: string[][] = [];
      let j = i;
      while (j < lines.length && isDetLine(lines[j] ?? '')) {
        const rawRow = (lines[j] ?? '').trim().slice(1, -1).trim();
        const cells = rawRow.includes(',')
          ? rawRow.split(',').map((c) => c.trim())
          : rawRow.split(/\s{2,}|\t|\s+/).map((c) => c.trim());
        detRows.push(cells.filter(Boolean));
        j += 1;
      }

      if (detRows.length >= 2) {
        output.push({ kind: 'matrix', rows: detRows, bracket: 'determinant' });
        i = j;
        if (i < lines.length) {
          output.push({ kind: 'text', value: '\n' });
        }
        continue;
      }
    }

    const lineSegments = tokenizeInline(currentLine);
    output.push(...lineSegments);
    if (i < lines.length - 1) {
      output.push({ kind: 'text', value: '\n' });
    }
    i += 1;
  }

  return output;
}
