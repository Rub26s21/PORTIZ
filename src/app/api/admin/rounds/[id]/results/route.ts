import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthError } from '@/lib/auth-helpers';
import { supabaseAdmin } from '@/lib/supabase/server';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await params;

  const { data: round } = await supabaseAdmin
    .from('rounds')
    .select('id, title, round_number, status, duration_minutes, started_at, ended_at')
    .eq('id', id)
    .maybeSingle();

  // Calculate fallback total possible marks for this round from its questions
  const { data: roundQuestions } = await supabaseAdmin
    .from('questions')
    .select('marks')
    .eq('round_id', id);

  const fallbackTotalMarks = (roundQuestions || []).reduce(
    (sum, q) => sum + Number(q.marks || 2),
    0
  );

  const { data: attempts, error } = await supabaseAdmin
    .from('attempts')
    .select(`
      *,
      participants:participant_id (
        id, name, register_no, email, phone, roll_number, college, department
      ),
      profiles:user_id (
        id, display_name, email, register_number, department, year
      )
    `)
    .eq('round_id', id)
    .order('score', { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Get violation counts per attempt
  const attemptIds = attempts?.map((a) => a.id) || [];
  let violationCounts: Record<string, number> = {};

  if (attemptIds.length > 0) {
    const { data: events } = await supabaseAdmin
      .from('proctor_events')
      .select('attempt_id')
      .in('attempt_id', attemptIds);

    if (events) {
      violationCounts = events.reduce((acc: Record<string, number>, e) => {
        acc[e.attempt_id] = (acc[e.attempt_id] || 0) + 1;
        return acc;
      }, {});
    }
  }

  const results = (attempts || []).map((a) => {
    const part = (Array.isArray(a.participants) ? a.participants[0] : a.participants) as any;
    let section = 'A';
    if (part?.roll_number && ['A', 'B', 'C', 'D'].includes(String(part.roll_number).toUpperCase())) {
      section = String(part.roll_number).toUpperCase();
    } else if (part?.college) {
      const m = String(part.college).match(/Section\s*([A-D])/i);
      if (m) section = m[1].toUpperCase();
    }

    const totalMarks = Number(a.total_marks) > 0 ? Number(a.total_marks) : fallbackTotalMarks || 100;
    const score = Number(a.score || 0);
    const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0;
    const timeTakenSeconds =
      a.started_at && a.submitted_at
        ? Math.max(0, Math.round((new Date(a.submitted_at).getTime() - new Date(a.started_at).getTime()) / 1000))
        : null;

    return {
      ...a,
      section,
      total_marks: totalMarks,
      percentage,
      time_taken_seconds: timeTakenSeconds,
      violations: violationCounts[a.id] || 0,
    };
  });

  // Sort by score DESC, then time taken ASC
  results.sort((a, b) => {
    if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
    const aT = a.time_taken_seconds ?? 999999;
    const bT = b.time_taken_seconds ?? 999999;
    return aT - bT;
  });

  return NextResponse.json({ round, results });
}
