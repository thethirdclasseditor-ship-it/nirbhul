-- ============================================================================
-- Sprint 2 Migration 0001: Canonical Schema, RBAC, Strict RLS & Audit Logging
-- Zero client-trusted XP/Admin writes | Duplicate-proof Question Bank
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Domain Enums
-- ----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('admin', 'content_editor', 'doubt_moderator');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.exam_level AS ENUM ('hsc', 'ssc', 'admission', 'bcs');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.hsc_group AS ENUM ('common', 'commerce', 'science', 'humanities');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.subject_mode AS ENUM ('mcq_cq4', 'mcq_cq3', 'written', 'mcq_only');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.cq_format AS ENUM ('cq4', 'cq3', 'english', 'written');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.content_status AS ENUM ('draft', 'in_review', 'published', 'archived');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 2. Keep-Alive Health Table (Used by .github/workflows/supabase-keepalive.yml)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.health_ping (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  status text NOT NULL DEFAULT 'ok',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.health_ping (id, status)
VALUES (1, 'ok')
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. Enterprise RBAC (Zero Client PINs)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  granted_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_user_id ON public.user_roles (user_id);

-- Custom Access Token Auth Hook (Attach in Supabase Dashboard -> Auth -> Hooks)
CREATE OR REPLACE FUNCTION public.custom_access_token_hook(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims jsonb;
  v_role public.app_role;
BEGIN
  SELECT ur.role INTO v_role
  FROM public.user_roles ur
  WHERE ur.user_id = (event ->> 'user_id')::uuid
  ORDER BY CASE ur.role
    WHEN 'admin' THEN 1
    WHEN 'content_editor' THEN 2
    WHEN 'doubt_moderator' THEN 3
  END
  LIMIT 1;

  v_claims := COALESCE(event -> 'claims', '{}'::jsonb);

  IF v_role IS NOT NULL THEN
    v_claims := jsonb_set(v_claims, '{user_role}', to_jsonb(v_role::text));
  ELSE
    v_claims := jsonb_set(v_claims, '{user_role}', 'null'::jsonb);
  END IF;

  RETURN jsonb_set(event, '{claims}', v_claims);
END;
$$;

REVOKE ALL ON FUNCTION public.custom_access_token_hook(jsonb) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) TO supabase_auth_admin;
GRANT SELECT ON TABLE public.user_roles TO supabase_auth_admin;

-- Central RBAC checker used inside RLS policies & Admin RPCs
CREATE OR REPLACE FUNCTION public.authorize(allowed_roles public.app_role[])
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt_role text;
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  -- Fast path: check JWT claim injected by Custom Access Token Hook
  v_jwt_role := NULLIF(auth.jwt() ->> 'user_role', '');
  IF v_jwt_role IS NOT NULL AND v_jwt_role <> 'null' THEN
    RETURN v_jwt_role::public.app_role = ANY(allowed_roles);
  END IF;

  -- Safe fallback: check authoritative table directly
  RETURN EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = v_uid
      AND ur.role = ANY(allowed_roles)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize(public.app_role[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.authorize(public.app_role[]) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Privacy-Minimized Student Profiles (Bangladesh PDPA 2026 Compliant)
-- Collects ZERO NID, phone numbers, exact DOB, or physical addresses
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  username text UNIQUE CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text NOT NULL DEFAULT 'শিক্ষার্থী' CHECK (char_length(display_name) BETWEEN 1 AND 40),
  avatar_url text CHECK (avatar_url IS NULL OR avatar_url ~ '^https://'),
  exam_level public.exam_level NOT NULL DEFAULT 'hsc',
  hsc_group public.hsc_group NOT NULL DEFAULT 'commerce',

  -- PDPA 2026 Minor / Guardian Consent Audit Trail
  is_under_18 boolean NOT NULL DEFAULT false,
  guardian_consent_version text,
  guardian_consent_at timestamptz,

  -- Server-Authoritative Gamification Fields (Client direct UPDATE blocked by trigger)
  xp integer NOT NULL DEFAULT 0 CHECK (xp >= 0),
  coins integer NOT NULL DEFAULT 0 CHECK (coins >= 0),
  streak_days integer NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  longest_streak integer NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
  streak_freezes smallint NOT NULL DEFAULT 1 CHECK (streak_freezes BETWEEN 0 AND 5),
  last_active_bd_date date,
  weekly_activity text[] NOT NULL DEFAULT '{}'::text[],
  daily_battles_rewarded smallint NOT NULL DEFAULT 0 CHECK (daily_battles_rewarded >= 0),
  last_battle_bd_date date,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Automatically provision profile row on new Supabase Auth user
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
BEGIN
  v_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'name'), ''),
    'শিক্ষার্থী'
  );
  v_name := left(v_name, 40);

  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, v_name)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Anti-Tamper Guard: Students can edit display_name/exam_level, NEVER xp/coins/streaks directly
