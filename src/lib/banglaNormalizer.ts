/**
 * 4-Stage Bengali Quality & Zero-Duplicate Engine
 * Works identically in Node 22 CLI compilers, Cloudflare Workers, and the browser Admin Dry-Run Importer.
 */

const BN_TO_EN_DIGIT: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

// Placeholder tokens to preserve valid Bengali ZWJ/ZWNJ typography during display cleanup
const RA_ZWJ_HASANTA = '\u09B0\u200D\u09CD';
const RA_ZWJ_PLACEHOLDER = '__NB_RA_ZWJ__';

const HASANTA_ZWNJ = '\u09CD\u200C';
const HASANTA_ZWNJ_PLACEHOLDER = '__NB_HASANTA_ZWNJ__';

/**
 * Stage 1A — Display-safe Bengali Unicode NFC cleanup.
 * Fixes decomposed nuktas (য+় -> য়), strips BOM/ZWSP/soft-hyphens,
 * preserves valid র‍্য (ZWJ) and ্‌ (ZWNJ) sequences, and normalizes line spacing.
 */
export function cleanBanglaDisplayText(raw: string): string {
  if (!raw) return '';

  const nfc = raw.normalize('NFC');
  const protectedText = nfc
    .replaceAll(RA_ZWJ_HASANTA, RA_ZWJ_PLACEHOLDER)
    .replaceAll(HASANTA_ZWNJ, HASANTA_ZWNJ_PLACEHOLDER);

  const stripped = protectedText
    // Strip BOM, ZWSP, stray ZWJ/ZWNJ, Word Joiner, Soft Hyphen
    .replace(/[\uFEFF\u200B\u200C\u200D\u2060\u00AD]/g, '')
    // Normalize non-breaking spaces to regular space
    .replace(/\u00A0/g, ' ')
    // Normalize CRLF -> LF
    .replace(/\r\n?/g, '\n')
    // Collapse multiple spaces/tabs on each line while keeping intentional newlines (for stems/statements)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    // Collapse 3+ consecutive blank lines down to 2
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return stripped
    .replaceAll(RA_ZWJ_PLACEHOLDER, RA_ZWJ_HASANTA)
    .replaceAll(HASANTA_ZWNJ_PLACEHOLDER, HASANTA_ZWNJ);
}

/**
 * Stage 1B — Aggressive canonical comparison key for exact hashing and fuzzy matching.
 * Folds Bangla/ASCII digits, strips leading numbering ('১.', '15)', '(ক)'), punctuation, and zero-width chars.
 */
