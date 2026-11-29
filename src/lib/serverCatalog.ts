import fs from 'node:fs';
import path from 'node:path';
import { STARTER_SUBJECTS } from '@/data/catalogMeta';
import {
  CatalogManifestSchema,
  ChapterChunkSchema,
  type ChapterChunk,
  type ChapterManifestEntry,
  type SubjectManifestEntry,
} from '@/types/content';
import type { ExamLevel } from '@stores/appStore';

const PUBLIC_DATA_DIR = path.resolve(process.cwd(), 'public/data');

export interface LevelInfo {
  id: ExamLevel;
  titleBn: string;
  shortTitleBn: string;
  descriptionBn: string;
  accentHex: string;
}

export const EXAM_LEVELS: readonly LevelInfo[] = [
  {
    id: 'hsc',
    titleBn: 'এইচএসসি (HSC) প্রস্তুতি',
    shortTitleBn: 'HSC',
    descriptionBn:
      'বিজ্ঞান, ব্যবসায় শিক্ষা ও মানবিক বিভাগের সব বিষয়ের অধ্যায়ভিত্তিক বোর্ড MCQ, সৃজনশীল (CQ) ও সূত্রব্যাংক।',
    accentHex: '#4f46e5',
  },
  {
    id: 'ssc',
    titleBn: 'এসএসসি (SSC) প্রস্তুতি',
    shortTitleBn: 'SSC',
    descriptionBn:
      'নবম-দশম ও SSC পরীক্ষার্থীদের জন্য অধ্যায়ভিত্তিক নৈর্ব্যক্তিক, সৃজনশীল ও দ্রুত রিভিশন শিট।',
    accentHex: '#0284c7',
  },
  {
    id: 'admission',
    titleBn: 'বিশ্ববিদ্যালয় ভর্তি প্রস্তুতি',
    shortTitleBn: 'ভর্তি পরীক্ষা',
    descriptionBn:
      'ঢাকা বিশ্ববিদ্যালয়, মেডিকেল, বুয়েট ও গুচ্ছ (GST) ভর্তি পরীক্ষার -০.২৫ নেগেটিভ মার্কিংসহ প্র্যাকটিস ব্যাংক।',
    accentHex: '#7c3aed',
  },
  {
    id: 'bcs',
    titleBn: 'বিসিএস (BCS) ও চাকরি প্রস্তুতি',
    shortTitleBn: 'BCS ও জব',
    descriptionBn:
      'বিসিএস প্রিলিমিনারি ও সরকারি চাকরির পরীক্ষার বিষয়ভিত্তিক MCQ ব্যাংক ও টাইমড মডেল টেস্ট।',
    accentHex: '#059669',
  },
];

export function getLevelInfo(level: string): LevelInfo | undefined {
  return EXAM_LEVELS.find((l) => l.id === level);
}

/**
 * Merges compiled manifest subjects (with real MCQ/CQ counts & chapters) with STARTER_SUBJECTS
 * so every hub URL builds cleanly with zero fake data even before all subjects are migrated.
 */
export function getMergedSubjectsAtBuild(): SubjectManifestEntry[] {
  const byKey = new Map<string, SubjectManifestEntry>();

  for (const starter of STARTER_SUBJECTS) {
    byKey.set(`${starter.level}:${starter.slug}`, {
      slug: starter.slug,
      level: starter.level,
      group: starter.group ?? 'common',
      titleBn: starter.titleBn,
      paperLabelBn: starter.paperLabelBn,
      accentHex: starter.accentHex,
      mode: starter.mode,
      mcqCount: 0,
      cqCount: 0,
      formulaCount: 0,
      chapters: [],
    });
  }

  const manifestPath = path.join(PUBLIC_DATA_DIR, 'catalog-manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const manifest = CatalogManifestSchema.parse(raw);
      for (const compiled of manifest.subjects) {
        byKey.set(`${compiled.level}:${compiled.slug}`, compiled);
      }
    } catch {
      // Fall back safely to starter catalog if manifest is mid-build
    }
  }

  return Array.from(byKey.values());
}

export function getSubjectsByLevelAtBuild(
  level: ExamLevel,
): SubjectManifestEntry[] {
  return getMergedSubjectsAtBuild().filter((s) => s.level === level);
}

export function getSubjectAtBuild(
  level: string,
  slug: string,
): SubjectManifestEntry | undefined {
  return getMergedSubjectsAtBuild().find(
    (s) => s.level === level && s.slug === slug,
  );
}

/**
 * Reads a compiled chapter JSON chunk directly from disk at Astro build time
 * to pre-render SEO-crawlable HTML and pass initial data without a loading flash.
 */
export function readChapterChunkAtBuild(
  chapter: ChapterManifestEntry,
): ChapterChunk | null {
  const relativePath = chapter.chunkPath.replace(/^\/+/, '');
  const diskPath = path.resolve(process.cwd(), 'public', relativePath);
  if (!fs.existsSync(diskPath)) return null;

  try {
    const raw = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    return ChapterChunkSchema.parse(raw);
  } catch {
    return null;
  }
}
