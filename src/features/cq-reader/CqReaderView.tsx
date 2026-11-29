import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getOfflineDb } from '@db/database';
import { loadChapterChunk } from '@lib/contentLoader';
import { toBanglaDigits } from '@lib/time';
import { MathContent } from './MathContent';
import type { ChapterChunk, CqItem } from '@/types/content';

interface CqReaderViewProps {
  level: string;
  subjectSlug: string;
  subjectTitleBn: string;
  accentHex: string;
  chapterNo: number;
  chapterTitleBn: string;
  chunkPath: string;
  chunkHash: string;
  initialChunk?: ChapterChunk | null;
}

type FilterMode = 'all' | 'board' | 'college' | 'revision';
type ProgressStatus = 'mastered' | 'revision';

const PART_LABELS = {
  a: 'ক',
  b: 'খ',
  c: 'গ',
  d: 'ঘ',
} as const;

function isBoardSource(tag?: string): boolean {
  if (!tag) return false;
  return /বোর্ড|বো\.|board|ঢা\.|রা\.|কু\.|চ\.|সি\.|য\.|ব\.|দি\.|ম\./i.test(tag);
}

function isCollegeSource(tag?: string): boolean {
  if (!tag) return false;
  return /কলেজ|college|নটর ডেম|হলিক্রস|ভিকারুননিসা|রাজউক|ক্যাডেট/i.test(tag);
}

function padBanglaIndex(n: number): string {
  const padded = String(n).padStart(2, '0');
  return toBanglaDigits(padded);
}

