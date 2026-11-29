-- ============================================================================
-- Sprint 2 Migration 0002: Anti-Cheat Scoring RPC, Psychometrics & PDPA 2026
-- ============================================================================

-- Helper: Authoritative Bangladesh Calendar Date (UTC+6 Asia/Dhaka)
CREATE OR REPLACE FUNCTION public.bd_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date;
$$;

-- ----------------------------------------------------------------------------
-- 1. Anti-Cheat Server-Graded Quiz Submission RPC
--    p_answers shape: [ { "question_id": "uuid", "selected_index": 0..3 | null } ]
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_quiz_attempt(
  p_idempotency_key uuid,
  p_subject_id uuid,
  p_chapter_id uuid,
  p_mode text,
  p_answers jsonb,
  p_duration_seconds integer,
  p_negative_marking boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing public.quiz_attempts%ROWTYPE;
  v_total integer := 0;
  v_answered integer := 0;
  v_correct integer := 0;
  v_wrong integer := 0;
  v_skipped integer := 0;
  v_score numeric(6, 2) := 0;
  v_flagged_speed boolean := false;
  v_xp integer := 0;
  v_coins integer := 0;
  v_today date := public.bd_today();
  v_today_text text := to_char(public.bd_today(), 'YYYY-MM-DD');
  v_profile public.profiles%ROWTYPE;
  v_new_streak integer := 1;
  v_new_freezes smallint := 0;
  v_new_weekly text[];
  v_attempt_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_mode NOT IN ('practice', 'exam', 'daily', 'survival', 'mock') THEN
    RAISE EXCEPTION 'Invalid quiz mode';
  END IF;

  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array' OR jsonb_array_length(p_answers) = 0 THEN
    RAISE EXCEPTION 'Answers payload must be a non-empty JSON array';
  END IF;

  IF jsonb_array_length(p_answers) > 200 THEN
    RAISE EXCEPTION 'Maximum 200 answers per submission';
  END IF;

  -- Idempotency check: return prior verified result cleanly on retry/replay
  SELECT * INTO v_existing
  FROM public.quiz_attempts qa
  WHERE qa.user_id = v_uid
    AND qa.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'attempt_id', v_existing.id,
      'duplicate_replay', true,
      'correct_count', v_existing.correct_count,
      'wrong_count', v_existing.wrong_count,
      'skipped_count', v_existing.skipped_count,
      'final_score', v_existing.final_score,
      'xp_awarded', v_existing.xp_awarded,
      'coins_awarded', v_existing.coins_awarded,
      'is_flagged_speed', v_existing.is_flagged_speed
    );
  END IF;

  -- Grade strictly against authoritative published questions in PostgreSQL
  WITH submitted AS (
    SELECT DISTINCT ON ((elem ->> 'question_id')::uuid)
      (elem ->> 'question_id')::uuid AS question_id,
      CASE
        WHEN elem ->> 'selected_index' IS NULL THEN NULL
        ELSE (elem ->> 'selected_index')::smallint
      END AS selected_index
    FROM jsonb_array_elements(p_answers) AS elem
    WHERE (elem ->> 'question_id') ~ '^[0-9a-fA-F-]{36}$'
  ),
  graded AS (
    SELECT
      s.question_id,
      s.selected_index,
      (s.selected_index IS NOT NULL AND s.selected_index = q.correct_index) AS is_correct,
      (s.selected_index IS NOT NULL AND s.selected_index <> q.correct_index) AS is_wrong,
      (s.selected_index IS NULL) AS is_skipped
    FROM submitted s
    INNER JOIN public.mcq_questions q
      ON q.id = s.question_id
     AND q.status = 'published'
  ),
  updated_psychometrics AS (
    UPDATE public.mcq_questions q
    SET
      attempt_count = q.attempt_count + 1,
      correct_count = q.correct_count + CASE WHEN g.is_correct THEN 1 ELSE 0 END
    FROM graded g
    WHERE q.id = g.question_id
      AND NOT g.is_skipped
    RETURNING q.id
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE NOT is_skipped)::integer,
    count(*) FILTER (WHERE is_correct)::integer,
    count(*) FILTER (WHERE is_wrong)::integer,
    count(*) FILTER (WHERE is_skipped)::integer
  INTO v_total, v_answered, v_correct, v_wrong, v_skipped
  FROM graded;

  IF v_total = 0 THEN
    RAISE EXCEPTION 'No valid published questions found in submission';
  END IF;

  -- Admission/BCS authentic -0.25 negative marking when enabled
  v_score := GREATEST(
    0,
    v_correct::numeric - CASE WHEN p_negative_marking THEN (v_wrong::numeric * 0.25) ELSE 0 END
  );

  -- Anti-speed-hack check: < 1.2s per answered question flags attempt and blocks XP farming
  IF v_answered >= 5 AND p_duration_seconds < CEIL(v_answered * 1.2) THEN
    v_flagged_speed := true;
    v_xp := 0;
    v_coins := 0;
  ELSE
    v_xp := LEAST(300, (v_correct * 10) + (CASE WHEN v_correct = v_total AND v_total >= 5 THEN 25 ELSE 0 END));
    v_coins := LEAST(60, (v_correct * 2));
  END IF;

  INSERT INTO public.quiz_attempts (
    user_id, subject_id, chapter_id, mode, idempotency_key,
    question_count, correct_count, wrong_count, skipped_count,
    negative_marking, final_score, duration_seconds,
    xp_awarded, coins_awarded, is_flagged_speed
  )
  VALUES (
    v_uid, p_subject_id, p_chapter_id, p_mode, p_idempotency_key,
    v_total, v_correct, v_wrong, v_skipped,
    p_negative_marking, v_score, GREATEST(0, p_duration_seconds),
    v_xp, v_coins, v_flagged_speed
  )
  RETURNING id INTO v_attempt_id;

  -- Lock and update student profile stats + UTC+6 Streak & Freeze Shield
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    v_new_freezes := v_profile.streak_freezes;

    IF v_profile.last_active_bd_date IS NULL THEN
      v_new_streak := 1;
    ELSIF v_profile.last_active_bd_date = v_today THEN
      v_new_streak := GREATEST(1, v_profile.streak_days);
    ELSIF v_profile.last_active_bd_date = (v_today - 1) THEN
      v_new_streak := v_profile.streak_days + 1;
    ELSIF v_profile.last_active_bd_date = (v_today - 2) AND v_profile.streak_freezes > 0 THEN
      -- Automatic Streak Freeze Shield saves streak on 1 missed day
      v_new_freezes := v_profile.streak_freezes - 1;
      v_new_streak := v_profile.streak_days + 1;
    ELSE
      v_new_streak := 1;
    END IF;

    -- Maintain rolling unique last-14 Bangladesh dates
    SELECT ARRAY(
      SELECT DISTINCT d
      FROM unnest(array_append(v_profile.weekly_activity, v_today_text)) AS d
      ORDER BY d DESC
      LIMIT 14
    ) INTO v_new_weekly;

    PERFORM set_config('app.bypass_profile_guard', 'on', true);

    UPDATE public.profiles
    SET
      xp = xp + v_xp,
      coins = coins + v_coins,
      streak_days = v_new_streak,
      longest_streak = GREATEST(longest_streak, v_new_streak),
      streak_freezes = v_new_freezes,
      last_active_bd_date = v_today,
      weekly_activity = v_new_weekly
    WHERE id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt_id,
    'duplicate_replay', false,
    'question_count', v_total,
    'correct_count', v_correct,
    'wrong_count', v_wrong,
    'skipped_count', v_skipped,
    'final_score', v_score,
    'xp_awarded', v_xp,
    'coins_awarded', v_coins,
    'streak_days', v_new_streak,
    'is_flagged_speed', v_flagged_speed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_quiz_attempt(uuid, uuid, uuid, text, jsonb, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_quiz_attempt(uuid, uuid, uuid, text, jsonb, integer, boolean) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Bangladesh PDPA 2026: Guardian Consent, Data Export & Account Erasure
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_guardian_consent(
  p_is_under_18 boolean,
  p_version text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.bypass_profile_guard', 'on', true);

  UPDATE public.profiles
  SET
    is_under_18 = p_is_under_18,
    guardian_consent_version = left(trim(p_version), 32),
    guardian_consent_at = now()
  WHERE id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.record_guardian_consent(boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_guardian_consent(boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = v_uid),
    'quiz_attempts', COALESCE(
      (SELECT jsonb_agg(to_jsonb(qa) ORDER BY qa.created_at DESC)
       FROM public.quiz_attempts qa WHERE qa.user_id = v_uid),
      '[]'::jsonb
    ),
    'error_reports', COALESCE(
      (SELECT jsonb_agg(to_jsonb(er) ORDER BY er.created_at DESC)
       FROM public.error_reports er WHERE er.reporter_id = v_uid),
      '[]'::jsonb
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_data() TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_my_account_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.quiz_attempts WHERE user_id = v_uid;
  UPDATE public.error_reports SET reporter_id = NULL WHERE reporter_id = v_uid;
  DELETE FROM public.profiles WHERE id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account_data() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Admin Psychometric Diagnostics RPC (Flags Suspected Wrong Answer Keys)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_psychometric_flags(p_min_attempts integer DEFAULT 30)
RETURNS TABLE (
  question_id uuid,
  subject_slug text,
  chapter_no integer,
  question_preview text,
  attempt_count integer,
  correct_count integer,
  p_value numeric(5, 3)
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]) THEN
    RAISE EXCEPTION 'Admin or Content Editor role required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    q.id AS question_id,
    s.slug AS subject_slug,
    c.chapter_no,
    left(q.question, 120) AS question_preview,
    q.attempt_count,
    q.correct_count,
    ROUND((q.correct_count::numeric / NULLIF(q.attempt_count, 0)), 3) AS p_value
  FROM public.mcq_questions q
  INNER JOIN public.subjects s ON s.id = q.subject_id
  INNER JOIN public.chapters c ON c.id = q.chapter_id
  WHERE q.status = 'published'
    AND q.attempt_count >= GREATEST(1, p_min_attempts)
    AND (q.correct_count::numeric / NULLIF(q.attempt_count, 0)) < 0.15
  ORDER BY p_value ASC, q.attempt_count DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.get_psychometric_flags(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_psychometric_flags(integer) TO authenticated;