CREATE OR REPLACE FUNCTION public.protect_profile_server_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();

  IF current_setting('app.bypass_profile_guard', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF auth.role() = 'authenticated' AND NOT public.authorize(ARRAY['admin']::public.app_role[]) THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.xp IS DISTINCT FROM OLD.xp
      OR NEW.coins IS DISTINCT FROM OLD.coins
      OR NEW.streak_days IS DISTINCT FROM OLD.streak_days
      OR NEW.longest_streak IS DISTINCT FROM OLD.longest_streak
      OR NEW.streak_freezes IS DISTINCT FROM OLD.streak_freezes
      OR NEW.last_active_bd_date IS DISTINCT FROM OLD.last_active_bd_date
      OR NEW.weekly_activity IS DISTINCT FROM OLD.weekly_activity
      OR NEW.daily_battles_rewarded IS DISTINCT FROM OLD.daily_battles_rewarded
      OR NEW.last_battle_bd_date IS DISTINCT FROM OLD.last_battle_bd_date
    THEN
      RAISE EXCEPTION 'Direct modification of server-managed score or streak fields is forbidden'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_server_fields();

-- ----------------------------------------------------------------------------
-- 5. Canonical Question Bank Tables (Zero-Duplicate Enforced at DB Level)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  level public.exam_level NOT NULL,
  hsc_group public.hsc_group NOT NULL DEFAULT 'common',
  title_bn text NOT NULL,
  paper_label_bn text,
  accent_hex text NOT NULL DEFAULT '#4f46e5' CHECK (accent_hex ~ '^#[0-9a-fA-F]{6}$'),
  mode public.subject_mode NOT NULL DEFAULT 'mcq_cq4',
  sort_order integer NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.subjects (id) ON DELETE CASCADE,
  chapter_no integer NOT NULL CHECK (chapter_no > 0),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  title_bn text NOT NULL,
  summary_bn text,
  board_weightage smallint NOT NULL DEFAULT 0 CHECK (board_weightage BETWEEN 0 AND 100),
  version_hash text NOT NULL DEFAULT 'v1',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_id, chapter_no),
  UNIQUE (subject_id, slug)
);

CREATE TABLE IF NOT EXISTS public.mcq_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.subjects (id) ON DELETE CASCADE,
  chapter_id uuid NOT NULL REFERENCES public.chapters (id) ON DELETE CASCADE,
  legacy_id text,
  stem text,
  question text NOT NULL CHECK (char_length(trim(question)) >= 3),
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) = 4),
  correct_index smallint NOT NULL CHECK (correct_index BETWEEN 0 AND 3),
  explanation text,
  distractor_notes jsonb NOT NULL DEFAULT '{}'::jsonb,
  board_tags text[] NOT NULL DEFAULT '{}'::text[],
  board_freq smallint NOT NULL DEFAULT 0 CHECK (board_freq >= 0),
  diagram_r2_key text,
  content_hash text NOT NULL CHECK (char_length(content_hash) = 64),
  status public.content_status NOT NULL DEFAULT 'draft',

  -- Classical Psychometrics (Auto-updated by submit_quiz_attempt RPC)
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  correct_count integer NOT NULL DEFAULT 0 CHECK (correct_count >= 0),

  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Structurally impossible to store duplicate MCQs in the same subject
  CONSTRAINT uq_mcq_subject_content_hash UNIQUE (subject_id, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_mcq_chapter_status ON public.mcq_questions (chapter_id, status);
CREATE INDEX IF NOT EXISTS idx_mcq_board_tags_gin ON public.mcq_questions USING GIN (board_tags);

CREATE TABLE IF NOT EXISTS public.cq_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.subjects (id) ON DELETE CASCADE,
  chapter_id uuid NOT NULL REFERENCES public.chapters (id) ON DELETE CASCADE,
  legacy_id text,
  cq_format public.cq_format NOT NULL DEFAULT 'cq4',
  board_tag text,
  year smallint CHECK (year IS NULL OR year BETWEEN 2000 AND 2100),
  stem text NOT NULL CHECK (char_length(trim(stem)) >= 3),
  -- Structure: { "a": { "q": "...", "ans": "...", "marks": 1 }, ... }
  parts jsonb NOT NULL CHECK (jsonb_typeof(parts) = 'object'),
  diagram_r2_key text,
  content_hash text NOT NULL CHECK (char_length(content_hash) = 64),
  status public.content_status NOT NULL DEFAULT 'draft',
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_cq_subject_content_hash UNIQUE (subject_id, content_hash),
  -- Enforce cq3 never carries a blank/stray 'd' part
  CONSTRAINT chk_cq3_no_part_d CHECK (cq_format <> 'cq3' OR NOT (parts ? 'd'))
);

