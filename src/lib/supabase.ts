import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let clientInstance: SupabaseClient | null = null;

/**
 * Returns the browser/edge Supabase client using strictly public env vars.
 * Returns null cleanly if env vars are not yet configured (allows offline local dev).
 */
export function getSupabaseClient(): SupabaseClient | null {
  const url = import.meta.env.PUBLIC_SUPABASE_URL;
  const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    return null;
  }

  if (!clientInstance) {
    clientInstance = createClient(url, anonKey, {
      auth: {
        persistSession: typeof window !== 'undefined',
        autoRefreshToken: typeof window !== 'undefined',
        detectSessionInUrl: typeof window !== 'undefined',
      },
    });
  }

  return clientInstance;
}

export interface QuizSubmissionAnswer {
  question_id: string;
  selected_index: 0 | 1 | 2 | 3 | null;
}

export interface QuizSubmissionResult {
  attempt_id: string;
  duplicate_replay: boolean;
  question_count?: number;
  correct_count: number;
  wrong_count: number;
  skipped_count: number;
  final_score: number;
  xp_awarded: number;
  coins_awarded: number;
  streak_days?: number;
  is_flagged_speed: boolean;
}

export async function submitQuizAttemptRpc(params: {
  idempotencyKey: string;
  subjectId: string | null;
  chapterId: string | null;
  mode: 'practice' | 'exam' | 'daily' | 'survival' | 'mock';
  answers: QuizSubmissionAnswer[];
  durationSeconds: number;
  negativeMarking?: boolean;
}): Promise<{ data: QuizSubmissionResult | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { data: null, error: 'Supabase client is not configured.' };
  }

  const { data, error } = await supabase.rpc('submit_quiz_attempt', {
    p_idempotency_key: params.idempotencyKey,
    p_subject_id: params.subjectId,
    p_chapter_id: params.chapterId,
    p_mode: params.mode,
    p_answers: params.answers,
    p_duration_seconds: Math.max(0, Math.round(params.durationSeconds)),
    p_negative_marking: Boolean(params.negativeMarking),
  });

  if (error) {
    return { data: null, error: error.message };
  }

  return { data: data as QuizSubmissionResult, error: null };
}

export async function recordGuardianConsentRpc(
  isUnder18: boolean,
  version: string,
): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase client is not configured.' };

  const { error } = await supabase.rpc('record_guardian_consent', {
    p_is_under_18: isUnder18,
    p_version: version,
  });

  return { error: error ? error.message : null };
}

export async function exportMyDataRpc(): Promise<{
  data: Record<string, unknown> | null;
  error: string | null;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) return { data: null, error: 'Supabase client is not configured.' };

  const { data, error } = await supabase.rpc('export_my_data');
  if (error) return { data: null, error: error.message };
  return { data: data as Record<string, unknown>, error: null };
}
