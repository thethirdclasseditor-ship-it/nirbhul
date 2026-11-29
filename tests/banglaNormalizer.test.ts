import { describe, expect, it } from 'vitest';
import {
  cleanBanglaDisplayText,
  computeCqContentHash,
  computeMcqContentHash,
  diceCoefficient3Gram,
  FUZZY_DUPLICATE_THRESHOLD,
  lintCqRecord,
  lintMcqRecord,
  toBanglaComparisonKey,
} from '@lib/banglaNormalizer';

describe('Stage 1 — Bengali Unicode NFC & Cleanup', () => {
  it('normalizes decomposed nukta characters (য + ়) to canonical NFC (য়)', () => {
    const decomposed = 'অর্থা\u09AF\u09BCন';
    const precomposed = 'অর্থা\u09DFন';
    expect(cleanBanglaDisplayText(decomposed)).toBe(precomposed);
    expect(toBanglaComparisonKey(decomposed)).toBe(
      toBanglaComparisonKey(precomposed),
    );
  });

  it('strips BOM/ZWSP while preserving valid র‍্য (ZWJ) in display text', () => {
    const raw = '\uFEFFর\u200D্যাব\u200B  সদস্য';
    expect(cleanBanglaDisplayText(raw)).toBe('র\u200D্যাব সদস্য');
  });

  it('folds Bangla digits and strips leading question numbering in comparison keys', () => {
    expect(toBanglaComparisonKey('১৫. মুদ্রাস্ফীতি কী?')).toBe(
      toBanglaComparisonKey('15) মুদ্রাস্ফীতি কী'),
    );
  });
});

describe('Stage 2 — Shuffled-Option-Proof SHA-256 Deduplication', () => {
  it('produces identical SHA-256 hash when A/B/C/D options are scrambled', async () => {
    const hash1 = await computeMcqContentHash({
      question: '১. অর্থায়নের মূল লক্ষ্য কোনটি?',
      options: ['মুনাফা সর্বাধিকরণ', 'সম্পদ সর্বাধিকরণ', 'বিক্রয় বৃদ্ধি', 'ব্যয় হ্রাস'],
    });

    const hash2 = await computeMcqContentHash({
      question: '14) অর্থা\u09AF\u09BCনের মূল লক্ষ্য কোনটি',
      options: ['ব্যয় হ্রাস', 'সম্পদ সর্বাধিকরণ', 'বিক্রয় বৃদ্ধি', 'মুনাফা সর্বাধিকরণ'],
    });

    expect(hash1).toHaveLength(64);
    expect(hash1).toBe(hash2);
  });

  it('produces identical CQ hash regardless of trailing punctuation/spaces', async () => {
    const h1 = await computeCqContentHash({
      stem: 'A = [[1, 2], [3, 4]]',
      parts: {
        a: { q: 'নির্ণায়ক কী?' },
        b: { q: 'A এর বিপরীত ম্যাট্রিক্স নির্ণয় কর।' },
        c: { q: 'A² - 5A - 2I = 0 প্রমাণ কর।' },
      },
    });
    const h2 = await computeCqContentHash({
      stem: 'A = [[1, 2], [3, 4]]   ',
      parts: {
        a: { q: 'নির্ণায়ক কী' },
        b: { q: 'A এর বিপরীত ম্যাট্রিক্স নির্ণয় কর' },
        c: { q: 'A² - 5A - 2I = 0 প্রমাণ কর' },
      },
    });
    expect(h1).toBe(h2);
  });
});

describe('Stage 3 — Character 3-Gram Sørensen–Dice Fuzzy Detection', () => {
  it('flags near-duplicate phrasing above threshold and keeps distinct questions below', () => {
    const nearSim = diceCoefficient3Gram(
      'কোম্পানির দীর্ঘমেয়াদি অর্থায়নের প্রধান উৎস কোনটি?',
      'কোম্পানির দীর্ঘমেয়াদি অর্থায়নের মূল উৎস কোনটি?',
    );
    const distinctSim = diceCoefficient3Gram(
      'বাংলাদেশ ব্যাংক কত সালে প্রতিষ্ঠিত হয়?',
      'সরলরেখার ঢাল নির্ণয়ের সূত্র কোনটি?',
    );

    expect(nearSim).toBeGreaterThanOrEqual(0.75);
    expect(distinctSim).toBeLessThan(0.25);

    const almostExact = diceCoefficient3Gram(
      'কারবারি অর্থায়নের সবচেয়ে গুরুত্বপূর্ণ নীতি কোনটি?',
      'কারবারি অর্থায়নের সবচেয়ে গুরুত্বপূর্ণ নীতি কোনটি',
    );
    expect(almostExact).toBeGreaterThanOrEqual(FUZZY_DUPLICATE_THRESHOLD);
  });
});

describe('Stage 4 — Bijoy ANSI, OCR Junk & CQ3 Linter', () => {
  it('catches Bijoy ampersand artifacts, guidebook junk, and duplicate options', () => {
    const issues = lintMcqRecord({
      question: 'মুদ্রাস্ফীতি & অর্থায়ন বহুনির্বাচনি উত্তরপত্রে বৃত্ত ভরাট',
      options: ['ক', 'ক', 'গ', 'ঘ'],
      explanation: '[UNCLEAR]',
    });

    const codes = issues.map((i) => i.code);
    expect(codes).toContain('BIJOY_AMPERSAND_ARTIFACT');
    expect(codes).toContain('GUIDEBOOK_JUNK');
    expect(codes).toContain('DUPLICATE_OPTIONS');
    expect(codes).toContain('UNRESOLVED_UNCLEAR_TAG');
  });

  it('rejects cq3 records containing a stray part d (ঘ)', () => {
    const issues = lintCqRecord({
      cqFormat: 'cq3',
      stem: 'দৃশ্যকল্প-১: সরলরেখা 3x + 4y = 12',
      parts: {
        a: { q: 'ঢাল নির্ণয় কর।', ans: '-3/4' },
        b: { q: 'লম্ব দূরত্ব নির্ণয় কর।', ans: '12/5' },
        c: { q: 'সমদ্বিখণ্ডক নির্ণয় কর।', ans: 'উত্তর' },
        d: { q: 'অতিরিক্ত অংশ', ans: 'ফাঁকা' },
      },
    });

    expect(issues.some((i) => i.code === 'CQ3_HAS_PART_D')).toBe(true);
  });
});
