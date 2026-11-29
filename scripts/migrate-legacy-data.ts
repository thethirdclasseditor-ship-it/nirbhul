import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  cleanBanglaDisplayText,
  computeMcqContentHash,
} from '../src/lib/banglaNormalizer';

/**
 * Legacy Data Migration Bridge
 *
 * Usage:
 * 1. Unzip your old examverse-main/src/data/ files into:  tmp/legacy-data/
 * 2. Run:  pnpm migrate:legacy
 *
 * It automatically reconciles overlapping files (like accounting1Data.ts + acc1Part1–3Data.ts),
 * strips duplicates via shuffled-option-proof SHA-256, and writes clean canonical JSON
 * into content/subjects/ ready for `pnpm compile:data`.
 */

const LEGACY_DIR = path.resolve(process.cwd(), 'tmp/legacy-data');
const OUT_DIR = path.resolve(process.cwd(), 'content/subjects');

interface SubjectMigrationGroup {
  slug: string;
  level: 'hsc';
  group: 'common' | 'commerce' | 'science';
  titleBn: string;
  paperLabelBn: string;
  accentHex: string;
  mode: 'mcq_cq4' | 'mcq_cq3';
  filePrefixes: readonly string[];
}

const LEGACY_GROUPS: readonly SubjectMigrationGroup[] = [
  {
    slug: 'accounting-1st-paper',
    level: 'hsc',
    group: 'commerce',
    titleBn: 'হিসাববিজ্ঞান ১ম পত্র',
    paperLabelBn: 'ব্যবসায় শিক্ষা',
    accentHex: '#4f46e5',
    mode: 'mcq_cq3',
    // Reconciles suspected overlap between accounting1Data.ts and acc1Part1–3Data.ts automatically
    filePrefixes: ['accounting1', 'acc1part'],
  },
  {
    slug: 'finance-1st-paper',
    level: 'hsc',
    group: 'commerce',
    titleBn: 'ফিন্যান্স, ব্যাংকিং ও বিমা ১ম পত্র',
    paperLabelBn: 'ব্যবসায় শিক্ষা',
    accentHex: '#7c3aed',
    mode: 'mcq_cq4',
    filePrefixes: ['finance1'],
  },
  {
    slug: 'finance-2nd-paper',
    level: 'hsc',
    group: 'commerce',
    titleBn: 'ফিন্যান্স, ব্যাংকিং ও বিমা ২য় পত্র',
    paperLabelBn: 'ব্যবসায় শিক্ষা',
    accentHex: '#9333ea',
    mode: 'mcq_cq4',
    filePrefixes: ['finance2'],
  },
  {
    slug: 'business-org-1st-paper',
    level: 'hsc',
    group: 'commerce',
    titleBn: 'ব্যবসায় সংগঠন ও ব্যবস্থাপনা ১ম পত্র',
    paperLabelBn: 'ব্যবসায় শিক্ষা',
    accentHex: '#0d9488',
    mode: 'mcq_cq4',
    filePrefixes: ['bom1'],
  },
  {
    slug: 'marketing-1st-paper',
    level: 'hsc',
    group: 'commerce',
    titleBn: 'উৎপাদন ব্যবস্থাপনা ও বিপণন ১ম পত্র',
    paperLabelBn: 'ব্যবসায় শিক্ষা',
    accentHex: '#ea580c',
    mode: 'mcq_cq4',
    filePrefixes: ['mkt1'],
  },
  {
    slug: 'bangla-1st-paper',
    level: 'hsc',
    group: 'common',
    titleBn: 'বাংলা ১ম পত্র',
    paperLabelBn: 'আবশ্যিক',
    accentHex: '#dc2626',
    mode: 'mcq_cq4',
    filePrefixes: ['bangla1'],
  },
  {
    slug: 'ict',
    level: 'hsc',
    group: 'common',
    titleBn: 'তথ্য ও যোগাযোগ প্রযুক্তি',
    paperLabelBn: 'আবশ্যিক',
    accentHex: '#0891b2',
    mode: 'mcq_cq4',
    filePrefixes: ['hscict'],
  },
  {
    slug: 'higher-math-1st-paper',
    level: 'hsc',
    group: 'science',
    titleBn: 'উচ্চতর গণিত ১ম পত্র',
    paperLabelBn: 'বিজ্ঞান',
    accentHex: '#d97706',
    mode: 'mcq_cq3',
    filePrefixes: ['math1cq'],
  },
];

type UnknownRecord = Record<string, unknown>;

function isRecord(val: unknown): val is UnknownRecord {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown): string {
  return typeof val === 'string' ? cleanBanglaDisplayText(val) : '';
}

function resolveCorrectIndex(raw: UnknownRecord): number | null {
  const candidate =
    raw.correctIndex ?? raw.correct ?? raw.ans ?? raw.answer ?? raw.correct_ans;

  if (typeof candidate === 'number' && candidate >= 0 && candidate <= 3) {
    return Math.floor(candidate);
  }
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim().toUpperCase();
    if (trimmed === 'A' || trimmed === 'ক' || trimmed === '0') return 0;
    if (trimmed === 'B' || trimmed === 'খ' || trimmed === '1') return 1;
    if (trimmed === 'C' || trimmed === 'গ' || trimmed === '2') return 2;
    if (trimmed === 'D' || trimmed === 'ঘ' || trimmed === '3') return 3;
  }
  return null;
}

