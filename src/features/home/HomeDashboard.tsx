import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useStore } from '@nanostores/react';
import { BRAND } from '@config/brand';
import { readLastStudyBookmark, type LastStudyBookmark } from '@lib/localProgress';
import {
  getDaysUntilExam,
  getLast7BdDays,
  toBanglaDigits,
} from '@lib/time';
import {
  $examLevel,
  $hscGroup,
  $userStats,
  getRankInfo,
  hydrateClientApp,
  setExamLevel,
  setHscGroup,
  type ExamLevel,
  type HscGroup,
} from '@stores/appStore';
import type { SubjectManifestEntry } from '@/types/content';

interface HomeDashboardProps {
  subjects: SubjectManifestEntry[];
}

const LEVEL_TABS: readonly { id: ExamLevel; labelBn: string }[] = [
  { id: 'hsc', labelBn: 'HSC' },
  { id: 'ssc', labelBn: 'SSC' },
  { id: 'admission', labelBn: 'ভর্তি পরীক্ষা' },
  { id: 'bcs', labelBn: 'BCS ও জব' },
];

const HSC_GROUPS: readonly { id: HscGroup; labelBn: string }[] = [
  { id: 'commerce', labelBn: 'ব্যবসায় শিক্ষা' },
  { id: 'science', labelBn: 'বিজ্ঞান' },
  { id: 'humanities', labelBn: 'মানবিক' },
];

const QUICK_TOOLS = [
  {
    href: '/mock-test',
    labelBn: 'মডেল টেস্ট',
    badge: 'OMR',
    bg: 'rgba(79, 70, 229, 0.14)',
    color: '#4f46e5',
  },
  {
    href: '/daily',
    labelBn: 'দৈনিক কুইজ',
    badge: '১০',
    bg: 'rgba(13, 148, 136, 0.14)',
    color: '#0d9488',
  },
  {
    href: '/battle',
    labelBn: '1v1 ব্যাটল',
    badge: 'VS',
    bg: 'rgba(217, 119, 6, 0.14)',
    color: '#d97706',
  },
  {
    href: '/review',
    labelBn: 'ভুল ব্যাংক',
    badge: '✓',
    bg: 'rgba(220, 38, 38, 0.12)',
    color: '#dc2626',
  },
] as const;

function getSubjectCountBadge(subject: SubjectManifestEntry): {
  text: string;
  isLive: boolean;
} {
  const { mcqCount, cqCount } = subject;
  if (mcqCount > 0 && cqCount > 0) {
    return {
      text: `${toBanglaDigits(mcqCount)} MCQ • ${toBanglaDigits(cqCount)} CQ`,
      isLive: true,
    };
  }
  if (mcqCount > 0) {
    return { text: `${toBanglaDigits(mcqCount)} MCQ`, isLive: true };
  }
  if (cqCount > 0) {
    return { text: `${toBanglaDigits(cqCount)} CQ`, isLive: true };
  }
  return { text: 'শীঘ্রই', isLive: false };
}

function getFormatLabel(mode: SubjectManifestEntry['mode']): string {
  switch (mode) {
    case 'mcq_cq3':
      return 'MCQ + CQ (৩ অংশ)';
    case 'mcq_cq4':
      return 'MCQ + CQ';
    case 'written':
      return 'প্যাসেজ ও রিটেন';
    case 'mcq_only':
      return 'শুধু MCQ';
  }
}

