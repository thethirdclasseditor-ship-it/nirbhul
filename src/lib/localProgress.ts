import { BRAND } from '@config/brand';
import { getOfflineDb, loadOrMigrateUserStats } from '@db/database';
import { getBdDateString } from '@lib/time';
import { $userStats } from '@stores/appStore';

const LAST_STUDY_KEY = `${BRAND.storagePrefix}_last_study`;
const SOUND_PREF_KEY = `${BRAND.storagePrefix}_sound_enabled`;

export interface LastStudyBookmark {
  href: string;
  titleBn: string;
  subtitleBn: string;
  updatedAt: number;
}

export function saveLastStudyBookmark(bookmark: Omit<LastStudyBookmark, 'updatedAt'>): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: LastStudyBookmark = {
      ...bookmark,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(LAST_STUDY_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function readLastStudyBookmark(): LastStudyBookmark | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_STUDY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastStudyBookmark>;
    if (
      typeof parsed.href === 'string' &&
      typeof parsed.titleBn === 'string' &&
      typeof parsed.subtitleBn === 'string'
    ) {
      return {
        href: parsed.href,
        titleBn: parsed.titleBn,
        subtitleBn: parsed.subtitleBn,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function getSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(SOUND_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage restriction
  }
}

let audioCtx: AudioContext | null = null;

/**
 * Lightweight zero-asset Web Audio cue for right/wrong/combo feedback.
 */
export function playFeedbackTone(kind: 'correct' | 'wrong' | 'combo'): void {
  if (typeof window === 'undefined' || !getSoundEnabled()) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  try {
    const Ctx = window.AudioContext;
    if (!Ctx) return;
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (kind === 'correct') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09); // A5
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (kind === 'combo') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(659.25, now); // E5
      osc.frequency.setValueAtTime(880, now + 0.06); // A5
      osc.frequency.setValueAtTime(1174.66, now + 0.12); // D6
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.23);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.linearRampToValueAtTime(175, now + 0.12);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    }
  } catch {
    // Audio playback is strictly optional
  }
}

function getPreviousBdDate(todayIso: string): string {
  const ms = Date.parse(`${todayIso}T12:00:00Z`) - 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Records a completed MCQ session offline-first in Dexie IndexedDB and updates the Nano Store.
 */
export async function recordLocalQuizSession(params: {
  subjectSlug: string;
  chapterNo: number;
  answeredCount: number;
  correctCount: number;
  xpEarned: number;
  coinsEarned: number;
  wrongQuestionIds: readonly string[];
}): Promise<void> {
  const db = getOfflineDb();
  if (!db) return;

  const current = await loadOrMigrateUserStats();
  const todayBd = getBdDateString();
  const yesterdayBd = getPreviousBdDate(todayBd);

  let nextStreak = current.streakDays;
  if (current.lastActiveBdDate === todayBd) {
    nextStreak = Math.max(1, current.streakDays);
  } else if (current.lastActiveBdDate === yesterdayBd) {
    nextStreak = current.streakDays + 1;
  } else {
    nextStreak = 1;
  }

  const nextWeekly = Array.from(
    new Set([todayBd, ...current.weeklyActivity]),
  )
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 14);

  const updated = {
    ...current,
    xp: current.xp + Math.max(0, Math.round(params.xpEarned)),
    coins: current.coins + Math.max(0, Math.round(params.coinsEarned)),
    streakDays: nextStreak,
    lastActiveBdDate: todayBd,
    weeklyActivity: nextWeekly,
    totalSolved: current.totalSolved + params.answeredCount,
    totalCorrect: current.totalCorrect + params.correctCount,
    updatedAt: Date.now(),
  };

  await db.userStats.put(updated);
  $userStats.set(updated);

  // Auto-capture every wrong question into the offline Mistake Bank
  const now = Date.now();
  for (const qId of params.wrongQuestionIds) {
    const existing = await db.mistakeBank.get(qId);
    await db.mistakeBank.put({
      questionId: qId,
      subjectSlug: params.subjectSlug,
      chapterNo: params.chapterNo,
      wrongCount: (existing?.wrongCount ?? 0) + 1,
      lastWrongAt: now,
    });
  }
}

/**
 * Queues a student question error report locally (works offline; synced in Sprint 6).
 */
export async function queueErrorReport(params: {
  questionType: 'mcq' | 'cq' | 'formula';
  questionId: string;
  subjectSlug: string;
  reason: 'wrong_answer' | 'typo_or_bijoy' | 'missing_diagram' | 'duplicate' | 'other';
  note: string;
}): Promise<void> {
  const db = getOfflineDb();
  if (!db) return;

  await db.syncQueue.add({
    action: 'error_report',
    payload: {
      questionType: params.questionType,
      questionId: params.questionId,
      subjectSlug: params.subjectSlug,
      reason: params.reason,
      note: params.note.trim().slice(0, 500),
    },
    createdAt: Date.now(),
  });
}
