import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { MathContent } from '@features/cq-reader/MathContent';
import { loadChapterChunk } from '@lib/contentLoader';
import {
  getSoundEnabled,
  playFeedbackTone,
  queueErrorReport,
  recordLocalQuizSession,
  saveLastStudyBookmark,
  setSoundEnabled,
} from '@lib/localProgress';
import { toBanglaDigits } from '@lib/time';
import type { ChapterChunk, McqItem } from '@/types/content';

export type ArenaMode = 'practice' | 'exam' | 'survival';

interface McqArenaProps {
  level: string;
  subjectSlug: string;
  subjectTitleBn: string;
  accentHex: string;
  chapterNo?: number;
  chapterTitleBn: string;
  chunkPath?: string;
  chunkHash?: string;
  initialChunk?: ChapterChunk | null;
  customQuestions?: McqItem[];
  initialMode?: ArenaMode;
  defaultNegativeMarking?: boolean;
  examDurationMinutes?: number;
  onExitCustom?: () => void;
}

interface QueueEntry {
  item: McqItem;
  isRedemption: boolean;
}

const OPTION_LETTERS = ['ক', 'খ', 'গ', 'ঘ'] as const;

const REPORT_REASONS = [
  { id: 'wrong_answer', labelBn: 'উত্তর ভুল' },
  { id: 'typo_or_bijoy', labelBn: 'বানান বা টাইপো' },
  { id: 'missing_diagram', labelBn: 'চিত্র নেই' },
  { id: 'duplicate', labelBn: 'ডুপ্লিকেট প্রশ্ন' },
] as const;

function getComboMultiplier(combo: number): number {
  if (combo >= 10) return 3;
  if (combo >= 5) return 2;
  if (combo >= 3) return 1.5;
  return 1;
}

