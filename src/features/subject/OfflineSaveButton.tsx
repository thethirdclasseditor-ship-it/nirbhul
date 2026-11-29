import { useEffect, useState } from 'react';
import { getOfflineDb } from '@db/database';
import { prefetchSubjectOffline } from '@lib/contentLoader';
import { toBanglaDigits } from '@lib/time';

interface OfflineSaveButtonProps {
  level: string;
  subjectSlug: string;
  chapters: readonly {
    chapterNo: number;
    chunkPath: string;
    chunkHash: string;
  }[];
}

export function OfflineSaveButton({
  level,
  subjectSlug,
  chapters,
}: OfflineSaveButtonProps) {
  const [cachedCount, setCachedCount] = useState<number>(0);
  const [saving, setSaving] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);

  useEffect(() => {
    let active = true;
    async function checkCached() {
      const db = getOfflineDb();
      if (!db || chapters.length === 0) return;

      let count = 0;
      for (const ch of chapters) {
        const key = `${level}/${subjectSlug}/ch-${ch.chapterNo}`;
        const row = await db.chapterCache.get(key);
        if (row && row.versionHash === ch.chunkHash) {
          count += 1;
        }
      }
      if (active) setCachedCount(count);
    }
    void checkCached();
    return () => {
      active = false;
    };
  }, [level, subjectSlug, chapters]);

  if (chapters.length === 0) return null;

  const allSaved = cachedCount >= chapters.length;

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setProgress(0);
    try {
      const res = await prefetchSubjectOffline(
        level,
        subjectSlug,
        chapters,
        (done) => setProgress(done),
      );
      setCachedCount(res.cached);
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      className={`secondary-btn${allSaved ? ' is-saved' : ''}`}
      onClick={() => void handleSave()}
      disabled={saving}
    >
      {saving
        ? `সেভ হচ্ছে (${toBanglaDigits(progress)}/${toBanglaDigits(chapters.length)})...`
        : allSaved
          ? '✓ অফলাইনে সেভ করা আছে'
          : `অফলাইনে সেভ করো (${toBanglaDigits(chapters.length)} অধ্যায়)`}
    </button>
  );
}