export function toBanglaComparisonKey(raw: string): string {
  if (!raw) return '';

  const folded = raw
    .normalize('NFC')
    .replace(/[\uFEFF\u200B\u200C\u200D\u2060\u00AD]/g, '')
    .replace(/[০-৯]/g, (ch) => BN_TO_EN_DIGIT[ch] ?? ch)
    .toLowerCase()
    .trim()
    // Strip leading question/option numbering markers like "12.", "১)", "(ক)", "a."
    .replace(/^(?:\(?\s*(?:[0-9]{1,4}|[a-d]|[কখগঘ])\s*[.):-]\s*)+/i, '')
    // Remove punctuation & decorative symbols (keep Bangla, Latin, ASCII digits, math operators)
    .replace(/[।,.;:?!'"`~()[\]{}<>—–_|/\\•·★☆]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return folded;
}

/**
 * Universal SHA-256 hex digest using standard Web Crypto API (Node 22+, Workers, Browsers).
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Stage 2A — Shuffled-Option-Proof MCQ Content Hash (SHA-256).
 * Sorting normalized options ensures identical questions with scrambled A/B/C/D order yield the exact same hash.
 */
export async function computeMcqContentHash(input: {
  stem?: string;
  question: string;
  options: readonly [string, string, string, string];
}): Promise<string> {
  const normStem = toBanglaComparisonKey(input.stem ?? '');
  const normQuestion = toBanglaComparisonKey(input.question);
  const sortedOptions = input.options
    .map((opt) => toBanglaComparisonKey(opt))
    .sort((a, b) => a.localeCompare(b, 'en'));

  const canonical = `mcq|${normStem}|${normQuestion}|${sortedOptions.join('|')}`;
  return sha256Hex(canonical);
}

/**
 * Stage 2B — Canonical CQ Content Hash (SHA-256).
 */
export async function computeCqContentHash(input: {
  stem: string;
  parts: {
    a: { q: string };
    b: { q: string };
    c: { q: string };
    d?: { q: string };
  };
}): Promise<string> {
  const canonical = [
    'cq',
    toBanglaComparisonKey(input.stem),
    toBanglaComparisonKey(input.parts.a.q),
    toBanglaComparisonKey(input.parts.b.q),
    toBanglaComparisonKey(input.parts.c.q),
    toBanglaComparisonKey(input.parts.d?.q ?? ''),
  ].join('|');

  return sha256Hex(canonical);
}

/**
 * Stage 3 — Character 3-Gram Sørensen–Dice Similarity (0.0 to 1.0).
 * Catches near-duplicate questions with minor phrasing edits (e.g., মূল লক্ষ্য vs প্রধান লক্ষ্য).
 */
export function buildChar3Grams(text: string): Map<string, number> {
  const key = toBanglaComparisonKey(text).replace(/\s+/g, ' ');
  const grams = new Map<string, number>();

  if (key.length < 3) {
    if (key.length > 0) grams.set(key, 1);
    return grams;
  }

  for (let i = 0; i <= key.length - 3; i += 1) {
    const gram = key.slice(i, i + 3);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }

  return grams;
}

export function diceCoefficient3Gram(a: string, b: string): number {
  const gramsA = buildChar3Grams(a);
  const gramsB = buildChar3Grams(b);

  if (gramsA.size === 0 && gramsB.size === 0) return 1;
  if (gramsA.size === 0 || gramsB.size === 0) return 0;

  let totalA = 0;
  for (const count of gramsA.values()) totalA += count;

  let totalB = 0;
  for (const count of gramsB.values()) totalB += count;

  let intersection = 0;
  for (const [gram, countA] of gramsA.entries()) {
    const countB = gramsB.get(gram);
    if (countB !== undefined) {
      intersection += Math.min(countA, countB);
    }
  }

  return (2 * intersection) / (totalA + totalB);
}

export const FUZZY_DUPLICATE_THRESHOLD = 0.85;

// ============================================================================
// Stage 4 — Bijoy ANSI, OCR Junk & Schema Quality Linter
// ============================================================================

export type LintSeverity = 'error' | 'warning';

export interface DataLintIssue {
  code:
    | 'BIJOY_AMPERSAND_ARTIFACT'
    | 'BIJOY_ANSI_GIBBERISH'
    | 'GUIDEBOOK_JUNK'
    | 'UNRESOLVED_UNCLEAR_TAG'
    | 'DUPLICATE_OPTIONS'
    | 'CQ3_HAS_PART_D'
    | 'EMPTY_EXPLANATION';
  severity: LintSeverity;
  field: string;
  message: string;
}

// Patterns learned directly from audited HSC Finance / Bangla / Math datasets
const BIJOY_AMPERSAND_IN_BANGLA_RE = /[\u0980-\u09FF]\s*&\s*[\u0980-\u09FF]|[\u0980-\u09FF]&|&[\u0980-\u09FF]/;
const BIJOY_ANSI_SYMBOLS_RE = /[†‡‰ˆ˜¨©ª«¬®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞß]{2,}/;
const GUIDEBOOK_JUNK_RE =
  /(?:বহুনির্বাচনি\s*উত্তরপত্রে|সঠিক\s*উত্তরটি\s*বৃত্ত\s*ভরাট|পৃষ্ঠা\s*নং\s*[:ঃ-]?\s*[০-৯0-9]+|উত্তরপত্রের\s*সঠিক\s*বৃত্ত|পাঞ্জেরী|লেকচার\s*পাবলিকেশন্স|অনুপম\s*গাইড)/i;
const UNCLEAR_MARKER_RE = /\[UNCLEAR\]/i;

function lintTextField(
  field: string,
  text: string | undefined,
  issues: DataLintIssue[],
): void {
  if (!text) return;

  if (BIJOY_AMPERSAND_IN_BANGLA_RE.test(text)) {
    issues.push({
      code: 'BIJOY_AMPERSAND_ARTIFACT',
      severity: 'error',
      field,
      message: `Bangla text contains stray Bijoy '&' artifact in "${field}"`,
    });
  }

  if (BIJOY_ANSI_SYMBOLS_RE.test(text)) {
    issues.push({
      code: 'BIJOY_ANSI_GIBBERISH',
      severity: 'error',
      field,
      message: `Suspected un-converted Bijoy ANSI characters in "${field}"`,
    });
  }

  if (GUIDEBOOK_JUNK_RE.test(text)) {
    issues.push({
      code: 'GUIDEBOOK_JUNK',
      severity: 'error',
      field,
      message: `Guidebook header/footer or OMR instruction junk found in "${field}"`,
    });
  }

  if (UNCLEAR_MARKER_RE.test(text)) {
    issues.push({
      code: 'UNRESOLVED_UNCLEAR_TAG',
      severity: 'error',
      field,
      message: `Unresolved [UNCLEAR] OCR flag remains in "${field}"`,
    });
  }
}

export function lintMcqRecord(mcq: {
  stem?: string;
  question: string;
  options: readonly [string, string, string, string];
  explanation?: string;
}): DataLintIssue[] {
  const issues: DataLintIssue[] = [];

  lintTextField('stem', mcq.stem, issues);
  lintTextField('question', mcq.question, issues);
  mcq.options.forEach((opt, idx) => {
    lintTextField(`options[${idx}]`, opt, issues);
  });
  lintTextField('explanation', mcq.explanation, issues);

  // Detect duplicate options within the same MCQ
  const seenOpts = new Set<string>();
  for (const opt of mcq.options) {
    const key = toBanglaComparisonKey(opt);
    if (seenOpts.has(key)) {
      issues.push({
        code: 'DUPLICATE_OPTIONS',
        severity: 'error',
        field: 'options',
        message: 'Two or more answer options are identical after normalization',
      });
      break;
    }
    seenOpts.add(key);
  }

  if (!mcq.explanation || mcq.explanation.trim().length < 3) {
    issues.push({
      code: 'EMPTY_EXPLANATION',
      severity: 'warning',
      field: 'explanation',
      message: 'Missing Bangla explanation (recommended for SEO & learning quality)',
    });
  }

  return issues;
}

export function lintCqRecord(cq: {
  cqFormat: 'cq4' | 'cq3' | 'english' | 'written';
  stem: string;
  parts: {
    a: { q: string; ans: string };
    b: { q: string; ans: string };
    c: { q: string; ans: string };
    d?: { q: string; ans: string };
  };
}): DataLintIssue[] {
  const issues: DataLintIssue[] = [];

  lintTextField('stem', cq.stem, issues);
  lintTextField('parts.a.q', cq.parts.a.q, issues);
  lintTextField('parts.a.ans', cq.parts.a.ans, issues);
  lintTextField('parts.b.q', cq.parts.b.q, issues);
  lintTextField('parts.b.ans', cq.parts.b.ans, issues);
  lintTextField('parts.c.q', cq.parts.c.q, issues);
  lintTextField('parts.c.ans', cq.parts.c.ans, issues);

  if (cq.cqFormat === 'cq3' && cq.parts.d !== undefined) {
    issues.push({
      code: 'CQ3_HAS_PART_D',
      severity: 'error',
      field: 'parts.d',
      message: '3-part CQ (cq3) must not include part d (ঘ)',
    });
  } else if (cq.parts.d) {
    lintTextField('parts.d.q', cq.parts.d.q, issues);
    lintTextField('parts.d.ans', cq.parts.d.ans, issues);
  }

  return issues;
}
