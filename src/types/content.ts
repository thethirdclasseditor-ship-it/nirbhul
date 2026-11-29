import { z } from 'zod';

export const ExamLevelSchema = z.enum(['hsc', 'ssc', 'admission', 'bcs']);
export const HscGroupSchema = z.enum(['common', 'commerce', 'science', 'humanities']);
export const SubjectModeSchema = z.enum(['mcq_cq4', 'mcq_cq3', 'written', 'mcq_only']);
export const CqFormatSchema = z.enum(['cq4', 'cq3', 'english', 'written']);

export const McqItemSchema = z.object({
  id: z.string().min(1),
  stem: z.string().optional(),
  question: z.string().min(3),
  options: z.tuple([
    z.string().min(1),
    z.string().min(1),
    z.string().min(1),
    z.string().min(1),
  ]),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().optional(),
  distractorNotes: z.record(z.string(), z.string()).optional(),
  boardTags: z.array(z.string()).default([]),
  boardFreq: z.number().int().min(0).default(0),
  diagramUrl: z.string().optional(),
  contentHash: z.string().length(64),
});

export const CqPartSchema = z.object({
  q: z.string().min(1),
  ans: z.string().min(1),
  marks: z.number().int().min(1).max(10),
});

export const CqItemSchema = z
  .object({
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
    contentHash: z.string().length(64),
  })
  .refine(
    (item) => item.cqFormat !== 'cq3' || item.parts.d === undefined,
    { message: '3-part CQ (cq3) must never contain a part d (ঘ)' },
  );

export const FormulaItemSchema = z.object({
  id: z.string().min(1),
  titleBn: z.string().min(1),
  latex: z.string().min(1),
  explanationBn: z.string().optional(),
});

export const ChapterChunkSchema = z.object({
  schemaVersion: z.literal(1),
  level: ExamLevelSchema,
  subjectSlug: z.string().min(1),
  subjectTitleBn: z.string().min(1),
  chapterNo: z.number().int().positive(),
  chapterSlug: z.string().min(1),
  chapterTitleBn: z.string().min(1),
  summaryBn: z.string().optional(),
  chunkHash: z.string().min(8),
  generatedAt: z.string(),
  mcqs: z.array(McqItemSchema),
  cqs: z.array(CqItemSchema),
  formulas: z.array(FormulaItemSchema),
});

export const ChapterManifestEntrySchema = z.object({
  chapterNo: z.number().int().positive(),
  slug: z.string().min(1),
  titleBn: z.string().min(1),
  chunkPath: z.string().min(1),
  chunkHash: z.string().min(8),
  mcqCount: z.number().int().min(0),
  cqCount: z.number().int().min(0),
  formulaCount: z.number().int().min(0),
});

export const SubjectManifestEntrySchema = z.object({
  slug: z.string().min(1),
  level: ExamLevelSchema,
  group: HscGroupSchema.default('common'),
  titleBn: z.string().min(1),
  paperLabelBn: z.string().optional(),
  accentHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  mode: SubjectModeSchema,
  mcqCount: z.number().int().min(0),
  cqCount: z.number().int().min(0),
  formulaCount: z.number().int().min(0),
  chapters: z.array(ChapterManifestEntrySchema),
});

export const CatalogManifestSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  totalMcqs: z.number().int().min(0),
  totalCqs: z.number().int().min(0),
  subjects: z.array(SubjectManifestEntrySchema),
});

export type McqItem = z.infer<typeof McqItemSchema>;
export type CqItem = z.infer<typeof CqItemSchema>;
export type FormulaItem = z.infer<typeof FormulaItemSchema>;
export type ChapterChunk = z.infer<typeof ChapterChunkSchema>;
export type ChapterManifestEntry = z.infer<typeof ChapterManifestEntrySchema>;
export type SubjectManifestEntry = z.infer<typeof SubjectManifestEntrySchema>;
export type CatalogManifest = z.infer<typeof CatalogManifestSchema>;
