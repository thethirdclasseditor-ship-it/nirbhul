import { getOfflineDb } from '@db/database';
import {
  CatalogManifestSchema,
  ChapterChunkSchema,
  type CatalogManifest,
  type ChapterChunk,
} from '@/types/content';

let manifestMemoryCache: CatalogManifest | null = null;

/**
 * Fetches the lightweight compiled catalog manifest (~12 KB Brotli).
 */
export async function loadCatalogManifest(): Promise<CatalogManifest | null> {
  if (manifestMemoryCache) return manifestMemoryCache;

  try {
    const res = await fetch('/data/catalog-manifest.json', {
      cache: 'no-cache',
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const parsed = CatalogManifestSchema.parse(raw);
    manifestMemoryCache = parsed;
    return parsed;
  } catch {
    return null;
  }
}

export interface LoadChapterOptions {
  level: string;
  subjectSlug: string;
  chapterNo: number;
  chunkPath: string;
  expectedHash: string;
}

/**
 * Offline-first chapter loader:
 * 1. Returns immediately from Dexie IndexedDB when chunkHash matches (0 network).
 * 2. Otherwise fetches immutable Brotli JSON from Cloudflare edge, validates via Zod, and caches locally.
 * 3. If offline during a hash upgrade, safely falls back to last cached chapter version.
 */
export async function loadChapterChunk(
  opts: LoadChapterOptions,
): Promise<ChapterChunk> {
  const chapterKey = `${opts.level}/${opts.subjectSlug}/ch-${opts.chapterNo}`;
  const db = getOfflineDb();

  const cached = db ? await db.chapterCache.get(chapterKey) : undefined;
  if (cached && cached.versionHash === opts.expectedHash) {
    return ChapterChunkSchema.parse(JSON.parse(cached.payloadJson));
  }

  try {
    const response = await fetch(opts.chunkPath, {
      cache: 'force-cache',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} loading ${opts.chunkPath}`);
    }

    const rawText = await response.text();
    const parsed = ChapterChunkSchema.parse(JSON.parse(rawText));

    if (db) {
      await db.chapterCache.put({
        chapterKey,
        versionHash: parsed.chunkHash,
        payloadJson: rawText,
        savedAt: Date.now(),
      });
    }

    return parsed;
  } catch (err) {
    if (cached) {
      return ChapterChunkSchema.parse(JSON.parse(cached.payloadJson));
    }
    throw err;
  }
}

/**
 * Pre-downloads and caches all chapters of a subject for 1-Tap Offline Study.
 */
export async function prefetchSubjectOffline(
  level: string,
  subjectSlug: string,
  chapters: readonly {
    chapterNo: number;
    chunkPath: string;
    chunkHash: string;
  }[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ cached: number; failed: number }> {
  let cached = 0;
  let failed = 0;

  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (!ch) continue;
    try {
      await loadChapterChunk({
        level,
        subjectSlug,
        chapterNo: ch.chapterNo,
        chunkPath: ch.chunkPath,
        expectedHash: ch.chunkHash,
      });
      cached += 1;
    } catch {
      failed += 1;
    }
    onProgress?.(i + 1, chapters.length);
  }

  return { cached, failed };
}