export function CqReaderView({
  level,
  subjectSlug,
  subjectTitleBn,
  accentHex,
  chapterNo,
  chapterTitleBn,
  chunkPath,
  chunkHash,
  initialChunk = null,
}: CqReaderViewProps) {
  const [chunk, setChunk] = useState<ChapterChunk | null>(initialChunk);
  const [loading, setLoading] = useState<boolean>(!initialChunk);
  const [error, setError] = useState<string | null>(null);

  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [shortOnly, setShortOnly] = useState<boolean>(false);
  const [showFormulas, setShowFormulas] = useState<boolean>(false);
  const [openParts, setOpenParts] = useState<Record<string, boolean>>({});
  const [progressMap, setProgressMap] = useState<Record<string, ProgressStatus>>({});

  // Offline-first chunk load (if not pre-hydrated) + Dexie self-rating hydration
  useEffect(() => {
    let active = true;

    async function boot() {
      if (!initialChunk) {
        setLoading(true);
        try {
          const loaded = await loadChapterChunk({
            level,
            subjectSlug,
            chapterNo,
            chunkPath,
            expectedHash: chunkHash,
          });
          if (active) {
            setChunk(loaded);
            setError(null);
          }
        } catch {
          if (active) {
            setError('অধ্যায়ের ডেটা লোড করা যায়নি। ইন্টারনেট সংযোগ পরীক্ষা করো।');
          }
        } finally {
          if (active) setLoading(false);
        }
      }

      const db = getOfflineDb();
      if (db) {
        const rows = await db.cqProgress
          .where('subjectSlug')
          .equals(subjectSlug)
          .toArray();
        if (active) {
          const next: Record<string, ProgressStatus> = {};
          for (const row of rows) {
            next[row.cqId] = row.status;
          }
          setProgressMap(next);
        }
      }
    }

    void boot();
    return () => {
      active = false;
    };
  }, [level, subjectSlug, chapterNo, chunkPath, chunkHash, initialChunk]);

  const cqs = chunk?.cqs ?? [];
  const formulas = chunk?.formulas ?? [];

  const availableYears = useMemo(() => {
    const years = new Set<string>();
    for (const cq of cqs) {
      if (cq.year) {
        years.add(String(cq.year));
      } else if (cq.boardTag) {
        const match = cq.boardTag.match(/(20\d{2}|২[০-৯]{3})/);
        if (match?.[1]) years.add(match[1]);
      }
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [cqs]);

  const filteredCqs = useMemo(() => {
    return cqs.filter((cq) => {
      if (filterMode === 'board' && !isBoardSource(cq.boardTag)) return false;
      if (filterMode === 'college' && !isCollegeSource(cq.boardTag)) return false;
      if (filterMode === 'revision' && progressMap[cq.id] !== 'revision') {
        return false;
      }
      if (selectedYear !== 'all') {
        const matchYear =
          String(cq.year ?? '') === selectedYear ||
          (cq.boardTag?.includes(selectedYear) ?? false);
        if (!matchYear) return false;
      }
      return true;
    });
  }, [cqs, filterMode, selectedYear, progressMap]);

  const masteredCount = useMemo(
    () => cqs.filter((cq) => progressMap[cq.id] === 'mastered').length,
    [cqs, progressMap],
  );

  const revisionCount = useMemo(
    () => cqs.filter((cq) => progressMap[cq.id] === 'revision').length,
    [cqs, progressMap],
  );

  const masteryPct =
    cqs.length > 0 ? Math.round((masteredCount / cqs.length) * 100) : 0;

  const togglePart = (key: string) => {
    setOpenParts((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setCqStatus = async (cqId: string, status: ProgressStatus) => {
    const current = progressMap[cqId];
    const nextStatus = current === status ? undefined : status;

    setProgressMap((prev) => {
      const updated = { ...prev };
      if (nextStatus) {
        updated[cqId] = nextStatus;
      } else {
        delete updated[cqId];
      }
      return updated;
    });

    const db = getOfflineDb();
    if (!db) return;

    if (nextStatus) {
      await db.cqProgress.put({
        cqId,
        subjectSlug,
        status: nextStatus,
        updatedAt: Date.now(),
      });
    } else {
      await db.cqProgress.delete(cqId);
    }
  };

  const rootStyle = {
    '--subject-accent': accentHex,
  } as CSSProperties;

  if (loading) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        সৃজনশীল প্রশ্ন লোড হচ্ছে...
      </div>
    );
  }

  if (error) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        {error}
      </div>
    );
  }

  if (cqs.length === 0) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        এই অধ্যায়ের সৃজনশীল (CQ) প্রশ্ন শিগগিরই যুক্ত করা হবে।
      </div>
    );
  }

  return (
    <div className="cq-shell" style={rootStyle}>
      {/* Sticky Native Glass Header + Single-Row Filter Strip */}
      <section className="cq-sticky-bar glass-surface" aria-label="সৃজনশীল কন্ট্রোল">
        <div className="cq-bar-top">
          <div>
            <h1 className="cq-bar-title">
              অধ্যায় {toBanglaDigits(chapterNo)}: {chapterTitleBn}
            </h1>
            <div className="cq-bar-subtitle">
              {subjectTitleBn} • মোট {toBanglaDigits(cqs.length)}টি সৃজনশীল
            </div>
          </div>

          {formulas.length > 0 && (
            <button
              type="button"
              className={`cq-chip${showFormulas ? ' is-active' : ''}`}
              onClick={() => setShowFormulas((v) => !v)}
              aria-expanded={showFormulas}
            >
              📐 সূত্র ({toBanglaDigits(formulas.length)})
            </button>
          )}
        </div>

        {/* Live Chapter Mastery Progress */}
        <div className="cq-progress-row">
          <span>
            পেরেছি: {toBanglaDigits(masteredCount)}/{toBanglaDigits(cqs.length)}
          </span>
          <div
            className="cq-progress-track"
            role="progressbar"
            aria-valuenow={masteryPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="অধ্যায় সৃজনশীল প্রস্তুতি"
          >
            <div
              className="cq-progress-fill"
              style={{ width: `${masteryPct}%` }}
            />
          </div>
          <span>{toBanglaDigits(masteryPct)}%</span>
        </div>

        {/* Compact Single-Row Horizontal Filter Strip */}
        <div className="cq-filter-strip" role="toolbar" aria-label="সৃজনশীল ফিল্টার">
          <button
            type="button"
            className={`cq-chip${filterMode === 'all' ? ' is-active' : ''}`}
            onClick={() => setFilterMode('all')}
          >
            সকল ({toBanglaDigits(cqs.length)})
          </button>
          <button
            type="button"
            className={`cq-chip${filterMode === 'board' ? ' is-active' : ''}`}
            onClick={() => setFilterMode('board')}
          >
            বোর্ড
          </button>
          <button
            type="button"
            className={`cq-chip${filterMode === 'college' ? ' is-active' : ''}`}
            onClick={() => setFilterMode('college')}
          >
            কলেজ
          </button>
          <button
            type="button"
            className={`cq-chip${filterMode === 'revision' ? ' is-active' : ''}`}
            onClick={() => setFilterMode('revision')}
          >
            রিভিশন 📌 ({toBanglaDigits(revisionCount)})
          </button>
          <button
            type="button"
            className={`cq-chip${shortOnly ? ' is-active' : ''}`}
            onClick={() => setShortOnly((v) => !v)}
            aria-pressed={shortOnly}
          >
            ক ও খ
          </button>

          {availableYears.length > 0 && (
            <select
              className="cq-year-select"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              aria-label="সাল নির্বাচন করো"
            >
              <option value="all">সব সাল</option>
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {toBanglaDigits(yr)}
                </option>
              ))}
            </select>
          )}
        </div>
      </section>

      {/* Quick Formula Peek Drawer (Exclusive ExamVerse Feature) */}
      {showFormulas && formulas.length > 0 && (
        <section className="formula-peek-panel" aria-label="অধ্যায়ের গুরুত্বপূর্ণ সূত্র">
          <div className="section-header-row">
            <strong style={{ fontSize: '0.9rem' }}>অধ্যায়ের প্রয়োজনীয় সূত্র</strong>
            <button
              type="button"
              className="cq-rate-btn"
              onClick={() => setShowFormulas(false)}
            >
              বন্ধ করো
            </button>
          </div>
          {formulas.map((f) => (
            <div key={f.id} className="formula-peek-item">
              <strong style={{ fontSize: '0.84rem' }}>{f.titleBn}</strong>
              <MathContent text={f.latex.includes('$') ? f.latex : `$$${f.latex}$$`} />
              {f.explanationBn && (
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  {f.explanationBn}
                </span>
              )}
            </div>
          ))}
        </section>
      )}

      {/* CQ Cards List */}
      {filteredCqs.length === 0 ? (
        <div className="ev-card empty-state-card">
          এই ফিল্টারে কোনো সৃজনশীল প্রশ্ন পাওয়া যায়নি।
        </div>
      ) : (
        filteredCqs.map((cq: CqItem, index: number) => {
          const status = progressMap[cq.id];
          // Strictly hide part 'd' on cq3 or whenever absent (zero blank 'ঘ:')
          const partKeys: Array<'a' | 'b' | 'c' | 'd'> = shortOnly
            ? ['a', 'b']
            : cq.cqFormat !== 'cq3' && cq.parts.d
              ? ['a', 'b', 'c', 'd']
              : ['a', 'b', 'c'];

          return (
            <article key={cq.id} className="ev-card cq-card">
              <header className="cq-card-head">
                <div className="cq-card-id-group">
                  <span className="cq-num-pill">
                    প্রশ্ন {padBanglaIndex(index + 1)}
                  </span>
                  {cq.boardTag && (
                    <span className="cq-board-pill">{cq.boardTag}</span>
                  )}
                </div>

                <div className="cq-rating-actions">
                  <button
                    type="button"
                    className={`cq-rate-btn${
                      status === 'mastered' ? ' is-mastered' : ''
                    }`}
                    onClick={() => void setCqStatus(cq.id, 'mastered')}
                    aria-pressed={status === 'mastered'}
                  >
                    পেরেছি ✓
                  </button>
                  <button
                    type="button"
                    className={`cq-rate-btn${
                      status === 'revision' ? ' is-revision' : ''
                    }`}
                    onClick={() => void setCqStatus(cq.id, 'revision')}
                    aria-pressed={status === 'revision'}
                  >
                    রিভিশন 📌
                  </button>
                </div>
              </header>

              {/* Uddipok / Stem */}
              <div className="cq-stem-box">
                <MathContent text={cq.stem} />
              </div>

              {cq.diagramUrl && (
                <figure style={{ margin: 0, textAlign: 'center' }}>
                  <img
                    src={cq.diagramUrl}
                    alt={`সৃজনশীল প্রশ্ন ${index + 1} এর চিত্র`}
                    loading="lazy"
                    style={{
                      maxWidth: '100%',
                      borderRadius: '10px',
                      border: '1px solid var(--border-subtle)',
                    }}
                  />
                </figure>
              )}

              {/* Clickable Accordion Parts */}
              <div className="cq-parts-list">
                {partKeys.map((key) => {
                  const part = cq.parts[key];
                  if (!part) return null;
                  const stateKey = `${cq.id}:${key}`;
                  const isOpen = Boolean(openParts[stateKey]);

                  return (
                    <div key={key} className="cq-part-item">
                      <button
                        type="button"
                        className="cq-part-trigger"
                        onClick={() => togglePart(stateKey)}
                        aria-expanded={isOpen}
                      >
                        <span className="cq-part-q-wrap">
                          <span className="cq-part-letter">
                            {PART_LABELS[key]}.
                          </span>
                          <span>
                            <MathContent text={part.q} />
                          </span>
                        </span>

                        <span className="cq-part-meta">
                          <span className="cq-marks-pill">
                            {toBanglaDigits(part.marks)}
                          </span>
                          <span aria-hidden="true" style={{ fontSize: '0.8rem' }}>
                            {isOpen ? '▲' : '▼'}
                          </span>
                        </span>
                      </button>

                      {isOpen && (
                        <div className="cq-part-answer">
                          <MathContent text={part.ans} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })
      )}
    </div>
  );
}
