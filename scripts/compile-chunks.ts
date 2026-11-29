import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  cleanBanglaDisplayText,
  computeCqContentHash,
  computeMcqContentHash,
  diceCoefficient3Gram,
  FUZZY_DUPLICATE_THRESHOLD,
  lintCqRecord,
  lintMcqRecord,
  sha256Hex,
  type DataLintIssue,
} from '../src/lib/banglaNormalizer';
import {
  CatalogManifestSchema,
  ChapterChunkSchema,
  CqFormatSchema,
  CqPartSchema,
  ExamLevelSchema,
  FormulaItemSchema,
  HscGroupSchema,
  SubjectModeSchema,
  type CatalogManifest,
  type ChapterChunk,
  type ChapterManifestEntry,
  type CqItem,
  type McqItem,
  type SubjectManifestEntry,
} from '../src/types/content';

const CONTENT_DIR = path.resolve(process.cwd(), 'content/subjects');
const PUBLIC_DATA_DIR = path.resolve(process.cwd(), 'public/data');
const REPORTS_DIR = path.resolve(process.cwd(), 'reports');
const STRICT_MODE = process.argv.includes('--strict');

const RawMcqSchema = z.object({
  id: z.string().min(1),
  stem: z.string().optional(),
  question: z.string().min(3),
  options: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().optional(),
  distractorNotes: z.record(z.string(), z.string()).optional(),
  boardTags: z.array(z.string()).default([]),
  diagramUrl: z.string().optional(),
});

const RawCqSchema = z.object({
  id: z.string().min(1),
  cqFormat: CqFormatSchema,
  boardTag: z.string().optional(),
  year: z.number().int().min(2000).max(2100).optional(),
  stem: z.string().min(3),
  parts: z.object({
    a: CqPartSchema,
    b: CqPartSchema,
    c: CqPartSchema,
    d: CqPartSchema.optional(),
  }),
  diagramUrl: z.string().optional(),
});

const RawChapterSchema = z.object({
  chapterNo: z.number().int().positive(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  titleBn: z.string().min(1),
  summaryBn: z.string().optional(),
  mcqs: z.array(RawMcqSchema).default([]),
  cqs: z.array(RawCqSchema).default([]),
  formulas: z.array(FormulaItemSchema).default([]),
});

const RawSubjectFileSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  level: ExamLevelSchema,
  group: HscGroupSchema.default('common'),
  titleBn: z.string().min(1),
  paperLabelBn: z.string().optional(),
  accentHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  mode: SubjectModeSchema,
  chapters: z.array(RawChapterSchema),
});

interface FuzzyDuplicateAlert {
  subjectSlug: string;
  chapterNo: number;
  similarity: number;
  idA: string;
  idB: string;
  questionA: string;
  questionB: string;
}

interface LintReportItem {
  subjectSlug: string;
  chapterNo: number;
  itemType: 'mcq' | 'cq';
  itemId: string;
  issues: DataLintIssue[];
}