export function HomeDashboard({ subjects }: HomeDashboardProps) {
  const examLevel = useStore($examLevel);
  const hscGroup = useStore($hscGroup);
  const stats = useStore($userStats);
  const [query, setQuery] = useState('');
  const [lastStudy, setLastStudy] = useState<LastStudyBookmark | null>(null);

  useEffect(() => {
    void hydrateClientApp();
    setLastStudy(readLastStudyBookmark());
  }, []);

  const daysRemaining = useMemo(
    () => getDaysUntilExam(BRAND.featuredExamCountdown.isoDate),
    [],
  );

  const last7Days = useMemo(() => getLast7BdDays(), []);
  const activeDateSet = useMemo(
    () => new Set(stats.weeklyActivity),
    [stats.weeklyActivity],
  );

  const rank = useMemo(() => getRankInfo(stats.xp), [stats.xp]);

  const filteredSubjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return subjects.filter((subj) => {
      if (subj.level !== examLevel) return false;
      if (
        examLevel === 'hsc' &&
        subj.group !== 'common' &&
        subj.group !== hscGroup
      ) {
        return false;
      }
      if (!q) return true;
      return (
        subj.titleBn.toLowerCase().includes(q) ||
        subj.slug.toLowerCase().includes(q)
      );
    });
  }, [subjects, examLevel, hscGroup, query]);

  return (
    <div className="home-stack">
      {/* 1. Compact Bangladesh Exam Countdown Capsule */}
      <section className="countdown-strip" aria-label="পরীক্ষার কাউন্টডাউন">
        <span className="countdown-label">
          <span className="countdown-dot" aria-hidden="true" />
          {BRAND.featuredExamCountdown.labelBn}
        </span>
        <span className="countdown-pill">
          বাকি {toBanglaDigits(daysRemaining)} দিন
        </span>
      </section>

      {/* 1B. 1-Tap Quick-Resume Capsule (Shows automatically once a student starts studying) */}
      {lastStudy && (
        <a
          href={lastStudy.href}
          className="ev-card ev-card-interactive countdown-strip"
          aria-label="আগের অধ্যায় থেকে আবার শুরু করো"
        >
          <span style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <strong style={{ fontSize: '0.84rem' }}>{lastStudy.titleBn}</strong>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              {lastStudy.subtitleBn}
            </span>
          </span>
          <span className="countdown-pill">এগিয়ে যাও →</span>
        </a>
      )}

      {/* 2. Clean Rank Hero Card + Real UTC+6 7-Day Streak Bar */}
      <section className="rank-hero" aria-label="তোমার অগ্রগতি ও র‍্যাংক">
        <div className="rank-hero-top">
          <div>
            <span className="rank-tier-tag">
              র‍্যাংক #{toBanglaDigits(rank.tierIndex)}
            </span>
            <h1 className="rank-hero-title">{rank.titleBn}</h1>
          </div>
          <div className="rank-xp-box">
            <div className="rank-xp-num">{toBanglaDigits(rank.currentXp)} XP</div>
            <div className="rank-xp-sub">
              লক্ষ্য {toBanglaDigits(rank.nextThreshold)} XP
            </div>
          </div>
        </div>

        <div
          className="xp-progress-track"
          role="progressbar"
          aria-valuenow={rank.progressPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="পরবর্তী র‍্যাংকের অগ্রগতি"
        >
          <div
            className="xp-progress-fill"
            style={{ width: `${rank.progressPercent}%` }}
          />
        </div>

        <div className="streak-bar">
          <span className="streak-summary">
            স্ট্রিক: {toBanglaDigits(stats.streakDays)} দিন
          </span>
          <div className="streak-days" aria-label="গত ৭ দিনের অনুশীলন">
            {last7Days.map((day) => {
              const isActive = activeDateSet.has(day.iso);
              return (
                <span
                  key={day.iso}
                  className={`streak-day-chip${isActive ? ' is-active' : ''}${
                    day.isToday ? ' is-today' : ''
                  }`}
                  title={day.iso}
                >
                  {day.shortLabel}
                </span>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. Compact Quick Tools Row */}
      <section className="quick-actions-grid" aria-label="দ্রুত অনুশীলন টুলস">
        {QUICK_TOOLS.map((tool) => (
          <a
            key={tool.href}
            href={tool.href}
            className="ev-card ev-card-interactive quick-action-card"
          >
            <span
              className="quick-action-icon"
              style={{ backgroundColor: tool.bg, color: tool.color }}
              aria-hidden="true"
            >
              {tool.badge}
            </span>
            <span className="quick-action-label">{tool.labelBn}</span>
          </a>
        ))}
      </section>

      {/* 4. Stream / Group Selector & Search */}
      <section className="catalog-toolbar" aria-label="বিষয় নির্বাচন">
        <div className="segmented-scroll" role="tablist" aria-label="পরীক্ষার স্তর">
          {LEVEL_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={examLevel === tab.id}
              className={`chip-btn${examLevel === tab.id ? ' is-active' : ''}`}
              onClick={() => setExamLevel(tab.id)}
            >
              {tab.labelBn}
            </button>
          ))}
        </div>

        {examLevel === 'hsc' && (
          <div className="segmented-scroll" role="tablist" aria-label="HSC বিভাগ">
            {HSC_GROUPS.map((grp) => (
              <button
                key={grp.id}
                type="button"
                role="tab"
                aria-selected={hscGroup === grp.id}
                className={`sub-chip-btn${
                  hscGroup === grp.id ? ' is-active' : ''
                }`}
                onClick={() => setHscGroup(grp.id)}
              >
                {grp.labelBn}
              </button>
            ))}
          </div>
        )}

        <div className="search-input-wrap">
          <svg
            className="search-icon"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="বিষয়ের নাম দিয়ে খুঁজো..."
            aria-label="বিষয়ের নাম দিয়ে খুঁজো"
          />
        </div>
      </section>

      {/* 5. Compact 2-Column Mobile Subject Grid */}
      <section aria-label="বিষয়সমূহ">
        <div className="section-header-row" style={{ marginBottom: '10px' }}>
          <h2 className="section-title">বিষয়ভিত্তিক অনুশীলন</h2>
          <a href={`/${examLevel}`} className="section-meta" style={{ color: 'var(--accent-primary)' }}>
            সব ({toBanglaDigits(filteredSubjects.length)}) →
          </a>
        </div>

        {filteredSubjects.length === 0 ? (
          <div className="ev-card empty-state-card">
            কোনো বিষয় পাওয়া যায়নি। অন্য শব্দ দিয়ে খুঁজে দেখো।
          </div>
        ) : (
          <div className="subject-grid">
            {filteredSubjects.map((subject) => {
              const badge = getSubjectCountBadge(subject);
              const cardStyle = {
                '--subject-accent': subject.accentHex,
              } as CSSProperties;

              return (
                <a
                  key={subject.slug}
                  href={`/${subject.level}/${subject.slug}`}
                  className="ev-card ev-card-interactive subject-card"
                  style={cardStyle}
                >
                  <div className="subject-card-top">
                    {subject.paperLabelBn && (
                      <span className="subject-paper-tag">
                        {subject.paperLabelBn}
                      </span>
                    )}
                    <h3 className="subject-title">{subject.titleBn}</h3>
                  </div>

                  <div className="subject-footer">
                    <span
                      className={`subject-pill${badge.isLive ? ' is-live' : ''}`}
                    >
                      {badge.text}
                    </span>
                    <span className="subject-format-hint">
                      {getFormatLabel(subject.mode)}
                    </span>
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
