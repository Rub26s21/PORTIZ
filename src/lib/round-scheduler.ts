import { supabaseAdmin } from '@/lib/supabase/server';
import { evaluateAnswerDetailed } from '@/lib/answer-evaluator';

/**
 * Grade and close all in-progress attempts for a round before marking it closed.
 */
export async function finalizeInProgressAttemptsForRound(roundId: string, endedAtIso: string) {
  const { data: inProgressAttempts } = await supabaseAdmin
    .from('attempts')
    .select('id, question_order')
    .eq('round_id', roundId)
    .eq('status', 'in_progress');

  if (!inProgressAttempts || inProgressAttempts.length === 0) {
    return 0;
  }

  const { data: roundQuestions } = await supabaseAdmin
    .from('questions')
    .select('id, question_type, options, correct_answer, marks')
    .eq('round_id', roundId);

  const qMap = new Map<string, any>();
  (roundQuestions || []).forEach((q) => qMap.set(q.id, q));

  for (const att of inProgressAttempts) {
    const { data: responses } = await supabaseAdmin
      .from('responses')
      .select('question_id, selected')
      .eq('attempt_id', att.id);

    const respMap = new Map<string, string>();
    (responses || []).forEach((r) => {
      if (r.selected !== null && r.selected !== undefined) {
        respMap.set(r.question_id, String(r.selected));
      }
    });

    const qIds: string[] =
      Array.isArray(att.question_order) && att.question_order.length > 0
        ? att.question_order
        : (roundQuestions || []).map((q) => q.id);

    let score = 0;
    let totalMarks = 0;

    for (const qId of qIds) {
      const q = qMap.get(qId);
      if (!q) continue;
      const maxM = Number(q.marks || 2);
      totalMarks += maxM;

      const userSel = respMap.get(qId);
      if (userSel !== undefined && userSel.trim() !== '') {
        const evalRes = evaluateAnswerDetailed(q, userSel);
        const awarded = evalRes.isCorrect ? maxM : 0;
        score += awarded;

        await supabaseAdmin
          .from('responses')
          .update({ is_correct: evalRes.isCorrect, marks_awarded: awarded })
          .eq('attempt_id', att.id)
          .eq('question_id', qId);
      }
    }

    await supabaseAdmin
      .from('attempts')
      .update({
        status: 'submitted',
        submitted_at: endedAtIso,
        score: Math.max(0, Math.round(score * 100) / 100),
        total_marks: totalMarks,
      })
      .eq('id', att.id);
  }

  return inProgressAttempts.length;
}

/**
 * Real-time schedule synchronizer:
 * 1. Auto-starts any draft/scheduled round whose start_time has arrived (and end_time hasn't passed).
 * 2. Auto-closes any live round whose end_time has passed, grading remaining in-progress attempts.
 */
export async function syncScheduledRounds(): Promise<{
  autoStartedIds: string[];
  autoClosedIds: string[];
}> {
  const now = new Date();
  const nowIso = now.toISOString();
  const autoStartedIds: string[] = [];
  const autoClosedIds: string[] = [];

  try {
    // 1. Check draft/scheduled rounds with an explicit start_time <= now
    const { data: dueToStart } = await supabaseAdmin
      .from('rounds')
      .select('id, start_time, end_time, duration_minutes, started_at')
      .in('status', ['draft', 'scheduled'])
      .not('start_time', 'is', null)
      .lte('start_time', nowIso);

    if (dueToStart && dueToStart.length > 0) {
      for (const r of dueToStart) {
        const endMs = r.end_time ? new Date(r.end_time).getTime() : null;
        if (endMs !== null && !isNaN(endMs) && endMs <= now.getTime()) {
          // Scheduled window already elapsed without ever starting -> close cleanly
          await supabaseAdmin
            .from('rounds')
            .update({ status: 'closed', ended_at: nowIso })
            .eq('id', r.id);
          autoClosedIds.push(r.id);
        } else {
          // Enforce single active test: deactivate any other live rounds before starting this one
          await supabaseAdmin
            .from('rounds')
            .update({ status: 'draft', start_time: null })
            .eq('status', 'live')
            .neq('id', r.id);

          // Start window arrived -> transition to live
          const computedEnd =
            r.end_time ||
            new Date(now.getTime() + (Number(r.duration_minutes) || 45) * 60 * 1000).toISOString();

          await supabaseAdmin
            .from('rounds')
            .update({
              status: 'live',
              started_at: r.started_at || nowIso,
              end_time: computedEnd,
            })
            .eq('id', r.id);
          autoStartedIds.push(r.id);
        }
      }
    }

    // 2. Check live rounds whose explicit end_time <= now
    const { data: dueToEnd } = await supabaseAdmin
      .from('rounds')
      .select('id, end_time')
      .eq('status', 'live')
      .not('end_time', 'is', null)
      .lte('end_time', nowIso);

    if (dueToEnd && dueToEnd.length > 0) {
      for (const r of dueToEnd) {
        await finalizeInProgressAttemptsForRound(r.id, nowIso);
        await supabaseAdmin
          .from('rounds')
          .update({
            status: 'closed',
            ended_at: nowIso,
          })
          .eq('id', r.id);
        autoClosedIds.push(r.id);
      }
    }
  } catch (err) {
    console.error('syncScheduledRounds error:', err);
  }

  return { autoStartedIds, autoClosedIds };
}

