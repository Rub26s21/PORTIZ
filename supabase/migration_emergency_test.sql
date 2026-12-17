-- ====================================================================
-- PORTIZ Emergency Test & Scoring Integrity Migration (Idempotent)
-- Safe to run in Supabase SQL Editor without affecting existing data.
-- ====================================================================

-- 1. Ensure rounds supports scheduling, randomization & subject configs
ALTER TABLE public.rounds
  ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS end_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS equal_subject_distribution BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS questions_per_subject INT DEFAULT 5;

-- 2. Ensure questions supports subject tagging & image diagrams
ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES public.subjects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subject_name TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS image_alt TEXT;

-- 3. Ensure attempts supports participant_id, total_marks, and disqualified flags
ALTER TABLE public.attempts
  ADD COLUMN IF NOT EXISTS participant_id UUID REFERENCES public.participants(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS total_marks NUMERIC DEFAULT 0,
  ADD COLUMN IF NOT EXISTS disqualified BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS disqualification_reason TEXT;

-- 4. Ensure responses supports direct text selection and grading persistence
ALTER TABLE public.responses
  ADD COLUMN IF NOT EXISTS selected TEXT,
  ADD COLUMN IF NOT EXISTS is_correct BOOLEAN,
  ADD COLUMN IF NOT EXISTS marks_awarded NUMERIC DEFAULT 0,
  ADD COLUMN IF NOT EXISTS saved_at TIMESTAMPTZ DEFAULT NOW();

-- 5. Performance indexes for Emergency Test queries & Results export
CREATE INDEX IF NOT EXISTS idx_questions_round_id ON public.questions (round_id);
CREATE INDEX IF NOT EXISTS idx_attempts_round_id ON public.attempts (round_id);
CREATE INDEX IF NOT EXISTS idx_attempts_participant_round ON public.attempts (participant_id, round_id);
CREATE INDEX IF NOT EXISTS idx_responses_attempt_id ON public.responses (attempt_id);
