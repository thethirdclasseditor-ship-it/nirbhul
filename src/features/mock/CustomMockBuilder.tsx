import { useEffect, useMemo, useState } from 'react';
import { McqArena } from '@features/quiz/McqArena';
import { loadCatalogManifest, loadChapterChunk } from '@lib/contentLoader';
import { toBanglaDigits } from '@lib/time';
import type {
  CatalogManifest,
  McqItem,
  SubjectManifestEntry,
} from '@/types/content';
import type { ExamLevel } from '@stores/appStore';

const LEVEL_OPTIONS: readonly { id: ExamLevel; labelBn: string }[] = [
  { id: 'hsc', labelBn: 'HSC' },
  { id: 'ssc', labelBn: 'SSC' },
  { id: 'admission', labelBn: 'ভর্তি পরীক্ষা' },
  { id: 'bcs', labelBn: 'BCS ও জব' },
];

const QUESTION_COUNTS = [10, 20, 25, 50, 100] as const;

function shuffleArray<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j]!;
    arr[j] = tmp!;
  }
  return arr;
}

export function CustomMockBuilder() {
  const [manifest, setManifest] = useState<CatalogManifest | null>(null);
  const [loadingManifest, setLoadingManifest] = useState<boolean>(true);

  const [level, setLevel] = useState<ExamLevel>('hsc');
  const [subjectSlug, setSubjectSlug] = useState<string>('');
  const [selectedChapters, setSelectedChapters] = useState<number[]>([]);
  const [questionCount, setQuestionCount] = useState<number>(20);
  const [durationMinutes, setDurationMinutes] = useState<number>(20);
  const [negativeMarking, setNegativeMarking] = useState<boolean>(false);

  const [buildingExam, setBuildingExam] = useState<boolean>(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [activeMock, setActiveMock] = useState<{
    subject: SubjectManifestEntry;
    questions: McqItem[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      setLoadingManifest(true);
      const data = await loadCatalogManifest();
      if (active) {
        setManifest(data);
        setLoadingManifest(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  const availableSubjects = useMemo(() => {
    if (!manifest) return [];
    return manifest.subjects.filter(
      (s) => s.level === level && s.mcqCount > 0,
    );
  }, [manifest, level]);

  const selectedSubject = useMemo(
    () => availableSubjects.find((s) => s.slug === subjectSlug) ?? availableSubjects[0],
    [availableSubjects, subjectSlug],
  );

  // Sync defaults when level or subject changes
  useEffect(() => {
    setNegativeMarking(level === 'admission' || level === 'bcs');
  }, [level]);

  useEffect(() => {
    if (selectedSubject) {
      setSubjectSlug(selectedSubject.slug);
      setSelectedChapters(
        selectedSubject.chapters
          .filter((c) => c.mcqCount > 0)
          .map((c) => c.chapterNo),
      );
    } else {
      setSelectedChapters([]);
    }
  }, [selectedSubject]);

  const toggleChapter = (chNo: number) => {
    setSelectedChapters((prev) =>
      prev.includes(chNo)
        ? prev.filter((n) => n !== chNo)
        : [...prev, chNo],
    );
  };

  const handleLaunchMock = async () => {
    if (!selectedSubject || selectedChapters.length === 0) return;
    setBuildingExam(true);
    setBuildError(null);

    try {
      const targetChapters = selectedSubject.chapters.filter(
        (c) => selectedChapters.includes(c.chapterNo) && c.mcqCount > 0,
      );

      const loadedChunks = await Promise.all(
        targetChapters.map((ch) =>
          loadChapterChunk({
            level: selectedSubject.level,
            subjectSlug: selectedSubject.slug,
            chapterNo: ch.chapterNo,
            chunkPath: ch.chunkPath,
            expectedHash: ch.chunkHash,
          }),
        ),
      );

      // Deduplicate across chapters by contentHash just in case
      const uniqueMap = new Map<string, McqItem>();
      for (const chunk of loadedChunks) {
        for (const mcq of chunk.mcqs) {
          uniqueMap.set(mcq.contentHash, mcq);
        }
      }

      const pool = shuffleArray(Array.from(uniqueMap.values())).slice(
        0,
        questionCount,
      );

      if (pool.length === 0) {
        setBuildError('নির্বাচিত অধ্যায়গুলোতে কোনো MCQ পাওয়া যায়নি।');
        return;
      }

      setActiveMock({ subject: selectedSubject, questions: pool });
    } catch {
      setBuildError('মক টেস্ট তৈরি করতে সমস্যা হয়েছে। সংযোগ পরীক্ষা করো।');
    } finally {
      setBuildingExam(false);
    }
  };

  if (activeMock) {
    return (
      <McqArena
        level={activeMock.subject.level}
        subjectSlug={activeMock.subject.slug}
        subjectTitleBn={activeMock.subject.titleBn}
        accentHex={activeMock.subject.accentHex}
        chapterTitleBn={`কাস্টম মডেল টেস্ট (${toBanglaDigits(
          activeMock.questions.length,
        )} MCQ)`}
        customQuestions={activeMock.questions}
        initialMode="exam"
        defaultNegativeMarking={negativeMarking}
        examDurationMinutes={durationMinutes}
        onExitCustom={() => setActiveMock(null)}
      />
    );
  }

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">কাস্টম এক্সাম বিল্ডার</span>
        <h1 className="hub-title">নিজের মতো মডেল টেস্ট বানাও</h1>
        <p className="hub-desc">
          একাধিক অধ্যায়, প্রশ্ন সংখ্যা, সময় এবং ভর্তি/BCS স্ট্যান্ডার্ড -০.২৫ নেগেটিভ মার্কিং বেছে নিয়ে পরীক্ষা দাও।
        </p>
      </section>

      {loadingManifest ? (
        <div className="ev-card empty-state-card">বিষয় তালিকা লোড হচ্ছে...</div>
      ) : availableSubjects.length === 0 ? (
        <div className="ev-card empty-state-card">
          এই স্তরে এখনো কম্পাইল করা MCQ পাওয়া যায়নি। আগে <code>pnpm migrate:legacy && pnpm compile:data</code> চালিয়ে প্রশ্নব্যাংক যুক্ত করো।
        </div>
      ) : (
        <section className="ev-card cq-card">
          {/* 1. Level */}
          <div>
            <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem' }}>
              ১. পরীক্ষার স্তর
            </strong>
            <div className="segmented-scroll">
              {LEVEL_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`chip-btn${level === opt.id ? ' is-active' : ''}`}
                  onClick={() => setLevel(opt.id)}
                >
                  {opt.labelBn}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Subject */}
          <div>
            <label
              htmlFor="mock-subject-select"
              style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', fontWeight: 700 }}
            >
              ২. বিষয় নির্বাচন করো
            </label>
            <select
              id="mock-subject-select"
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={selectedSubject?.slug ?? ''}
              onChange={(e) => setSubjectSlug(e.target.value)}
            >
              {availableSubjects.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.titleBn} ({toBanglaDigits(s.mcqCount)} MCQ)
                </option>
              ))}
            </select>
          </div>

          {/* 3. Multi-Chapter Picker */}
          {selectedSubject && (
            <div>
              <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem' }}>
                ৩. অধ্যায় বেছে নাও ({toBanglaDigits(selectedChapters.length)}টি নির্বাচিত)
              </strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {selectedSubject.chapters
                  .filter((c) => c.mcqCount > 0)
                  .map((ch) => {
                    const checked = selectedChapters.includes(ch.chapterNo);
                    return (
                      <button
                        key={ch.chapterNo}
                        type="button"
                        className={`cq-chip${checked ? ' is-active' : ''}`}
                        onClick={() => toggleChapter(ch.chapterNo)}
                        aria-pressed={checked}
                      >
                        অধ্যায় {toBanglaDigits(ch.chapterNo)} ({toBanglaDigits(ch.mcqCount)})
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          {/* 4. Question Count, Timer & Negative Marking */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <div>
              <strong style={{ display: 'block', marginBottom: '6px', fontSize: '0.88rem' }}>
                ৪. প্রশ্ন সংখ্যা
              </strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {QUESTION_COUNTS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    className={`cq-chip${questionCount === cnt ? ' is-active' : ''}`}
                    onClick={() => {
                      setQuestionCount(cnt);
                      setDurationMinutes(cnt);
                    }}
                  >
                    {toBanglaDigits(cnt)}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="mock-timer-input"
                style={{ display: 'block', marginBottom: '6px', fontSize: '0.88rem', fontWeight: 700 }}
              >
                ৫. সময় (মিনিট)
              </label>
              <input
                id="mock-timer-input"
                type="number"
                min={5}
                max={180}
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={durationMinutes}
                onChange={(e) =>
                  setDurationMinutes(Math.max(5, Math.min(180, Number(e.target.value) || 20)))
                }
              />
            </div>
          </div>

          <div>
            <button
              type="button"
              className={`cq-chip${negativeMarking ? ' is-active' : ''}`}
              onClick={() => setNegativeMarking((v) => !v)}
              aria-pressed={negativeMarking}
            >
              {negativeMarking
                ? '✓ -০.২৫ নেগেটিভ মার্কিং চালু'
                : '-০.২৫ নেগেটিভ মার্কিং চালু করো'}
            </button>
          </div>

          {buildError && (
            <p style={{ margin: 0, color: 'var(--danger)', fontSize: '0.86rem' }}>
              {buildError}
            </p>
          )}

          <button
            type="button"
            className="primary-btn"
            disabled={buildingExam || selectedChapters.length === 0}
            onClick={() => void handleLaunchMock()}
          >
            {buildingExam ? 'প্রশ্নপত্র তৈরি হচ্ছে...' : 'মডেল টেস্ট শুরু করো'}
          </button>
        </section>
      )}
    </div>
  );
}
