import Dexie, { type EntityTable } from 'dexie';
import { BRAND } from '@config/brand';

export interface UserStatsRecord {
  id: 'local_user';
  xp: number;
  coins: number;
  streakDays: number;
  lastActiveBdDate: string | null;
  weeklyActivity: string[]; // Array of YYYY-MM-DD (UTC+6) dates with study activity
  totalSolved: number;
  totalCorrect: number;
  migratedFromLegacy: boolean;
  updatedAt: number;
}

export interface ChapterCacheRecord {
  chapterKey: string; // e.g., "hsc/finance-1st-paper/ch-1"
  versionHash: string;
  payloadJson: string;
  savedAt: number;
}

export interface MistakeBankRecord {
  questionId: string;
  subjectSlug: string;
  chapterNo: number;
  wrongCount: number;
  lastWrongAt: number;
}

export interface FsrsCardRecord {
  cardId: string;
  subjectSlug: string;
  dueAt: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: 0 | 1 | 2 | 3; // New | Learning | Review | Relearning
}

export interface CqProgressRecord {
  cqId: string;
  subjectSlug: string;
  status: 'mastered' | 'revision';
  updatedAt: number;
}

export interface SyncQueueRecord {
  id?: number;
  action: 'quiz_attempt' | 'cq_progress' | 'error_report';
  payload: Record<string, unknown>;
  createdAt: number;
}

export const DEFAULT_USER_STATS: UserStatsRecord = {
  id: 'local_user',
  xp: 0,
  coins: 0,
  streakDays: 0,
  lastActiveBdDate: null,
  weeklyActivity: [],
  totalSolved: 0,
  totalCorrect: 0,
  migratedFromLegacy: false,
  updatedAt: 0,
};

class NirbhulOfflineDB extends Dexie {
  userStats!: EntityTable<UserStatsRecord, 'id'>;
  chapterCache!: EntityTable<ChapterCacheRecord, 'chapterKey'>;
  mistakeBank!: EntityTable<MistakeBankRecord, 'questionId'>;
  fsrsCards!: EntityTable<FsrsCardRecord, 'cardId'>;
  cqProgress!: EntityTable<CqProgressRecord, 'cqId'>;
  syncQueue!: EntityTable<SyncQueueRecord, 'id'>;

  constructor() {
    super(BRAND.indexedDbName);
    this.version(1).stores({
      userStats: 'id',
      chapterCache: 'chapterKey, savedAt',
      mistakeBank: 'questionId, subjectSlug, lastWrongAt',
      fsrsCards: 'cardId, subjectSlug, dueAt, state',
      cqProgress: 'cqId, subjectSlug, status',
      syncQueue: '++id, action, createdAt',
    });
  }
}

let dbInstance: NirbhulOfflineDB | null = null;

/**
 * SSR-safe lazy IndexedDB accessor. Returns null during Astro server build/SSR.
 */
export function getOfflineDb(): NirbhulOfflineDB | null {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return null;
  }
  if (!dbInstance) {
    dbInstance = new NirbhulOfflineDB();
  }
  return dbInstance;
}

interface LegacyExamVerseShape {
  state?: {
    xp?: unknown;
    streak?: unknown;
    streakDays?: unknown;
    weeklyActivity?: unknown;
    totalAnswered?: unknown;
    totalCorrect?: unknown;
    mistakes?: unknown;
  };
  xp?: unknown;
  streak?: unknown;
  weeklyActivity?: unknown;
}

function asSafeInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
    ? Math.floor(val)
    : 0;
}

/**
 * One-time idempotent migration from legacy localStorage (`examverse-v15-storage`)
 * into Dexie IndexedDB so returning students never lose their progress.
 */
export async function loadOrMigrateUserStats(): Promise<UserStatsRecord> {
  const db = getOfflineDb();
  if (!db) return DEFAULT_USER_STATS;

  const existing = await db.userStats.get('local_user');
  if (existing) {
    return existing;
  }

  let initial: UserStatsRecord = {
    ...DEFAULT_USER_STATS,
    updatedAt: Date.now(),
  };

  try {
    const rawLegacy = window.localStorage.getItem(BRAND.legacyExamVerseKey);
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy) as LegacyExamVerseShape;
      const src = parsed.state ?? parsed;
      const xp = asSafeInt(src.xp);
      const streakDays = asSafeInt(
        'streakDays' in src ? src.streakDays : src.streak,
      );
      const weeklyActivity = Array.isArray(src.weeklyActivity)
        ? src.weeklyActivity.filter(
            (item): item is string =>
              typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item),
          )
        : [];

      initial = {
        ...initial,
        xp,
        streakDays,
        weeklyActivity,
        totalSolved: asSafeInt(
          'totalAnswered' in src ? src.totalAnswered : 0,
        ),
        totalCorrect: asSafeInt(
          'totalCorrect' in src ? src.totalCorrect : 0,
        ),
        migratedFromLegacy: true,
      };
    }
  } catch {
    // Corrupted legacy JSON should never block app boot
  }

  await db.userStats.put(initial);
  return initial;
}