function extractOptions(
  raw: UnknownRecord,
): [string, string, string, string] | null {
  const arr = raw.options ?? raw.opts;
  if (Array.isArray(arr) && arr.length === 4) {
    const mapped = arr.map((x) => asString(x));
    if (mapped.every((s) => s.length > 0)) {
      return [mapped[0]!, mapped[1]!, mapped[2]!, mapped[3]!];
    }
  }
  const a = asString(raw.opt_a ?? raw.a);
  const b = asString(raw.opt_b ?? raw.b);
  const c = asString(raw.opt_c ?? raw.c);
  const d = asString(raw.opt_d ?? raw.d);
  if (a && b && c && d) return [a, b, c, d];
  return null;
}

interface ExtractedChapterBucket {
  chapterNo: number;
  titleBn: string;
  mcqs: Array<{
    id: string;
    stem?: string;
    question: string;
    options: [string, string, string, string];
    correctIndex: number;
    explanation?: string;
    boardTags: string[];
  }>;
  cqs: Array<{
    id: string;
    cqFormat: 'cq4' | 'cq3';
    boardTag?: string;
    stem: string;
    parts: {
      a: { q: string; ans: string; marks: number };
      b: { q: string; ans: string; marks: number };
      c: { q: string; ans: string; marks: number };
      d?: { q: string; ans: string; marks: number };
    };
  }>;
  formulas: Array<{
    id: string;
    titleBn: string;
    latex: string;
    explanationBn?: string;
  }>;
}

