import { NextRequest, NextResponse } from 'next/server';
import { requireParticipant, isAuthError } from '@/lib/auth-helpers';
import { supabaseAdmin } from '@/lib/supabase/server';
import { syncScheduledRounds } from '@/lib/round-scheduler';

function enrichRoundMeta(round: any) {
  const desc = String(round.description || '');
  const title = String(round.title || '');
  const subMatch = desc.match(/\[SUBJECT:([^\]]+)\]/);
  const secMatch = desc.match(/\[SECTION:([^\]]+)\]/);
  const isEmergency = desc.includes('[EMERGENCY_TEST]') || title.toLowerCase().startsWith('emergency test');
  const qCount = (round.questions as any)?.[0]?.count ?? 0;

  return {
    ...round,
    question_count: qCount,
    subject_name: subMatch ? subMatch[1].trim() : null,
    target_section: secMatch ? secMatch[1].trim().toUpperCase() : null,
    is_emergency: isEmergency,
  };
}

export async function GET(req: NextRequest) {
  // Enforce scheduled start_time / end_time transitions before listing active rounds
  await syncScheduledRounds();

  const nowIso = new Date().toISOString();

  // 1. Get all active/published/live/closed rounds with real question count
  const { data: rounds, error: roundsError } = await supabaseAdmin
    .from('rounds')
    .select('*, questions(count)')
    .in('status', ['published', 'live', 'closed', 'active', 'ongoing'])
    .order('round_number', { ascending: true });

  if (roundsError) {
    return NextResponse.json({ error: roundsError.message }, { status: 500 });
  }

  // Also fetch upcoming scheduled rounds (draft/scheduled with start_time in the future)
  const { data: upcomingRaw } = await supabaseAdmin
    .from('rounds')
    .select('id, round_number, title, description, duration_minutes, start_time, end_time, status, questions(count)')
    .in('status', ['draft', 'scheduled'])
    .not('start_time', 'is', null)
    .gt('start_time', nowIso)
    .order('start_time', { ascending: true })
    .limit(5);

  const enrichedRounds = (rounds || []).map(enrichRoundMeta);
  const upcomingRounds = (upcomingRaw || []).map(enrichRoundMeta);

  // 2. Check if user is logged in via legacy auth (optional)
  const auth = await requireParticipant(req);
  if (isAuthError(auth)) {
    const publicRounds = enrichedRounds.map((round) => ({
      ...round,
      is_eligible: true,
      has_attempted: false,
      attempt_status: null,
    }));
    return NextResponse.json({ rounds: publicRounds, upcoming_rounds: upcomingRounds });
  }

  // 3. Authenticated participant: Get eligibility and past attempts
  const { data: eligibility } = await supabaseAdmin
    .from('round_eligibility')
    .select('round_id')
    .eq('user_id', auth.user.id);

  const eligibleRoundIds = new Set(eligibility?.map((e) => e.round_id) || []);

  const { data: attempts } = await supabaseAdmin
    .from('attempts')
    .select('round_id, status')
    .eq('user_id', auth.user.id);

  const attemptMap = new Map(attempts?.map((a) => [a.round_id, a.status]) || []);

  const participantRounds = enrichedRounds.map((round) => ({
    ...round,
    is_eligible: !round.requires_promotion || eligibleRoundIds.has(round.id),
    has_attempted: attemptMap.has(round.id),
    attempt_status: attemptMap.get(round.id) || null,
  }));

  return NextResponse.json({ rounds: participantRounds, upcoming_rounds: upcomingRounds });
}
