import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getOfflineDb } from '@db/database';
import { MathContent } from '@features/cq-reader/MathContent';
import { toBanglaDigits } from '@lib/time';
import type { FormulaItem } from '@/types/content';

export interface ChapterFormulaGroup {
  chapterNo: number;
  chapterTitleBn: string;
  formulas: FormulaItem[];
}

interface FormulaSheetViewProps {
  subjectSlug: string;
  subjectTitleBn: string;
  accentHex: string;
  groups: ChapterFormulaGroup[];
}

export function FormulaSheetView({
  subjectSlug,
  subjectTitleBn,
  accentHex,
  groups,
}: FormulaSheetViewProps) {
  const [selectedChapter, setSelectedChapter] = useState<number | 'all'>('all');
  const [blurRecallMode, setBlurRecallMode] = useState<boolean>(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [savedFsrsIds, setSavedFsrsIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    async function loadSaved() {
      const db = getOfflineDb();
      if (!db) return;
      const cards = await db.fsrsCards
        .where('subjectSlug')
        .equals(subjectSlug)
        .toArray();
      if (!active) return;
      const map: Record<string, boolean> = {};
      for (const c of cards) map[c.cardId] = true;
      setSavedFsrsIds(map);
    }
    void loadSaved();
    return () => {
      active = false;
    };
  }, [subjectSlug]);

  const visibleGroups = useMemo(() => {
    if (selectedChapter === 'all') return groups;
    return groups.filter((g) => g.chapterNo === selectedChapter);
  }, [groups, selectedChapter]);

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const addToFsrs = async (formula: FormulaItem) => {
    const db = getOfflineDb();
    if (!db) return;
    const cardId = `formula:${subjectSlug}:${formula.id}`;
    await db.fsrsCards.put({
      cardId,
      subjectSlug,
      dueAt: Date.now(),
      stability: 0,
      difficulty: 0,
      reps: 0,
      lapses: 0,
      state: 0,
    });
    setSavedFsrsIds((prev) => ({ ...prev, [cardId]: true }));
  };

  const rootStyle = {
    '--subject-accent': accentHex,
  } as CSSProperties;

  if (groups.length === 0) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        {subjectTitleBn} এর সূত্রব্যাংক শিগগিরই যুক্ত করা হবে।
      </div>
    );
  }

  return (
    <div className="cq-shell" style={rootStyle}>
      <section className="cq-sticky-bar glass-surface" aria-label="সূত্র কন্ট্রোল">
        <div className="cq-bar-top">
          <div>
            <h1 className="cq-bar-title">{subjectTitleBn} — সূত্রব্যাংক</h1>
            <div className="cq-bar-subtitle">
              ট্যাপ করে মুখস্থ যাচাই করো অথবা প্রিন্ট করে নাও
            </div>
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              className={`cq-chip${blurRecallMode ? ' is-active' : ''}`}
              onClick={() => {
                setBlurRecallMode((v) => !v);
                setRevealedIds({});
              }}
              aria-pressed={blurRecallMode}
            >
              {blurRecallMode ? '✓ রিকল মোড চালু' : 'ব্লার রিকল মোড'}
            </button>
            <button
              type="button"
              className="cq-chip"
              onClick={() => window.print()}
            >
              প্রিন্ট
            </button>
          </div>
        </div>

        <div className="cq-filter-strip" role="toolbar" aria-label="অধ্যায় ফিল্টার">
          <button
            type="button"
            className={`cq-chip${selectedChapter === 'all' ? ' is-active' : ''}`}
            onClick={() => setSelectedChapter('all')}
          >
            সব অধ্যায়
          </button>
          {groups.map((grp) => (
            <button
              key={grp.chapterNo}
              type="button"
              className={`cq-chip${
                selectedChapter === grp.chapterNo ? ' is-active' : ''
              }`}
              onClick={() => setSelectedChapter(grp.chapterNo)}
            >
              অধ্যায় {toBanglaDigits(grp.chapterNo)}
            </button>
          ))}
        </div>
      </section>

      {visibleGroups.map((grp) => (
        <section key={grp.chapterNo} className="cq-shell">
          <h2 className="section-title">
            অধ্যায় {toBanglaDigits(grp.chapterNo)}: {grp.chapterTitleBn}
          </h2>
          <div className="chapter-list">
            {grp.formulas.map((f) => {
              const cardId = `formula:${subjectSlug}:${f.id}`;
              const isBlurred = blurRecallMode && !revealedIds[f.id];
              const isSaved = Boolean(savedFsrsIds[cardId]);

              return (
                <article key={f.id} className="ev-card chapter-card">
                  <div className="cq-card-head">
                    <strong style={{ fontSize: '0.94rem' }}>{f.titleBn}</strong>
                    <button
                      type="button"
                      className={`cq-rate-btn${isSaved ? ' is-mastered' : ''}`}
                      onClick={() => void addToFsrs(f)}
                    >
                      {isSaved ? '✓ রিভিশনে আছে' : '+ FSRS কার্ড'}
                    </button>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => blurRecallMode && toggleReveal(f.id)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && blurRecallMode) {
                        e.preventDefault();
                        toggleReveal(f.id);
                      }
                    }}
                    className={`cq-stem-box formula-blur-target${
                      isBlurred ? ' is-blurred' : ''
                    }`}
                    title={blurRecallMode ? 'দেখতে ট্যাপ করো' : undefined}
                  >
                    <MathContent
                      text={f.latex.includes('$') ? f.latex : `$$${f.latex}$$`}
                    />
                  </div>

                  {f.explanationBn && (
                    <p
                      style={{
                        margin: 0,
                        fontSize: '0.82rem',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {f.explanationBn}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