async function listJsonFiles(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

async function compileAllChunks(): Promise<void> {
  const sourceFiles = await listJsonFiles(CONTENT_DIR);

  // Clean stale hashed JSON chunks before rebuilding
  await fs.rm(PUBLIC_DATA_DIR, { recursive: true, force: true });
  await fs.mkdir(PUBLIC_DATA_DIR, { recursive: true });
  await fs.mkdir(REPORTS_DIR, { recursive: true });

  const subjectManifestEntries: SubjectManifestEntry[] = [];
  const fuzzyAlerts: FuzzyDuplicateAlert[] = [];
  const lintItems: LintReportItem[] = [];

  let totalMcqs = 0;
  let totalCqs = 0;
  let mergedExactDuplicates = 0;
  let hardLintErrorCount = 0;

  for (const filePath of sourceFiles) {
    const rawContent = await fs.readFile(filePath, 'utf8');
    const subject = RawSubjectFileSchema.parse(JSON.parse(rawContent));

    // Subject-wide exact hash maps guarantee zero duplicates across chapters
    const subjectMcqByHash = new Map<string, McqItem>();
    const subjectCqHashes = new Set<string>();

    const chapterEntries: ChapterManifestEntry[] = [];
    let subjectMcqCount = 0;
    let subjectCqCount = 0;
    let subjectFormulaCount = 0;

    for (const rawCh of subject.chapters) {
      const cleanMcqs: McqItem[] = [];
      const cleanCqs: CqItem[] = [];

      // 1. Clean, lint & exact-dedup MCQs
      for (const rawMcq of rawCh.mcqs) {
        const cleanedStem = rawMcq.stem
          ? cleanBanglaDisplayText(rawMcq.stem)
          : undefined;
        const cleanedQuestion = cleanBanglaDisplayText(rawMcq.question);
        const cleanedOptions: [string, string, string, string] = [
          cleanBanglaDisplayText(rawMcq.options[0]),
          cleanBanglaDisplayText(rawMcq.options[1]),
          cleanBanglaDisplayText(rawMcq.options[2]),
          cleanBanglaDisplayText(rawMcq.options[3]),
        ];
        const cleanedExplanation = rawMcq.explanation
          ? cleanBanglaDisplayText(rawMcq.explanation)
          : undefined;

        const issues = lintMcqRecord({
          stem: cleanedStem,
          question: cleanedQuestion,
          options: cleanedOptions,
          explanation: cleanedExplanation,
        });

        const errors = issues.filter((i) => i.severity === 'error');
        if (issues.length > 0) {
          lintItems.push({
            subjectSlug: subject.slug,
            chapterNo: rawCh.chapterNo,
            itemType: 'mcq',
            itemId: rawMcq.id,
            issues,
          });
        }
        if (errors.length > 0) {
          hardLintErrorCount += errors.length;
        }

        const contentHash = await computeMcqContentHash({
          stem: cleanedStem,
          question: cleanedQuestion,
          options: cleanedOptions,
        });

        const cleanTags = Array.from(
          new Set(
            rawMcq.boardTags
              .map((t) => cleanBanglaDisplayText(t))
              .filter(Boolean),
          ),
        );

        const existing = subjectMcqByHash.get(contentHash);
        if (existing) {
          // Stage 2 Auto-Merge: merge boardTags & increment boardFreq instead of duplicating
          mergedExactDuplicates += 1;
          const mergedTags = Array.from(
            new Set([...existing.boardTags, ...cleanTags]),
          );
          existing.boardTags = mergedTags;
          existing.boardFreq = Math.max(
            existing.boardFreq + 1,
            mergedTags.length,
          );
          if (
            cleanedExplanation &&
            cleanedExplanation.length > (existing.explanation?.length ?? 0)
          ) {
            existing.explanation = cleanedExplanation;
          }
          continue;
        }

        const compiledMcq: McqItem = {
          id: rawMcq.id,
          stem: cleanedStem,
          question: cleanedQuestion,
          options: cleanedOptions,
          correctIndex: rawMcq.correctIndex,
          explanation: cleanedExplanation,
          distractorNotes: rawMcq.distractorNotes,
          boardTags: cleanTags,
          boardFreq: cleanTags.length,
          diagramUrl: rawMcq.diagramUrl,
          contentHash,
        };

        subjectMcqByHash.set(contentHash, compiledMcq);
        cleanMcqs.push(compiledMcq);
      }

      // 2. Stage 3 Fuzzy Near-Duplicate Scan within the chapter
      for (let i = 0; i < cleanMcqs.length; i += 1) {
        const a = cleanMcqs[i];
        if (!a) continue;
        const textA = `${a.stem ?? ''} ${a.question}`;
        for (let j = i + 1; j < cleanMcqs.length; j += 1) {
          const b = cleanMcqs[j];
          if (!b) continue;
          const textB = `${b.stem ?? ''} ${b.question}`;
          const sim = diceCoefficient3Gram(textA, textB);
          if (sim >= FUZZY_DUPLICATE_THRESHOLD) {
            fuzzyAlerts.push({
              subjectSlug: subject.slug,
              chapterNo: rawCh.chapterNo,
              similarity: Number(sim.toFixed(3)),
              idA: a.id,
              idB: b.id,
              questionA: a.question.slice(0, 120),
              questionB: b.question.slice(0, 120),
            });
          }
        }
      }

      // 3. Clean, lint & exact-dedup CQs
      for (const rawCq of rawCh.cqs) {
        const cleanParts: CqItem['parts'] = {
          a: {
            q: cleanBanglaDisplayText(rawCq.parts.a.q),
            ans: cleanBanglaDisplayText(rawCq.parts.a.ans),
            marks: rawCq.parts.a.marks,
          },
          b: {
            q: cleanBanglaDisplayText(rawCq.parts.b.q),
            ans: cleanBanglaDisplayText(rawCq.parts.b.ans),
            marks: rawCq.parts.b.marks,
          },
          c: {
            q: cleanBanglaDisplayText(rawCq.parts.c.q),
            ans: cleanBanglaDisplayText(rawCq.parts.c.ans),
            marks: rawCq.parts.c.marks,
          },
          ...(rawCq.cqFormat !== 'cq3' && rawCq.parts.d
            ? {
                d: {
                  q: cleanBanglaDisplayText(rawCq.parts.d.q),
                  ans: cleanBanglaDisplayText(rawCq.parts.d.ans),
                  marks: rawCq.parts.d.marks,
                },
              }
            : {}),
        };

        const cleanedStem = cleanBanglaDisplayText(rawCq.stem);
        const issues = lintCqRecord({
          cqFormat: rawCq.cqFormat,
          stem: cleanedStem,
          parts: cleanParts,
        });

        const errors = issues.filter((i) => i.severity === 'error');
        if (issues.length > 0) {
          lintItems.push({
            subjectSlug: subject.slug,
            chapterNo: rawCh.chapterNo,
            itemType: 'cq',
            itemId: rawCq.id,
            issues,
          });
        }
        if (errors.length > 0) {
          hardLintErrorCount += errors.length;
        }

        const contentHash = await computeCqContentHash({
          stem: cleanedStem,
          parts: cleanParts,
        });

        if (subjectCqHashes.has(contentHash)) {
          mergedExactDuplicates += 1;
          continue;
        }
        subjectCqHashes.add(contentHash);

        cleanCqs.push({
          id: rawCq.id,
          cqFormat: rawCq.cqFormat,
          boardTag: rawCq.boardTag
            ? cleanBanglaDisplayText(rawCq.boardTag)
            : undefined,
          year: rawCq.year,
          stem: cleanedStem,
          parts: cleanParts,
          diagramUrl: rawCq.diagramUrl,
          contentHash,
        });
      }

      const generatedAt = new Date().toISOString();
      const payloadBase = {
        schemaVersion: 1 as const,
        level: subject.level,
        subjectSlug: subject.slug,
        subjectTitleBn: cleanBanglaDisplayText(subject.titleBn),
        chapterNo: rawCh.chapterNo,
        chapterSlug: rawCh.slug,
        chapterTitleBn: cleanBanglaDisplayText(rawCh.titleBn),
        summaryBn: rawCh.summaryBn
          ? cleanBanglaDisplayText(rawCh.summaryBn)
          : undefined,
        mcqs: cleanMcqs,
        cqs: cleanCqs,
        formulas: rawCh.formulas,
      };

      const chunkHash = (await sha256Hex(JSON.stringify(payloadBase))).slice(
        0,
        10,
      );

      const chunk: ChapterChunk = ChapterChunkSchema.parse({
        ...payloadBase,
        chunkHash,
        generatedAt,
      });

      const outDir = path.join(PUBLIC_DATA_DIR, subject.level, subject.slug);
      await fs.mkdir(outDir, { recursive: true });

      const fileName = `ch-${rawCh.chapterNo}.${chunkHash}.json`;
      await fs.writeFile(
        path.join(outDir, fileName),
        JSON.stringify(chunk),
        'utf8',
      );

      chapterEntries.push({
        chapterNo: rawCh.chapterNo,
        slug: rawCh.slug,
        titleBn: chunk.chapterTitleBn,
        chunkPath: `/data/${subject.level}/${subject.slug}/${fileName}`,
        chunkHash,
        mcqCount: cleanMcqs.length,
        cqCount: cleanCqs.length,
        formulaCount: rawCh.formulas.length,
      });

      subjectMcqCount += cleanMcqs.length;
      subjectCqCount += cleanCqs.length;
      subjectFormulaCount += rawCh.formulas.length;
    }

    subjectManifestEntries.push({
      slug: subject.slug,
      level: subject.level,
      group: subject.group,
      titleBn: cleanBanglaDisplayText(subject.titleBn),
      paperLabelBn: subject.paperLabelBn,
      accentHex: subject.accentHex,
      mode: subject.mode,
      mcqCount: subjectMcqCount,
      cqCount: subjectCqCount,
      formulaCount: subjectFormulaCount,
      chapters: chapterEntries.sort((a, b) => a.chapterNo - b.chapterNo),
    });

    totalMcqs += subjectMcqCount;
    totalCqs += subjectCqCount;
  }

  const manifest: CatalogManifest = CatalogManifestSchema.parse({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    totalMcqs,
    totalCqs,
    subjects: subjectManifestEntries,
  });

  await fs.writeFile(
    path.join(PUBLIC_DATA_DIR, 'catalog-manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );

  await fs.writeFile(
    path.join(REPORTS_DIR, 'duplicate-review-queue.json'),
    JSON.stringify(
      {
        generatedAt: manifest.generatedAt,
        threshold: FUZZY_DUPLICATE_THRESHOLD,
        count: fuzzyAlerts.length,
        items: fuzzyAlerts,
      },
      null,
      2,
    ),
    'utf8',
  );

  await fs.writeFile(
    path.join(REPORTS_DIR, 'data-lint-report.json'),
    JSON.stringify(
      {
        generatedAt: manifest.generatedAt,
        hardErrors: hardLintErrorCount,
        flaggedRecords: lintItems.length,
        items: lintItems,
      },
      null,
      2,
    ),
    'utf8',
  );

  console.log(
    `[compile-chunks] Compiled ${subjectManifestEntries.length} subjects | ${totalMcqs} MCQs | ${totalCqs} CQs | ${mergedExactDuplicates} exact duplicates auto-merged | ${fuzzyAlerts.length} fuzzy alerts | ${hardLintErrorCount} lint errors.`,
  );

  if (STRICT_MODE && hardLintErrorCount > 0) {
    console.error(
      `[compile-chunks] STRICT mode failed: ${hardLintErrorCount} hard Bijoy/OCR/schema lint errors found. Inspect reports/data-lint-report.json.`,
    );
    process.exit(1);
  }
}

void compileAllChunks();
