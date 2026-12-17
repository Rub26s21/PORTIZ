import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthError } from '@/lib/auth-helpers';
import { supabaseAdmin } from '@/lib/supabase/server';

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {

    const body = await req.json().catch(() => ({}));
    const { wipeQuestions = false, wipeRounds = false } = body;

    const deletionReport: Record<string, number | string> = {};

    // 1. Delete Proctor Events
    try {
      const { data } = await supabaseAdmin
        .from('proctor_events')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .select('id');
      deletionReport.proctor_events = data?.length ?? 0;
    } catch (e: any) {
      console.warn('proctor_events deletion:', e?.message);
    }

    // 2. Delete Student Responses
    try {
      const { data } = await supabaseAdmin
        .from('responses')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .select('id');
      deletionReport.responses = data?.length ?? 0;
    } catch (e: any) {
      console.warn('responses deletion:', e?.message);
    }

    // 3. Delete Exam Attempts
    try {
      const { data } = await supabaseAdmin
        .from('attempts')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .select('id');
      deletionReport.attempts = data?.length ?? 0;
    } catch (e: any) {
      console.warn('attempts deletion:', e?.message);
    }

    // 4. Delete Round Eligibility promotions
    try {
      const { data } = await supabaseAdmin
        .from('round_eligibility')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .select('id');
      deletionReport.round_eligibility = data?.length ?? 0;
    } catch (e: any) {
      console.warn('round_eligibility deletion:', e?.message);
    }

    // 5. Delete Participants Table Records
    try {
      const { data } = await supabaseAdmin
        .from('participants')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .select('id');
      deletionReport.participants = data?.length ?? 0;
    } catch (e: any) {
      console.warn('participants deletion:', e?.message);
    }

    // 6. Delete Participant Profiles (Preserve Admins!)
    try {
      const { data } = await supabaseAdmin
        .from('profiles')
        .delete()
        .eq('role', 'participant')
        .select('id');
      deletionReport.participant_profiles = data?.length ?? 0;
    } catch (e: any) {
      console.warn('participant profiles deletion:', e?.message);
    }

    // 7. Optional Question Bank Wipe (if admin requested)
    if (wipeQuestions) {
      try {
        const { data } = await supabaseAdmin
          .from('questions')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000')
          .select('id');
        deletionReport.questions = data?.length ?? 0;
      } catch (e: any) {
        console.warn('questions deletion:', e?.message);
      }
    }

    // 8. Optional Rounds Reset (if admin requested)
    if (wipeRounds) {
      try {
        const { data } = await supabaseAdmin
          .from('rounds')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000')
          .select('id');
        deletionReport.rounds = data?.length ?? 0;
      } catch (e: any) {
        console.warn('rounds deletion:', e?.message);
      }
    }

    // Call RPC if created in DB
    try {
      await supabaseAdmin.rpc('admin_full_reset');
    } catch {}

    return NextResponse.json({
      success: true,
      message: 'Competition data successfully wiped and reset to zero.',
      report: deletionReport,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error during database reset' }, { status: 500 });
  }
}