CREATE INDEX IF NOT EXISTS idx_cq_chapter_status ON public.cq_questions (chapter_id, status);

CREATE TABLE IF NOT EXISTS public.formulas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.subjects (id) ON DELETE CASCADE,
  chapter_id uuid NOT NULL REFERENCES public.chapters (id) ON DELETE CASCADE,
  title_bn text NOT NULL,
  latex text NOT NULL,
  explanation_bn text,
  sort_order integer NOT NULL DEFAULT 100,
  status public.content_status NOT NULL DEFAULT 'published',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_formulas_chapter ON public.formulas (chapter_id, status);

-- ----------------------------------------------------------------------------
-- 6. Student Attempts, Error Reports, Feature Flags & Audit Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  subject_id uuid REFERENCES public.subjects (id) ON DELETE SET NULL,
  chapter_id uuid REFERENCES public.chapters (id) ON DELETE SET NULL,
  mode text NOT NULL CHECK (mode IN ('practice', 'exam', 'daily', 'survival', 'mock')),
  idempotency_key uuid NOT NULL,
  question_count smallint NOT NULL CHECK (question_count > 0),
  correct_count smallint NOT NULL CHECK (correct_count >= 0),
  wrong_count smallint NOT NULL CHECK (wrong_count >= 0),
  skipped_count smallint NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  negative_marking boolean NOT NULL DEFAULT false,
  final_score numeric(6, 2) NOT NULL,
  duration_seconds integer NOT NULL CHECK (duration_seconds >= 0),
  xp_awarded integer NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  coins_awarded integer NOT NULL DEFAULT 0 CHECK (coins_awarded >= 0),
  is_flagged_speed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),

  -- Prevents duplicate replay submission of the same attempt
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user_created ON public.quiz_attempts (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.error_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  question_type text NOT NULL CHECK (question_type IN ('mcq', 'cq', 'formula')),
  question_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('wrong_answer', 'typo_or_bijoy', 'missing_diagram', 'duplicate', 'other')),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_error_reports_status ON public.error_reports (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.site_feature_flags (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_]+$'),
  value jsonb NOT NULL,
  description text,
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.site_feature_flags (key, value, description)
VALUES (
  'featured_exam_countdown',
  '{"labelBn": "HSC 2027 বোর্ড পরীক্ষা", "isoDate": "2027-06-26"}'::jsonb,
  'Homepage exam countdown capsule'
)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  table_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
  record_id text,
  before_json jsonb,
  after_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);

-- Automatic Content & Role Governance Audit Trigger
CREATE OR REPLACE FUNCTION public.write_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record_id text;
BEGIN
  v_record_id := COALESCE(
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) ->> 'id' END,
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) ->> 'id' END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) ->> 'key' END,
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) ->> 'key' END
  );

  INSERT INTO public.audit_logs (actor_id, table_name, action, record_id, before_json, after_json)
  VALUES (
    auth.uid(),
    TG_TABLE_NAME,
    TG_OP,
    v_record_id,
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) ELSE NULL END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) ELSE NULL END
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_subjects ON public.subjects;
CREATE TRIGGER trg_audit_subjects
  AFTER INSERT OR UPDATE OR DELETE ON public.subjects
  FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

DROP TRIGGER IF EXISTS trg_audit_mcq ON public.mcq_questions;
CREATE TRIGGER trg_audit_mcq
  AFTER INSERT OR UPDATE OR DELETE ON public.mcq_questions
  FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

DROP TRIGGER IF EXISTS trg_audit_cq ON public.cq_questions;
CREATE TRIGGER trg_audit_cq
  AFTER INSERT OR UPDATE OR DELETE ON public.cq_questions
  FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

DROP TRIGGER IF EXISTS trg_audit_roles ON public.user_roles;
CREATE TRIGGER trg_audit_roles
  AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

DROP TRIGGER IF EXISTS trg_audit_flags ON public.site_feature_flags;
CREATE TRIGGER trg_audit_flags
  AFTER INSERT OR UPDATE OR DELETE ON public.site_feature_flags
  FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- ----------------------------------------------------------------------------
-- 7. Strict Row Level Security (100% of Public Tables Locked Down)
-- ----------------------------------------------------------------------------
ALTER TABLE public.health_ping ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcq_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cq_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.formulas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Revoke broad default privileges first
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

