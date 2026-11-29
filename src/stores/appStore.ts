import { atom } from 'nanostores';
import { BRAND } from '@config/brand';
import {
  DEFAULT_USER_STATS,
  loadOrMigrateUserStats,
  type UserStatsRecord,
} from '@db/database';

export type ThemeMode = 'light' | 'dark';
export type ExamLevel = 'hsc' | 'ssc' | 'admission' | 'bcs';
export type HscGroup = 'commerce' | 'science' | 'humanities';

const THEME_STORAGE_KEY = `${BRAND.storagePrefix}_theme`;
const LEVEL_STORAGE_KEY = `${BRAND.storagePrefix}_level`;
const GROUP_STORAGE_KEY = `${BRAND.storagePrefix}_hsc_group`;

export const $theme = atom<ThemeMode>('light');
export const $examLevel = atom<ExamLevel>('hsc');
export const $hscGroup = atom<HscGroup>('commerce');
export const $userStats = atom<UserStatsRecord>(DEFAULT_USER_STATS);
export const $clientReady = atom<boolean>(false);

export function applyTheme(mode: ThemeMode): void {
  $theme.set(mode);
  if (typeof document === 'undefined') return;

  document.documentElement.setAttribute('data-theme', mode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute(
      'content',
      mode === 'dark' ? BRAND.themeColorDark : BRAND.themeColorLight,
    );
  }

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore private-mode storage quota errors
  }
}

export function toggleTheme(): void {
  applyTheme($theme.get() === 'dark' ? 'light' : 'dark');
}

export function setExamLevel(level: ExamLevel): void {
  $examLevel.set(level);
  try {
    window.localStorage.setItem(LEVEL_STORAGE_KEY, level);
  } catch {
    // Ignore storage restriction
  }
}

export function setHscGroup(group: HscGroup): void {
  $hscGroup.set(group);
  try {
    window.localStorage.setItem(GROUP_STORAGE_KEY, group);
  } catch {
    // Ignore storage restriction
  }
}

let bootPromise: Promise<void> | null = null;

export function hydrateClientApp(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    const domTheme = document.documentElement.getAttribute('data-theme');
    if (domTheme === 'dark' || domTheme === 'light') {
      $theme.set(domTheme);
    }

    try {
      const savedLevel = window.localStorage.getItem(LEVEL_STORAGE_KEY);
      if (
        savedLevel === 'hsc' ||
        savedLevel === 'ssc' ||
        savedLevel === 'admission' ||
        savedLevel === 'bcs'
      ) {
        $examLevel.set(savedLevel);
      }

      const savedGroup = window.localStorage.getItem(GROUP_STORAGE_KEY);
      if (
        savedGroup === 'commerce' ||
        savedGroup === 'science' ||
        savedGroup === 'humanities'
      ) {
        $hscGroup.set(savedGroup);
      }
    } catch {
      // Ignore storage access errors
    }

    const stats = await loadOrMigrateUserStats();
    $userStats.set(stats);
    $clientReady.set(true);
  })();

  return bootPromise;
}

export interface RankTierInfo {
  titleBn: string;
  tierIndex: number;
  currentXp: number;
  nextThreshold: number;
  progressPercent: number;
}

const RANK_TIERS = [
  { minXp: 0, titleBn: 'শিক্ষানবিশ' },
  { minXp: 300, titleBn: 'অধ্যাবসায়ী' },
  { minXp: 1000, titleBn: 'মেধাবী যোদ্ধা' },
  { minXp: 2500, titleBn: 'বোর্ড ক্যান্ডিডেট' },
  { minXp: 5000, titleBn: 'স্টার স্কলার' },
  { minXp: 10000, titleBn: 'কিংবদন্তি' },
] as const;

export function getRankInfo(xp: number): RankTierInfo {
  let idx = 0;
  for (let i = 0; i < RANK_TIERS.length; i += 1) {
    const tier = RANK_TIERS[i];
    if (tier && xp >= tier.minXp) {
      idx = i;
    }
  }

  const currentTier = RANK_TIERS[idx] ?? RANK_TIERS[0];
  const nextTier = RANK_TIERS[idx + 1];

  if (!nextTier) {
    return {
      titleBn: currentTier.titleBn,
      tierIndex: idx + 1,
      currentXp: xp,
      nextThreshold: currentTier.minXp,
      progressPercent: 100,
    };
  }

  const span = Math.max(1, nextTier.minXp - currentTier.minXp);
  const progressPercent = Math.min(
    100,
    Math.max(0, Math.round(((xp - currentTier.minXp) / span) * 100)),
  );

  return {
    titleBn: currentTier.titleBn,
    tierIndex: idx + 1,
    currentXp: xp,
    nextThreshold: nextTier.minXp,
    progressPercent,
  };
}