function formatSecondsBn(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${toBanglaDigits(String(mins).padStart(2, '0'))}:${toBanglaDigits(
    String(secs).padStart(2, '0'),
  )}`;
}

export function McqArena({
  level,
  subjectSlug,
  subjectTitleBn,
  accentHex,
  chapterNo = 1,
  chapterTitleBn,
  chunkPath,
  chunkHash,
  initialChunk = null,
  customQuestions,
  initialMode = 'practice',
  defaultNegativeMarking,
  examDurationMinutes,
  onExitCustom,
}: McqArenaProps) {
  const [chunk, setChunk] = useState<ChapterChunk | null>(initialChunk);
  const [loading, setLoading] = useState<boolean>(
    !initialChunk && !customQuestions,
  );
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<ArenaMode>(initialMode);
  const [boardOnly, setBoardOnly] = useState<boolean>(false);
  const [negativeMarking, setNegativeMarking] = useState<boolean>(
    defaultNegativeMarking ?? (level === 'admission' || level === 'bcs'),
  );
  const [soundOn, setSoundOn] = useState<boolean>(true);

  // Active Session State
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [selectedMap, setSelectedMap] = useState<Record<number, number>>({});
  const [combo, setCombo] = useState<number>(0);
  const [maxCombo, setMaxCombo] = useState<number>(0);
  const [shields, setShields] = useState<number>(3);
  const [recoveryXp, setRecoveryXp] = useState<number>(0);
  const [finished, setFinished] = useState<boolean>(false);
  const [showOmrDrawer, setShowOmrDrawer] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  // Timing & Speed Diagnosis
  const sessionStartRef = useRef<number>(Date.now());
  const questionStartRef = useRef<number>(Date.now());
  const questionSecondsRef = useRef<Record<string, number>>({});
  const sessionSavedRef = useRef<boolean>(false);

  // Inline Error Report State
  const [reportOpen, setReportOpen] = useState<boolean>(false);
  const [reportReason, setReportReason] = useState<
    'wrong_answer' | 'typo_or_bijoy' | 'missing_diagram' | 'duplicate' | 'other'
  >('wrong_answer');
  const [reportNote, setReportNote] = useState<string>('');
  const [reportSavedId, setReportSavedId] = useState<string | null>(null);

  // Hydrate sound preference & save Quick-Resume bookmark
  useEffect(() => {
    setSoundOn(getSoundEnabled());
    if (!customQuestions && typeof window !== 'undefined') {
      saveLastStudyBookmark({
        href: window.location.pathname,
        titleBn: subjectTitleBn,
        subtitleBn: `অধ্যায় ${toBanglaDigits(chapterNo)}: ${chapterTitleBn}`,
      });
    }
  }, [customQuestions, subjectTitleBn, chapterNo, chapterTitleBn]);

  // Offline-first chapter chunk loader when not pre-hydrated
  useEffect(() => {
    if (initialChunk || customQuestions || !chunkPath || !chunkHash) return;
    let active = true;

    async function fetchChunk() {
      setLoading(true);
      try {
        const loaded = await loadChapterChunk({
          level,
          subjectSlug,
          chapterNo,
          chunkPath: chunkPath!,
          expectedHash: chunkHash!,
        });
        if (active) {
          setChunk(loaded);
          setError(null);
        }
      } catch {
        if (active) {
          setError('অধ্যায়ের MCQ লোড করা যায়নি। ইন্টারনেট সংযোগ পরীক্ষা করো।');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void fetchChunk();
    return () => {
      active = false;
    };
  }, [initialChunk, customQuestions, level, subjectSlug, chapterNo, chunkPath, chunkHash]);

  const baseQuestions = useMemo<McqItem[]>(() => {
    const raw = customQuestions ?? chunk?.mcqs ?? [];
    if (!boardOnly) return raw;
    return raw.filter((q) => q.boardTags.length > 0);
  }, [customQuestions, chunk, boardOnly]);

  const startFreshSession = useCallback(
    (targetMode: ArenaMode, items: readonly McqItem[]) => {
      setMode(targetMode);
      setQueue(items.map((item) => ({ item, isRedemption: false })));
      setCurrentIdx(0);
      setSelectedMap({});
      setCombo(0);
      setMaxCombo(0);
      setShields(3);
      setRecoveryXp(0);
      setFinished(false);
      setShowOmrDrawer(false);
      setReportOpen(false);
      setReportSavedId(null);
      sessionStartRef.current = Date.now();
      questionStartRef.current = Date.now();
      questionSecondsRef.current = {};
      sessionSavedRef.current = false;

      if (targetMode === 'exam') {
        const defaultSecs = examDurationMinutes
          ? examDurationMinutes * 60
          : Math.max(60, items.length * 60);
        setRemainingSeconds(defaultSecs);
      } else {
        setRemainingSeconds(0);
      }
    },
    [examDurationMinutes],
  );

  // Initialize queue whenever baseQuestions or filter updates
  useEffect(() => {
    if (baseQuestions.length > 0) {
      startFreshSession(initialMode, baseQuestions);
    } else {
      setQueue([]);
    }
  }, [baseQuestions, initialMode, startFreshSession]);

  const recordQuestionTime = useCallback((qId: string) => {
    const elapsed = (Date.now() - questionStartRef.current) / 1000;
    questionSecondsRef.current[qId] =
      (questionSecondsRef.current[qId] ?? 0) + Math.max(0.5, elapsed);
    questionStartRef.current = Date.now();
  }, []);

  const finalizeSession = useCallback(
    (finalSelected: Record<number, number>, finalQueue: QueueEntry[]) => {
      setFinished(true);
      if (sessionSavedRef.current) return;
      sessionSavedRef.current = true;

      let correct = 0;
      let answered = 0;
      const wrongIds = new Set<string>();

      finalQueue.forEach((entry, idx) => {
        if (entry.isRedemption) return;
        const picked = finalSelected[idx];
        if (picked === undefined) return;
        answered += 1;
        if (picked === entry.item.correctIndex) {
          correct += 1;
        } else {
          wrongIds.add(entry.item.id);
        }
      });

      const baseXp = correct * 10 + recoveryXp;
      const bonusXp =
        correct === finalQueue.filter((e) => !e.isRedemption).length &&
        answered >= 5
          ? 25
          : 0;

      void recordLocalQuizSession({
        subjectSlug,
        chapterNo,
        answeredCount: answered,
        correctCount: correct,
        xpEarned: baseXp + bonusXp,
        coinsEarned: correct * 2,
        wrongQuestionIds: Array.from(wrongIds),
      });
    },
    [chapterNo, recoveryXp, subjectSlug],
  );

  // Exam Mode countdown ticker
  useEffect(() => {
    if (mode !== 'exam' || finished || queue.length === 0) return;

    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          finalizeSession(selectedMap, queue);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [mode, finished, queue, selectedMap, finalizeSession]);

  const currentEntry = queue[currentIdx];
  const currentSelected = selectedMap[currentIdx];
  const isLockedImmediate =
    (mode === 'practice' || mode === 'survival') &&
    currentSelected !== undefined;

  const handleSelectOption = useCallback(
    (optionIdx: number) => {
      if (!currentEntry || finished) return;
      if (isLockedImmediate) return;

      recordQuestionTime(currentEntry.item.id);

      const nextSelected = { ...selectedMap, [currentIdx]: optionIdx };
      setSelectedMap(nextSelected);

      if (mode === 'exam') {
        return;
      }

      const isCorrect = optionIdx === currentEntry.item.correctIndex;

      if (isCorrect) {
        const nextCombo = combo + 1;
        setCombo(nextCombo);
        setMaxCombo((prev) => Math.max(prev, nextCombo));
        if (currentEntry.isRedemption) {
          setRecoveryXp((prev) => prev + 5);
        }
        playFeedbackTone(nextCombo >= 3 ? 'combo' : 'correct');
      } else {
        setCombo(0);
        playFeedbackTone('wrong');

        if (mode === 'practice' && !currentEntry.isRedemption) {
          // Redemption Re-Ask: schedule missed question 3 questions later for active repair
          setQueue((prev) => {
            const insertAt = Math.min(prev.length, currentIdx + 4);
            const copy = [...prev];
            copy.splice(insertAt, 0, {
              item: currentEntry.item,
              isRedemption: true,
            });
            return copy;
          });
        } else if (mode === 'survival') {
          const nextShields = shields - 1;
          setShields(nextShields);
          if (nextShields <= 0) {
            finalizeSession(nextSelected, queue);
          }
        }
      }
    },
    [
      currentEntry,
      finished,
      isLockedImmediate,
      recordQuestionTime,
      selectedMap,
      currentIdx,
      mode,
      combo,
      shields,
      finalizeSession,
      queue,
    ],
  );

  const handleNext = useCallback(() => {
    if (!currentEntry) return;
    recordQuestionTime(currentEntry.item.id);
    setReportOpen(false);
    setReportSavedId(null);

    if (currentIdx + 1 < queue.length) {
      setCurrentIdx((i) => i + 1);
    } else {
      finalizeSession(selectedMap, queue);
    }
  }, [
    currentEntry,
    recordQuestionTime,
    currentIdx,
    queue,
    finalizeSession,
    selectedMap,
  ]);

  const handlePrev = useCallback(() => {
    if (currentIdx > 0 && currentEntry) {
      recordQuestionTime(currentEntry.item.id);
      setCurrentIdx((i) => i - 1);
    }
  }, [currentIdx, currentEntry, recordQuestionTime]);

  // Desktop Keyboard Shortcuts: 1-4 to pick option, Enter/ArrowRight for next
  useEffect(() => {
    if (finished || !currentEntry) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if (e.key === '1') handleSelectOption(0);
      else if (e.key === '2') handleSelectOption(1);
      else if (e.key === '3') handleSelectOption(2);
      else if (e.key === '4') handleSelectOption(3);
      else if (
        (e.key === 'Enter' || e.key === 'ArrowRight') &&
        (mode === 'exam' || isLockedImmediate)
      ) {
        e.preventDefault();
        handleNext();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [finished, currentEntry, mode, isLockedImmediate, handleSelectOption, handleNext]);

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setSoundEnabled(next);
  };

  const handleSubmitReport = async () => {
    if (!currentEntry) return;
    await queueErrorReport({
      questionType: 'mcq',
      questionId: currentEntry.item.id,
      subjectSlug,
      reason: reportReason,
      note: reportNote,
    });
    setReportSavedId(currentEntry.item.id);
    setReportNote('');
    setReportOpen(false);
  };

  // Summary Computation (only counts original non-redemption questions for true accuracy)
  const summary = useMemo(() => {
    let total = 0;
    let correct = 0;
    let wrong = 0;
    let skipped = 0;
    const missedItems: McqItem[] = [];

    queue.forEach((entry, idx) => {
      if (entry.isRedemption) return;
      total += 1;
      const picked = selectedMap[idx];
      if (picked === undefined) {
        skipped += 1;
      } else if (picked === entry.item.correctIndex) {
        correct += 1;
      } else {
        wrong += 1;
        missedItems.push(entry.item);
      }
    });

    const penalty = mode === 'exam' && negativeMarking ? wrong * 0.25 : 0;
    const netScore = Math.max(0, Number((correct - penalty).toFixed(2)));
    const accuracy =
      correct + wrong > 0 ? Math.round((correct / (correct + wrong)) * 100) : 0;
    const elapsedSec = Math.max(
      1,
      Math.round((Date.now() - sessionStartRef.current) / 1000),
    );
    const avgSecPerQ =
      correct + wrong > 0 ? (elapsedSec / (correct + wrong)).toFixed(1) : '0';

    return {
      total,
      correct,
      wrong,
      skipped,
      penalty,
      netScore,
      accuracy,
      elapsedSec,
      avgSecPerQ,
      missedItems,
    };
  }, [queue, selectedMap, mode, negativeMarking]);

  const rootStyle = {
    '--subject-accent': accentHex,
  } as CSSProperties;

  if (loading) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        MCQ প্রশ্ন লোড হচ্ছে...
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

  if (baseQuestions.length === 0) {
    return (
      <div className="ev-card empty-state-card" style={rootStyle}>
        {boardOnly
          ? 'এই অধ্যায়ে বোর্ড ট্যাগযুক্ত প্রশ্ন পাওয়া যায়নি। সব প্রশ্ন দেখতে ফিল্টার বন্ধ করো।'
          : 'এই অধ্যায়ের MCQ প্রশ্ন শিগগিরই যুক্ত করা হবে।'}
        {boardOnly && (
          <div style={{ marginTop: '12px' }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setBoardOnly(false)}
            >
              সব প্রশ্ন দেখাও
            </button>
          </div>
        )}
      </div>
    );
  }

  // ========================================================================
  // Post-Session Summary & Review Screen
  // ========================================================================
  if (finished) {
    const memeQuery = new URLSearchParams({
      score: String(summary.correct),
      total: String(summary.total),
      subject: subjectTitleBn,
    }).toString();

    return (
      <div className="cq-shell" style={rootStyle}>
        <section className="ev-card" style={{ padding: '20px 16px' }}>
          <span className="hub-kicker">
            {mode === 'survival' && shields <= 0
              ? 'সার্ভাইভাল রান শেষ'
              : mode === 'exam'
                ? 'মডেল টেস্ট ফলাফল'
                : 'অনুশীলন সম্পন্ন'}
          </span>
          <h1 className="hub-title" style={{ marginBottom: '4px' }}>
            স্কোর: {toBanglaDigits(summary.netScore)} /{' '}
            {toBanglaDigits(summary.total)} ({toBanglaDigits(summary.accuracy)}%)
          </h1>
          <p className="hub-desc">
            {mode === 'survival' && shields <= 0
              ? '৩টি শিল্ড শেষ হয়ে গেছে! প্র্যাকটিস মোডে যত খুশি অনুশীলন করে আবার চ্যালেঞ্জ নাও।'
              : `${subjectTitleBn} • ${chapterTitleBn}`}
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: '8px',
              marginTop: '14px',
            }}
          >
            <div className="formula-peek-item">
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                সঠিক / ভুল / বাকি
              </span>
              <strong style={{ fontSize: '0.96rem' }}>
                ✓ {toBanglaDigits(summary.correct)} • ✕{' '}
                {toBanglaDigits(summary.wrong)} • —{' '}
                {toBanglaDigits(summary.skipped)}
              </strong>
            </div>
            <div className="formula-peek-item">
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                গড় সময় / সর্বোচ্চ কম্বো
              </span>
              <strong style={{ fontSize: '0.96rem' }}>
                {toBanglaDigits(summary.avgSecPerQ)} সে. • ×
                {toBanglaDigits(getComboMultiplier(maxCombo))}
              </strong>
            </div>
          </div>

          {summary.penalty > 0 && (
            <p
              style={{
                margin: '10px 0 0',
                fontSize: '0.84rem',
                color: 'var(--danger)',
                fontWeight: 600,
              }}
            >
              নেগেটিভ মার্কিং (-০.২৫) বাবদ কর্তন: -{toBanglaDigits(summary.penalty)}{' '}
              নম্বর
            </p>
          )}

          <div className="hub-actions-row">
            <button
              type="button"
              className="primary-btn"
              onClick={() => startFreshSession(mode, baseQuestions)}
            >
              আবার অনুশীলন করো
            </button>
            {summary.missedItems.length > 0 && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => startFreshSession('practice', summary.missedItems)}
              >
                ভুলগুলো ({toBanglaDigits(summary.missedItems.length)}) আবার করো
              </button>
            )}
            <a href={`/meme-studio?${memeQuery}`} className="secondary-btn">
              মিম কার্ড বানাও
            </a>
            {onExitCustom && (
              <button
                type="button"
                className="secondary-btn"
                onClick={onExitCustom}
              >
                নতুন মক টেস্ট বানাও
              </button>
            )}
          </div>
        </section>

        {/* Full Answer Key Review */}
        <section className="cq-shell" aria-label="উত্তরপত্র ও ব্যাখ্যা">
          <h2 className="section-title">বিস্তারিত উত্তরপত্র</h2>
          {queue
            .map((entry, idx) => ({ entry, idx }))
            .filter(({ entry }) => !entry.isRedemption)
            .map(({ entry, idx }, displayNo) => {
              const picked = selectedMap[idx];
              const isRight = picked === entry.item.correctIndex;
              return (
                <article key={`${entry.item.id}-${idx}`} className="ev-card cq-card">
                  <div className="cq-card-head">
                    <span className="cq-num-pill">
                      প্রশ্ন {toBanglaDigits(displayNo + 1)}
                    </span>
                    <span
                      className="cq-board-pill"
                      style={{
                        color:
                          picked === undefined
                            ? 'var(--text-muted)'
                            : isRight
                              ? 'var(--success)'
                              : 'var(--danger)',
                      }}
                    >
                      {picked === undefined
                        ? 'উত্তর দেওয়া হয়নি'
                        : isRight
                          ? '✓ সঠিক'
                          : '✕ ভুল'}
                    </span>
                  </div>
                  {entry.item.stem && (
                    <div className="cq-stem-box">
                      <MathContent text={entry.item.stem} />
                    </div>
                  )}
                  <div style={{ fontWeight: 700, fontSize: '0.95rem', whiteSpace: 'pre-line' }}>
                    <MathContent text={entry.item.question} />
                  </div>
                  <div style={{ fontSize: '0.88rem', color: 'var(--success)', fontWeight: 600 }}>
                    সঠিক উত্তর ({OPTION_LETTERS[entry.item.correctIndex]}):{' '}
                    <MathContent
                      text={entry.item.options[entry.item.correctIndex] ?? ''}
                    />
                  </div>
                  {picked !== undefined && !isRight && (
                    <div style={{ fontSize: '0.86rem', color: 'var(--danger)' }}>
                      তোমার উত্তর ({OPTION_LETTERS[picked]}):{' '}
                      <MathContent text={entry.item.options[picked] ?? ''} />
                    </div>
                  )}
                  {entry.item.explanation && (
                    <div className="cq-part-answer" style={{ borderRadius: '10px', borderTop: 'none' }}>
                      <strong>ব্যাখ্যা: </strong>
                      <MathContent text={entry.item.explanation} />
                    </div>
                  )}
                </article>
              );
            })}
        </section>
      </div>
    );
  }

  if (!currentEntry) return null;

  const { item, isRedemption } = currentEntry;
  const multiplier = getComboMultiplier(combo);
  const progressPct = Math.round(((currentIdx + 1) / queue.length) * 100);

  return (
    <div className="cq-shell" style={rootStyle}>
      {/* Mode Switcher & Utility Strip */}
      <section className="cq-sticky-bar glass-surface" aria-label="কুইজ মোড ও নিয়ন্ত্রণ">
        <div className="cq-bar-top">
          <div>
            <h1 className="cq-bar-title">{chapterTitleBn}</h1>
            <div className="cq-bar-subtitle">
              {subjectTitleBn} • প্রশ্ন {toBanglaDigits(currentIdx + 1)}/
              {toBanglaDigits(queue.length)}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              className="cq-rate-btn"
              onClick={handleToggleSound}
              aria-label={soundOn ? 'সাউন্ড বন্ধ করো' : 'সাউন্ড চালু করো'}
              title={soundOn ? 'সাউন্ড চালু' : 'সাউন্ড মিউট'}
            >
              {soundOn ? '🔊' : '🔇'}
            </button>
            {mode === 'exam' && (
              <button
                type="button"
                className="cq-chip is-active"
                onClick={() => finalizeSession(selectedMap, queue)}
              >
                জমা দাও
              </button>
            )}
          </div>
        </div>

        {/* Mode Selector Pills */}
        {!customQuestions && (
          <div className="cq-filter-strip" role="tablist" aria-label="অনুশীলন মোড">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'practice'}
              className={`cq-chip${mode === 'practice' ? ' is-active' : ''}`}
              onClick={() => startFreshSession('practice', baseQuestions)}
            >
              প্র্যাকটিস
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'exam'}
              className={`cq-chip${mode === 'exam' ? ' is-active' : ''}`}
              onClick={() => startFreshSession('exam', baseQuestions)}
            >
              পরীক্ষা মোড
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'survival'}
              className={`cq-chip${mode === 'survival' ? ' is-active' : ''}`}
              onClick={() => startFreshSession('survival', baseQuestions)}
            >
              সার্ভাইভাল (৩ শিল্ড)
            </button>
            <button
              type="button"
              className={`cq-chip${boardOnly ? ' is-active' : ''}`}
              onClick={() => setBoardOnly((v) => !v)}
              aria-pressed={boardOnly}
            >
              শুধু বোর্ড
            </button>
            {mode === 'exam' && (
              <button
                type="button"
                className={`cq-chip${negativeMarking ? ' is-active' : ''}`}
                onClick={() => setNegativeMarking((v) => !v)}
                aria-pressed={negativeMarking}
              >
                -০.২৫ নেগেটিভ
              </button>
            )}
          </div>
        )}

        {/* Progress Bar */}
        <div
          className="cq-progress-track"
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="কুইজ অগ্রগতি"
        >
          <div
            className="cq-progress-fill"
            style={{
              width: `${progressPct}%`,
              background: 'var(--subject-accent, var(--accent-primary))',
            }}
          />
        </div>
      </section>

      {/* Live HUD: Combo / Shields / Exam Timer + OMR Toggle */}
      <section className="arena-hud" aria-label="লাইভ স্ট্যাটাস">
        {mode === 'practice' && (
          <>
            <span className="combo-badge">
              {combo >= 10
                ? `🔥 ×${toBanglaDigits(multiplier)} ফ্লো স্টেট`
                : `কম্বো: ${toBanglaDigits(combo)} (×${toBanglaDigits(multiplier)})`}
            </span>
            {isRedemption && (
              <span
                className="cq-board-pill"
                style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}
              >
                রিডেম্পশন রিভিশন (+৫ XP)
              </span>
            )}
          </>
        )}

        {mode === 'survival' && (
          <span
            className="combo-badge"
            style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            শিল্ড: {'🛡️'.repeat(Math.max(0, shields)) || '০'} ({toBanglaDigits(shields)}/৩)
          </span>
        )}

        {mode === 'exam' && (
          <>
            <span className="combo-badge">
              বাকি সময়: {formatSecondsBn(remainingSeconds)}
            </span>
            <button
              type="button"
              className="cq-rate-btn"
              onClick={() => setShowOmrDrawer((v) => !v)}
              aria-expanded={showOmrDrawer}
            >
              OMR শিট ({toBanglaDigits(Object.keys(selectedMap).length)}/
              {toBanglaDigits(queue.length)})
            </button>
          </>
        )}

        {item.boardTags.length > 0 && (
          <span className="cq-board-pill">
            {item.boardFreq >= 2
              ? `🔥 ${toBanglaDigits(item.boardFreq)} বার বোর্ডে • `
              : ''}
            {item.boardTags.slice(0, 2).join(', ')}
          </span>
        )}
      </section>

      {/* Exam Mode OMR Bubble Navigator */}
      {mode === 'exam' && showOmrDrawer && (
        <section className="ev-card" style={{ padding: '12px' }} aria-label="OMR নেভিগেটর">
          <div className="omr-grid">
            {queue.map((qEntry, idx) => {
              const isAnswered = selectedMap[idx] !== undefined;
              const isCurrent = idx === currentIdx;
              return (
                <button
                  key={`${qEntry.item.id}-${idx}`}
                  type="button"
                  className={`omr-dot${isAnswered ? ' is-answered' : ''}${
                    isCurrent ? ' is-current' : ''
                  }`}
                  onClick={() => {
                    recordQuestionTime(item.id);
                    setCurrentIdx(idx);
                  }}
                >
                  {toBanglaDigits(idx + 1)}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Active Question Card */}
      <article className="ev-card cq-card">
        {item.stem && (
          <div className="cq-stem-box">
            <MathContent text={item.stem} />
          </div>
        )}

        {item.diagramUrl && (
          <figure style={{ margin: 0, textAlign: 'center' }}>
            <img
              src={item.diagramUrl}
              alt="প্রশ্নের চিত্র"
              loading="lazy"
              style={{
                maxWidth: '100%',
                borderRadius: '10px',
                border: '1px solid var(--border-subtle)',
              }}
            />
          </figure>
        )}

        <div
          style={{
            fontSize: '1.02rem',
            fontWeight: 700,
            lineHeight: 1.55,
            whiteSpace: 'pre-line',
          }}
        >
          <MathContent text={item.question} />
        </div>

        {/* 4 Options with Colorblind-Safe Icons (✓ / ✕) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {item.options.map((opt, optIdx) => {
            const isPicked = currentSelected === optIdx;
            const isRightOpt = optIdx === item.correctIndex;

            let stateClass = '';
            let statusBadge = '';

            if (mode === 'exam') {
              if (isPicked) stateClass = 'is-selected';
            } else if (isLockedImmediate) {
              if (isRightOpt) {
                stateClass = 'is-correct';
                statusBadge = '✓ সঠিক';
              } else if (isPicked) {
                stateClass = 'is-wrong';
                statusBadge = '✕ ভুল';
              }
            }

            return (
              <button
                key={optIdx}
                type="button"
                className={`mcq-option-btn ${stateClass}`}
                disabled={isLockedImmediate}
                onClick={() => handleSelectOption(optIdx)}
              >
                <span style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                  <strong style={{ color: 'var(--subject-accent, var(--accent-primary))' }}>
                    {OPTION_LETTERS[optIdx]}.
                  </strong>
                  <span>
                    <MathContent text={opt} />
                  </span>
                </span>
                {statusBadge && (
                  <span
                    style={{
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      flexShrink: 0,
                      color: isRightOpt ? 'var(--success)' : 'var(--danger)',
                    }}
                  >
                    {statusBadge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Instant Explanation & Distractor Note in Practice / Survival */}
        {isLockedImmediate && (
          <div className="cq-part-answer" style={{ borderRadius: '12px', borderTop: 'none' }}>
            {isRedemption && currentSelected === item.correctIndex && (
              <div
                style={{
                  marginBottom: '6px',
                  fontWeight: 700,
                  color: 'var(--success)',
                }}
              >
                ভুল শুধরে নিয়েছ! (+৫ রিকভারি XP)
              </div>
            )}
            {item.explanation ? (
              <div>
                <strong>ব্যাখ্যা: </strong>
                <MathContent text={item.explanation} />
              </div>
            ) : (
              <div>
                সঠিক উত্তর: <strong>{OPTION_LETTERS[item.correctIndex]}</strong>
              </div>
            )}
            {currentSelected !== undefined &&
              currentSelected !== item.correctIndex &&
              item.distractorNotes?.[String(currentSelected)] && (
                <div style={{ marginTop: '6px', color: 'var(--text-secondary)' }}>
                  <strong>কেন এটি ভুল: </strong>
                  <MathContent
                    text={item.distractorNotes[String(currentSelected)] ?? ''}
                  />
                </div>
              )}
          </div>
        )}

        {/* Footer Actions: Previous, Report Error, Next */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            marginTop: '4px',
          }}
        >
          <div style={{ display: 'flex', gap: '6px' }}>
            {mode === 'exam' && currentIdx > 0 && (
              <button
                type="button"
                className="secondary-btn"
                onClick={handlePrev}
              >
                পূর্ববর্তী
              </button>
            )}
            <button
              type="button"
              className="cq-rate-btn"
              onClick={() => setReportOpen((v) => !v)}
            >
              {reportSavedId === item.id ? '✓ রিপোর্ট হয়েছে' : 'ভুল রিপোর্ট'}
            </button>
          </div>

          {(mode === 'exam' || isLockedImmediate) && (
            <button type="button" className="primary-btn" onClick={handleNext}>
              {currentIdx + 1 < queue.length ? 'পরবর্তী প্রশ্ন →' : 'ফলাফল দেখো'}
            </button>
          )}
        </div>

        {/* Compact Inline Error Report Panel */}
        {reportOpen && (
          <div className="formula-peek-panel" style={{ marginTop: '6px' }}>
            <strong style={{ fontSize: '0.86rem' }}>
              প্রশ্ন বা উত্তরে সমস্যা জানাও
            </strong>
            <div className="cq-filter-strip">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`cq-chip${reportReason === r.id ? ' is-active' : ''}`}
                  onClick={() => setReportReason(r.id)}
                >
                  {r.labelBn}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={reportNote}
              onChange={(e) => setReportNote(e.target.value)}
              placeholder="সংক্ষেপে সমস্যা লিখো (ঐচ্ছিক)..."
              maxLength={300}
            />
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="primary-btn"
                onClick={() => void handleSubmitReport()}
              >
                রিপোর্ট পাঠাও
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setReportOpen(false)}
              >
                বাতিল
              </button>
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
