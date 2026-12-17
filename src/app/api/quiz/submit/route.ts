import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { evaluateAnswerDetailed } from '@/lib/answer-evaluator';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { attempt_id } = body;

    if (!attempt_id) {
      return NextResponse.json({ error: 'Missing attempt_id' }, { status: 400 });
    }

    // 1. Fetch attempt details + round config
    const { data: attempt, error: attErr } = await supabaseAdmin
      .from('attempts')
      .select('id, round_id, status, participant_id, question_order, started_at')
      .eq('id', attempt_id)
      .maybeSingle();

    if (attErr || !attempt) {
      return NextResponse.json({ error: 'Attempt not found' }, { status: 404 });
    }

    if (attempt.status === 'submitted') {
      return NextResponse.json({ error: 'Attempt already submitted' }, { status: 400 });
    }

    const { data: round } = await supabaseAdmin
      .from('rounds')
      .select('id, duration_minutes, negative_marking, negative_marks_per_wrong')
      .eq('id', attempt.round_id)
      .maybeSingle();

    // 2. Fetch all questions for this round
    const { data: questions } = await supabaseAdmin
      .from('questions')
      .select('id, question_type, options, correct_answer, marks, negative_marks')
      .eq('round_id', attempt.round_id);

    const assignedIds = new Set<string>(attempt.question_order || []);
    const examQuestions = assignedIds.size > 0
      ? (questions || []).filter((q) => assignedIds.has(q.id))
      : (questions || []).slice(0, 50);

    // 3. Fetch all saved responses
    const { data: responses } = await supabaseAdmin
      .from('responses')
      .select('question_id, selected')
      .eq('attempt_id', attempt_id);

    const responseMap = new Map<string, string>();
    (responses || []).forEach((r) => {
      if (r.selected !== null && r.selected !== undefined) responseMap.set(r.question_id, String(r.selected));
    });

    let totalScore = 0;
    let totalPossibleMarks = 0;

    // 4. Calculate score on exam questions using 3-Stage Smart Engineering Evaluation
    for (const q of examQuestions) {
      const qMarks = Number(q.marks || 1);
      totalPossibleMarks += qMarks;
      const userSel = responseMap.get(q.id);
      if (userSel !== undefined && userSel !== null && userSel.trim() !== '') {
        const evalResult = evaluateAnswerDetailed(q, userSel);
        const awarded = evalResult.isCorrect ? qMarks : 0;
        if (evalResult.isCorrect) {
          totalScore += qMarks;
        }
        // Persist per-question grading so analytics & round closing are accurate
        await supabaseAdmin
          .from('responses')
          .update({
            is_correct: evalResult.isCorrect,
            marks_awarded: awarded,
          })
          .eq('attempt_id', attempt_id)
          .eq('question_id', q.id);
      }
    }

    // Final score cannot be negative
    totalScore = Math.max(0, Math.round(totalScore * 100) / 100);

    const isDisqualified = !!body.forceDisqualify;
    const disqReason = body.reason || (isDisqualified ? 'Anti-cheat violation' : null);

    // 5. Update attempt status & score
    const { error: updateErr } = await supabaseAdmin
      .from('attempts')
      .update({
        status: isDisqualified ? 'disqualified' : 'submitted',
        submitted_at: new Date().toISOString(),
        score: totalScore,
        total_marks: totalPossibleMarks,
        disqualified: isDisqualified,
        disqualification_reason: disqReason,
      })
      .eq('id', attempt_id);

    if (updateErr) {
      return NextResponse.json({ error: 'Failed to record final submission' }, { status: 500 });
    }

    // 6. Calculate Rank
    const { count: higherScores } = await supabaseAdmin
      .from('attempts')
      .select('*', { count: 'exact', head: true })
      .eq('round_id', attempt.round_id)
      .eq('status', 'submitted')
      .gt('score', totalScore);

    const rank = (higherScores || 0) + 1;

    return NextResponse.json({
      success: true,
      score: totalScore,
      rank: rank,
      total_questions: examQuestions.length,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}
