-- ============================================================================
-- pgTAP Automated RLS & Anti-Cheat Security Verification Suite
-- Run via: supabase test db
-- ============================================================================

BEGIN;
SELECT plan(7);

-- Setup synthetic auth users for isolated transaction test
INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'student@test.local'),
  ('22222222-2222-2222-2222-222222222222', 'admin@test.local')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_roles (user_id, role)
VALUES ('22222222-2222-2222-2222-222222222222', 'admin')
ON CONFLICT (user_id, role) DO NOTHING;

INSERT INTO public.subjects (id, slug, level, hsc_group, title_bn)
VALUES ('33333333-3333-3333-3333-333333333333', 'test-finance', 'hsc', 'commerce', 'ফিন্যান্স টেস্ট');

INSERT INTO public.chapters (id, subject_id, chapter_no, slug, title_bn)
VALUES ('44444444-4444-4444-4444-444444444444', '33333333-3333-3333-3333-333333333333', 1, 'chapter-1', 'অধ্যায় ১');

INSERT INTO public.mcq_questions (id, subject_id, chapter_id, question, options, correct_index, content_hash, status)
VALUES (
  '55555555-5555-5555-5555-555555555555',
  '33333333-3333-3333-3333-333333333333',
  '44444444-4444-4444-4444-444444444444',
  'ড্রাফট প্রশ্ন পরীক্ষা?',
  '["ক","খ","গ","ঘ"]'::jsonb,
  0,
  repeat('a', 64),
  'draft'
);

-- Test 1: Duplicate content_hash in same subject MUST fail with 23505
SELECT throws_ok(
  $$
    INSERT INTO public.mcq_questions (subject_id, chapter_id, question, options, correct_index, content_hash, status)
    VALUES (
      '33333333-3333-3333-3333-333333333333',
      '44444444-4444-4444-4444-444444444444',
      'ডুপ্লিকেট প্রশ্ন?',
      '["ক","খ","গ","ঘ"]'::jsonb,
      0,
      repeat('a', 64),
      'published'
    )
  $$,
  '23505',
  NULL,
  'Duplicate MCQ content_hash within the same subject is rejected by unique constraint'
);

-- Switch to anonymous visitor
SET LOCAL ROLE anon;

-- Test 2: health_ping is readable by anon (for keep-alive workflow)
SELECT results_eq(
  'SELECT status FROM public.health_ping WHERE id = 1',
  ARRAY['ok'::text],
  'Anon can read health_ping for free-tier keep-alive'
);

-- Test 3: anon cannot read draft MCQs
SELECT is(
  (SELECT count(*)::int FROM public.mcq_questions WHERE id = '55555555-5555-5555-5555-555555555555'),
  0,
  'Anon cannot see draft MCQ questions'
);

-- Test 4: anon cannot read user_roles
SELECT throws_ok(
  'SELECT * FROM public.user_roles',
  '42501',
  NULL,
  'Anon is denied access to user_roles'
);

-- Switch to authenticated student
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}';

-- Test 5: student can update own display_name
SELECT lives_ok(
  $$ UPDATE public.profiles SET display_name = 'রাফি' WHERE id = '11111111-1111-1111-1111-111111111111' $$,
  'Authenticated student can update own display_name'
);

-- Test 6: student CANNOT tamper with own XP directly
SELECT throws_ok(
  $$ UPDATE public.profiles SET xp = 999999 WHERE id = '11111111-1111-1111-1111-111111111111' $$,
  '42501',
  NULL,
  'Authenticated student is blocked from directly modifying XP'
);

-- Test 7: student CANNOT view audit_logs
SELECT is(
  (SELECT count(*)::int FROM public.audit_logs),
  0,
  'Non-admin student sees zero audit_logs rows'
);

SELECT * FROM finish();
ROLLBACK;