-- Explicit minimal table grants
GRANT SELECT ON public.health_ping, public.subjects, public.chapters, public.mcq_questions, public.cq_questions, public.formulas, public.site_feature_flags TO anon, authenticated;
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT ON public.quiz_attempts TO authenticated;
GRANT SELECT, INSERT ON public.error_reports TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.subjects, public.chapters, public.mcq_questions, public.cq_questions, public.formulas, public.site_feature_flags TO authenticated;
GRANT UPDATE, DELETE ON public.error_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_roles TO authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;

-- health_ping: public read-only
DROP POLICY IF EXISTS "health_ping_read_all" ON public.health_ping;
CREATE POLICY "health_ping_read_all" ON public.health_ping
  FOR SELECT TO anon, authenticated USING (true);

-- user_roles: strictly admin-only
DROP POLICY IF EXISTS "user_roles_admin_all" ON public.user_roles;
CREATE POLICY "user_roles_admin_all" ON public.user_roles
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin']::public.app_role[]));

-- profiles: students see/edit ONLY their own safe fields; admins can view all
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.authorize(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- subjects & chapters: public reads active; admin/content_editor writes
DROP POLICY IF EXISTS "subjects_read_active" ON public.subjects;
CREATE POLICY "subjects_read_active" ON public.subjects
  FOR SELECT TO anon, authenticated
  USING (is_active = true OR public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "subjects_editor_write" ON public.subjects;
CREATE POLICY "subjects_editor_write" ON public.subjects
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "chapters_read_all" ON public.chapters;
CREATE POLICY "chapters_read_all" ON public.chapters
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "chapters_editor_write" ON public.chapters;
CREATE POLICY "chapters_editor_write" ON public.chapters
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

-- mcq_questions, cq_questions, formulas: public sees ONLY 'published'
DROP POLICY IF EXISTS "mcq_read_published" ON public.mcq_questions;
CREATE POLICY "mcq_read_published" ON public.mcq_questions
  FOR SELECT TO anon, authenticated
  USING (status = 'published' OR public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "mcq_editor_write" ON public.mcq_questions;
CREATE POLICY "mcq_editor_write" ON public.mcq_questions
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "cq_read_published" ON public.cq_questions;
CREATE POLICY "cq_read_published" ON public.cq_questions
  FOR SELECT TO anon, authenticated
  USING (status = 'published' OR public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "cq_editor_write" ON public.cq_questions;
CREATE POLICY "cq_editor_write" ON public.cq_questions
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "formulas_read_published" ON public.formulas;
CREATE POLICY "formulas_read_published" ON public.formulas
  FOR SELECT TO anon, authenticated
  USING (status = 'published' OR public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "formulas_editor_write" ON public.formulas;
CREATE POLICY "formulas_editor_write" ON public.formulas
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

-- quiz_attempts: read own only; inserts happen EXCLUSIVELY via submit_quiz_attempt RPC
DROP POLICY IF EXISTS "quiz_attempts_read_own" ON public.quiz_attempts;
CREATE POLICY "quiz_attempts_read_own" ON public.quiz_attempts
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.authorize(ARRAY['admin']::public.app_role[]));

-- error_reports: students create/view own; admins & editors triage all
DROP POLICY IF EXISTS "error_reports_insert_own" ON public.error_reports;
CREATE POLICY "error_reports_insert_own" ON public.error_reports
  FOR INSERT TO authenticated
  WITH CHECK (reporter_id = auth.uid());

DROP POLICY IF EXISTS "error_reports_read_own_or_staff" ON public.error_reports;
CREATE POLICY "error_reports_read_own_or_staff" ON public.error_reports
  FOR SELECT TO authenticated
  USING (reporter_id = auth.uid() OR public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

DROP POLICY IF EXISTS "error_reports_staff_update" ON public.error_reports;
CREATE POLICY "error_reports_staff_update" ON public.error_reports
  FOR UPDATE TO authenticated
  USING (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]));

-- site_feature_flags: public read; admin write
DROP POLICY IF EXISTS "feature_flags_read_all" ON public.site_feature_flags;
CREATE POLICY "feature_flags_read_all" ON public.site_feature_flags
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "feature_flags_admin_write" ON public.site_feature_flags;
CREATE POLICY "feature_flags_admin_write" ON public.site_feature_flags
  FOR ALL TO authenticated
  USING (public.authorize(ARRAY['admin']::public.app_role[]))
  WITH CHECK (public.authorize(ARRAY['admin']::public.app_role[]));

-- audit_logs: strictly admin read-only
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.authorize(ARRAY['admin']::public.app_role[]));
