/**
 * Single Source of Truth for Branding.
 * Replace ONLY this file (and wrangler.jsonc name) when finalizing your permanent domain & brand.
 */
export const BRAND = {
  // Temporary placeholder brand — easy 1-file rebrand later
  nameEn: 'Nirbhul',
  nameBn: 'নির্ভুল',
  shortMark: 'নি',
  taglineBn: 'HSC, SSC, Admission ও BCS প্রস্তুতির দ্রুত ও নির্ভুল প্ল্যাটফর্ম',
  taglineEn: 'Fast, Accurate HSC, SSC, Admission & BCS Exam Prep for Bangladesh',
  descriptionBn:
    'বাংলাদেশের HSC, SSC, বিশ্ববিদ্যালয় ভর্তি ও BCS পরীক্ষার্থীদের জন্য অধ্যায়ভিত্তিক MCQ, সৃজনশীল (CQ), সূত্রব্যাংক, FSRS রিভিশন এবং 1v1 কুইজ ব্যাটল।',
  siteUrl: import.meta.env.PUBLIC_SITE_URL || 'https://nirbhul-app.workers.dev',
  supportEmail: 'support@yourdomain.com',
  securityEmail: 'security@yourdomain.com',
  locale: 'bn_BD',
  lang: 'bn',
  timezone: 'Asia/Dhaka',
  utcOffsetHours: 6,

  // Local persistence keys (supports seamless migration from old ExamVerse storage)
  storagePrefix: 'nirbhul_v1',
  indexedDbName: 'nirbhul-offline-db',
  legacyExamVerseKey: 'examverse-v15-storage',

  // Theme colors for PWA manifest & iOS Safari address bar
  themeColorLight: '#f8fafc',
  themeColorDark: '#0b1120',
  accentPrimary: '#4f46e5',

  // Default target exam countdown (overridable via Admin Feature Flags in Sprint 6)
  featuredExamCountdown: {
    labelBn: 'HSC 2027 বোর্ড পরীক্ষা',
    isoDate: '2027-06-26',
  },
} as const;

export type BrandConfig = typeof BRAND;