async function migrateLegacy(): Promise<void> {
  let files: string[];
  try {
    files = (await fs.readdir(LEGACY_DIR))
      .filter((f) => f.endsWith('.ts') || f.endsWith('.js'))
      .sort();
  } catch {
    console.log(
      `[migrate-legacy] Folder not found: ${LEGACY_DIR}\n` +
        `Copy your old examverse-main/src/data/*.ts files into tmp/legacy-data/ and re-run "pnpm migrate:legacy".`,
    );
    return;
  }

  await fs.mkdir(OUT_DIR, { recursive: true });

  for (const group of LEGACY_GROUPS) {
    const matchingFiles = files.filter((file) => {
      const lower = file.toLowerCase();
      return group.filePrefixes.some((p) => lower.startsWith(p));
    });

    if (matchingFiles.length === 0) continue;

    const chaptersMap = new Map<number, ExtractedChapterBucket>();
    const seenMcqHashes = new Set<string>();
    let skippedDuplicates = 0;

    const getBucket = (chapterNo: number, titleBn?: string) => {
      const existing = chaptersMap.get(chapterNo);
      if (existing) {
        if (titleBn && existing.titleBn.startsWith('অধ্যায় ')) {
          existing.titleBn = titleBn;
        }
        return existing;
      }
      const created: ExtractedChapterBucket = {
        chapterNo,
        titleBn: titleBn || `অধ্যায় ${chapterNo}`,
        mcqs: [],
        cqs: [],
        formulas: [],
      };
      chaptersMap.set(chapterNo, created);
      return created;
    };

    const ingestMcqList = async (
      list: unknown[],
      defaultChapterNo: number,
      defaultTitle: string,
    ) => {
      const bucket = getBucket(defaultChapterNo, defaultTitle);
      let idx = 0;
      for (const item of list) {
        idx += 1;
        if (!isRecord(item)) continue;
        const question = asString(item.question ?? item.q ?? item.text);
        const options = extractOptions(item);
        const correctIndex = resolveCorrectIndex(item);
        if (!question || !options || correctIndex === null) continue;

        const stem = asString(item.stem ?? item.uddipok) || undefined;
        const hash = await computeMcqContentHash({ stem, question, options });
        if (seenMcqHashes.has(hash)) {
          skippedDuplicates += 1;
          continue;
        }
        seenMcqHashes.add(hash);

        const rawBoard = item.boardTags ?? item.board ?? item.tag;
        const boardTags = Array.isArray(rawBoard)
          ? rawBoard.map((t) => asString(t)).filter(Boolean)
          : asString(rawBoard)
            ? [asString(rawBoard)]
            : [];

        bucket.mcqs.push({
          id: asString(item.id) || `${group.slug}-ch${defaultChapterNo}-m${idx}`,
          stem,
          question,
          options,
          correctIndex,
          explanation: asString(item.explanation ?? item.exp) || undefined,
          boardTags,
        });
      }
    };

    const ingestCqList = (
      list: unknown[],
      defaultChapterNo: number,
      defaultTitle: string,
    ) => {
      const bucket = getBucket(defaultChapterNo, defaultTitle);
      let idx = 0;
      for (const item of list) {
        idx += 1;
        if (!isRecord(item)) continue;
        const stem = asString(item.stem ?? item.uddipok ?? item.stimulus);
        const qa = asString(item.qA ?? item.q_a ?? item.ka);
        const aa = asString(item.ansA ?? item.ans_a ?? item.kaAns);
        const qb = asString(item.qB ?? item.q_b ?? item.kha);
        const ab = asString(item.ansB ?? item.ans_b ?? item.khaAns);
        const qc = asString(item.qC ?? item.q_c ?? item.ga);
        const ac = asString(item.ansC ?? item.ans_c ?? item.gaAns);
        const qd = asString(item.qD ?? item.q_d ?? item.gha);
        const ad = asString(item.ansD ?? item.ans_d ?? item.ghaAns);

        if (!stem || !qa || !aa || !qb || !ab || !qc || !ac) continue;
        const isCq3 = group.mode === 'mcq_cq3' || !qd;

        bucket.cqs.push({
          id: asString(item.id) || `${group.slug}-ch${defaultChapterNo}-cq${idx}`,
          cqFormat: isCq3 ? 'cq3' : 'cq4',
          boardTag: asString(item.boardTag ?? item.board) || undefined,
          stem,
          parts: {
            a: { q: qa, ans: aa, marks: isCq3 ? 2 : 1 },
            b: { q: qb, ans: ab, marks: isCq3 ? 4 : 2 },
            c: { q: qc, ans: ac, marks: isCq3 ? 4 : 3 },
            ...(!isCq3 && qd && ad
              ? { d: { q: qd, ans: ad, marks: 4 } }
              : {}),
          },
        });
      }
    };

    for (const fileName of matchingFiles) {
      const modUrl = pathToFileURL(path.join(LEGACY_DIR, fileName)).href;
      try {
        const mod = (await import(modUrl)) as UnknownRecord;
        let fallbackChapterNo = 1;

        for (const exportedValue of Object.values(mod)) {
          if (!Array.isArray(exportedValue) || exportedValue.length === 0) {
            continue;
          }

          const first = exportedValue[0];
          if (
            isRecord(first) &&
            (Array.isArray(first.mcqs) ||
              Array.isArray(first.questions) ||
              Array.isArray(first.cqs))
          ) {
            for (const ch of exportedValue) {
              if (!isRecord(ch)) continue;
              const chNo =
                typeof ch.chapterNo === 'number'
                  ? ch.chapterNo
                  : typeof ch.number === 'number'
                    ? ch.number
                    : fallbackChapterNo;
              const chTitle =
                asString(ch.title ?? ch.name ?? ch.titleBn) ||
                `অধ্যায় ${chNo}`;

              if (Array.isArray(ch.mcqs)) {
                await ingestMcqList(ch.mcqs, chNo, chTitle);
              }
              if (Array.isArray(ch.questions)) {
                await ingestMcqList(ch.questions, chNo, chTitle);
              }
              if (Array.isArray(ch.cqs)) {
                ingestCqList(ch.cqs, chNo, chTitle);
              }
              if (Array.isArray(ch.formulas)) {
                const bucket = getBucket(chNo, chTitle);
                ch.formulas.forEach((f, i) => {
                  if (!isRecord(f)) return;
                  const titleBn = asString(f.title ?? f.name ?? f.titleBn);
                  const latex = asString(f.formula ?? f.latex ?? f.expr);
                  if (titleBn && latex) {
                    bucket.formulas.push({
                      id: asString(f.id) || `${group.slug}-ch${chNo}-f${i + 1}`,
                      titleBn,
                      latex,
                      explanationBn: asString(f.desc ?? f.explanation) || undefined,
                    });
                  }
                });
              }

              fallbackChapterNo = chNo + 1;
            }
          } else {
            await ingestMcqList(exportedValue, 1, 'অধ্যায় ১');
          }
        }
      } catch (err) {
        console.warn(`[migrate-legacy] Could not parse ${fileName}:`, err);
      }
    }

    const chapters = Array.from(chaptersMap.values())
      .sort((a, b) => a.chapterNo - b.chapterNo)
      .map((ch) => ({
        chapterNo: ch.chapterNo,
        slug: `chapter-${ch.chapterNo}`,
        titleBn: ch.titleBn,
        mcqs: ch.mcqs,
        cqs: ch.cqs,
        formulas: ch.formulas,
      }));

    if (chapters.length === 0) continue;

    const outPayload = {
      slug: group.slug,
      level: group.level,
      group: group.group,
      titleBn: group.titleBn,
      paperLabelBn: group.paperLabelBn,
      accentHex: group.accentHex,
      mode: group.mode,
      chapters,
    };

    const outPath = path.join(OUT_DIR, `${group.level}-${group.slug}.json`);
    await fs.writeFile(outPath, JSON.stringify(outPayload, null, 2), 'utf8');

    const mcqSum = chapters.reduce((acc, c) => acc + c.mcqs.length, 0);
    const cqSum = chapters.reduce((acc, c) => acc + c.cqs.length, 0);
    console.log(
      `[migrate-legacy] ${group.slug}: ${chapters.length} chapters | ${mcqSum} MCQs | ${cqSum} CQs (${skippedDuplicates} exact duplicates removed)`,
    );
  }
}

void migrateLegacy();
