import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthError } from '@/lib/auth-helpers';
import { supabaseAdmin } from '@/lib/supabase/server';
import { formatImageUrl } from '@/lib/utils';
import { evaluateAnswerDetailed } from '@/lib/answer-evaluator';

const EMERGENCY_MARKER = '[EMERGENCY_TEST]';

function extractEmergencyMeta(description?: string | null): {
  isEmergency: boolean;
  subject: string | null;
  targetSection: string;
  cleanDescription: string;
} {
  const desc = description || '';
  const isEmergency = desc.includes(EMERGENCY_MARKER);
  const subMatch = desc.match(/\[SUBJECT:([^\]]+)\]/);
  const secMatch = desc.match(/\[SECTION:([^\]]+)\]/);
  const cleanDescription = desc
    .replace(EMERGENCY_MARKER, '')
    .replace(/\[SUBJECT:[^\]]+\]/g, '')
    .replace(/\[SECTION:[^\]]+\]/g, '')
    .trim();

  return {
    isEmergency,
    subject: subMatch ? subMatch[1].trim() : null,
    targetSection: secMatch ? secMatch[1].trim().toUpperCase() : 'ALL',
    cleanDescription,
  };
}

// ── GET: List all Emergency Tests with live counts & results metadata ──
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { data: rounds, error } = await supabaseAdmin
      .from('rounds')
      .select('*, questions(count)')
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const emergencyRounds = (rounds || []).filter((r) => {
      const desc = r.description || '';
      const title = (r.title || '').toLowerCase();
      return desc.includes(EMERGENCY_MARKER) || title.startsWith('emergency test');
    });

    const roundIds = emergencyRounds.map((r) => r.id);
    const attemptStats: Record<string, { total: number; submitted: number; inProgress: number; disqualified: number }> = {};

    if (roundIds.length > 0) {
      const { data: attempts } = await supabaseAdmin
        .from('attempts')
        .select('round_id, status, disqualified')
        .in('round_id', roundIds);

      (attempts || []).forEach((a) => {
        if (!attemptStats[a.round_id]) {
          attemptStats[a.round_id] = { total: 0, submitted: 0, inProgress: 0, disqualified: 0 };
        }
        attemptStats[a.round_id].total += 1;
        if (a.disqualified || a.status === 'disqualified') {
          attemptStats[a.round_id].disqualified += 1;
        } else if (a.status === 'submitted') {
          attemptStats[a.round_id].submitted += 1;
        } else if (a.status === 'in_progress') {
          attemptStats[a.round_id].inProgress += 1;
        }
      });
    }

    const formatted = emergencyRounds.map((r) => {
      const meta = extractEmergencyMeta(r.description);
      const qCount = (r.questions as any)?.[0]?.count ?? 0;
      const stats = attemptStats[r.id] || { total: 0, submitted: 0, inProgress: 0, disqualified: 0 };

      return {
        id: r.id,
        round_number: r.round_number,
        title: r.title,
        description: meta.cleanDescription,
        subject_name: meta.subject || 'General ECE',
        target_section: meta.targetSection,
        duration_minutes: r.duration_minutes,
        status: r.status,
        start_time: r.start_time,
        end_time: r.end_time,
        started_at: r.started_at,
        ended_at: r.ended_at,
        show_results: r.show_results,
        randomize_questions: r.randomize_questions,
        randomize_options: r.randomize_options,
        created_at: r.created_at,
        question_count: qCount,
        attempts_total: stats.total,
        submitted_count: stats.submitted,
        in_progress_count: stats.inProgress,
        disqualified_count: stats.disqualified,
      };
    });

    return NextResponse.json({
      success: true,
      emergency_tests: formatted,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}

// ── POST: Create an Emergency Test round + upload its questions directly (no 100-slot cap) ──
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json();
    const {
      title,
      subject_name = 'Custom Subject',
      target_section = 'ALL',
      duration_minutes = 45,
      start_time = null,
      activate_now = false,
      randomize_questions = true,
      randomize_options = true,
      show_results = true,
      notes = '',
      questions,
    } = body;

    if (!Array.isArray(questions) || questions.length === 0) {
      return NextResponse.json(
        { error: 'Please upload an Excel/CSV file containing questions for this Emergency Test.' },
        { status: 400 }
      );
    }

    const cleanSection = String(target_section || 'ALL').trim().toUpperCase();
    const cleanSubject = String(subject_name || 'Custom Subject').trim();
    const baseTitle = String(title || `Emergency Test — ${cleanSubject}`).trim();

    // Ensure section routing works cleanly if restricted to one section (A/B/C/D)
    let finalTitle = baseTitle;
    if (['A', 'B', 'C', 'D'].includes(cleanSection) && !finalTitle.toUpperCase().includes(`SECTION ${cleanSection}`)) {
      finalTitle = `${finalTitle} — Section ${cleanSection}`;
    }

    // Pick next available round_number >= 1001 so it never collides with Demo (0) or Scheduled Tests (1..128)
    const { data: maxRoundRow } = await supabaseAdmin
      .from('rounds')
      .select('round_number')
      .order('round_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextRoundNumber = Math.max(1001, (maxRoundRow?.round_number || 1000) + 1);

    const now = new Date();
    const durationNum = Math.max(1, Number(duration_minutes) || 45);
    const startIso = activate_now
      ? now.toISOString()
      : start_time
      ? new Date(start_time).toISOString()
      : null;
    const endIso = activate_now
      ? new Date(now.getTime() + durationNum * 60 * 1000).toISOString()
      : null;

    // If activating immediately, deactivate any currently live rounds so students route straight here
    if (activate_now) {
      await supabaseAdmin
        .from('rounds')
        .update({ status: 'draft' })
        .eq('status', 'live');
    }

    const metadataDescription = [
      EMERGENCY_MARKER,
      `[SUBJECT:${cleanSubject}]`,
      `[SECTION:${cleanSection}]`,
      notes ? String(notes).trim() : `Emergency ${cleanSubject} Assessment (${questions.length} Questions)`,
    ].join(' ');

    const { data: createdRound, error: roundErr } = await supabaseAdmin
      .from('rounds')
      .insert({
        round_number: nextRoundNumber,
        title: finalTitle,
        description: metadataDescription,
        duration_minutes: durationNum,
        start_time: startIso,
        end_time: endIso,
        started_at: activate_now ? now.toISOString() : null,
        status: activate_now ? 'live' : 'draft',
        requires_promotion: false,
        randomize_questions: Boolean(randomize_questions),
        randomize_options: Boolean(randomize_options),
        negative_marking: false,
        negative_marks_per_wrong: 0,
        show_results: Boolean(show_results),
        show_leaderboard: true,
        equal_subject_distribution: false,
        questions_per_subject: questions.length,
      })
      .select()
      .single();

    if (roundErr || !createdRound) {
      return NextResponse.json(
        { error: roundErr?.message || 'Failed to create Emergency Test round' },
        { status: 500 }
      );
    }

    // Ensure subject exists in subjects table (best-effort, non-blocking)
    let resolvedSubjectId: string | null = null;
    try {
      const { data: existingSub } = await supabaseAdmin
        .from('subjects')
        .select('id')
        .ilike('name', cleanSubject)
        .maybeSingle();

      if (existingSub) {
        resolvedSubjectId = existingSub.id;
      } else {
        const initials = cleanSubject
          .split(/\s+/)
          .map((w) => w[0]?.toUpperCase() || '')
          .slice(0, 3)
          .join('');
        const code = `${initials.length >= 2 ? initials : 'EMG'}${Math.floor(400 + Math.random() * 500)}`;
        const { data: newSub } = await supabaseAdmin
          .from('subjects')
          .insert({
            name: cleanSubject,
            code,
            description: `Emergency / Custom Subject: ${cleanSubject}`,
          })
          .select('id')
          .maybeSingle();
        if (newSub) resolvedSubjectId = newSub.id;
      }
    } catch {
      // Non-fatal if subjects insert conflicts
    }

    // Format questions directly for THIS round only (zero 100-slot cap)
    const formattedQuestions = questions.map((q: any, idx: number) => {
      const rawImage =
        q.image_url ||
        q['Image Link / Drive URL'] ||
        q['Image Link'] ||
        q['Drive Link'] ||
        q['Image URL'] ||
        q['Figure'] ||
        null;

      const formattedImage = rawImage ? formatImageUrl(String(rawImage)) : null;

      let correctAnswer = q.correct_answer;
      if (typeof correctAnswer === 'number') {
        correctAnswer = { type: q.question_type || 'mcq', value: correctAnswer };
      } else if (typeof correctAnswer === 'string' && !isNaN(Number(correctAnswer)) && (q.question_type || 'mcq') === 'mcq') {
        correctAnswer = { type: 'mcq', value: Number(correctAnswer) };
      } else if (!correctAnswer || typeof correctAnswer !== 'object') {
        correctAnswer = { type: q.question_type || 'mcq', value: correctAnswer ?? 0 };
      }

      const qSub = String(q.subject_name || cleanSubject).trim();

      return {
        round_id: createdRound.id,
        subject_id: resolvedSubjectId,
        subject_name: qSub,
        question_type: q.question_type || 'mcq',
        question_text: String(q.question_text || '').trim(),
        options: Array.isArray(q.options) ? q.options : [],
        correct_answer: correctAnswer,
        marks: Number(q.marks) || 2,
        negative_marks: 0,
        image_url: formattedImage,
        image_alt: formattedImage ? (q.image_alt || `Question Figure ${idx + 1}`) : null,
        category: q.category || qSub,
        difficulty: q.difficulty || 'medium',
        explanation: q.explanation || null,
        order_index: idx + 1,
      };
    });

    // Insert in chunks of 100
    const CHUNK_SIZE = 100;
    let insertedCount = 0;

    for (let i = 0; i < formattedQuestions.length; i += CHUNK_SIZE) {
      const chunk = formattedQuestions.slice(i, i + CHUNK_SIZE);
      const { data: inserted, error: qErr } = await supabaseAdmin
        .from('questions')
        .insert(chunk)
        .select('id');

      if (qErr) {
        // Roll back the created round so no empty orphan round remains
        await supabaseAdmin.from('rounds').delete().eq('id', createdRound.id);
        return NextResponse.json(
          { error: `Failed to upload questions: ${qErr.message}` },
          { status: 500 }
        );
      }
      insertedCount += inserted?.length || 0;
    }

    return NextResponse.json(
      {
        success: true,
        round: createdRound,
        inserted_count: insertedCount,
        message: activate_now
          ? `Emergency Test "${finalTitle}" created with ${insertedCount} questions and is now LIVE!`
          : `Emergency Test "${finalTitle}" created with ${insertedCount} questions (saved as Draft — ready to activate anytime).`,
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Server error creating Emergency Test' },
      { status: 500 }
    );
  }
}

// ── PUT: Activate / Deactivate / Complete / Edit an Emergency Test ──
export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json();
    const { round_id, action, duration_minutes, start_time, title } = body;

    if (!round_id || !action) {
      return NextResponse.json({ error: 'round_id and action are required' }, { status: 400 });
    }

    const { data: existingRound, error: fetchErr } = await supabaseAdmin
      .from('rounds')
      .select('*')
      .eq('id', round_id)
      .maybeSingle();

    if (fetchErr || !existingRound) {
      return NextResponse.json({ error: 'Emergency Test not found' }, { status: 404 });
    }

    const now = new Date();

    if (action === 'activate') {
      // Deactivate other live rounds so students are routed cleanly to this Emergency Test
      await supabaseAdmin
        .from('rounds')
        .update({ status: 'draft' })
        .eq('status', 'live')
        .neq('id', round_id);

      const dur = Number(duration_minutes || existingRound.duration_minutes || 45);
      const endIso = new Date(now.getTime() + dur * 60 * 1000).toISOString();

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({
          status: 'live',
          started_at: now.toISOString(),
          start_time: now.toISOString(),
          end_time: endIso,
        })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `"${existingRound.title}" is now LIVE! Students can enter and take the test.`,
      });
    }

    if (action === 'deactivate') {
      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({ status: 'draft', start_time: null })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `"${existingRound.title}" deactivated (paused in Draft mode).`,
      });
    }

    if (action === 'complete') {
      // Grade and auto-submit any in-progress attempts before closing
      const { data: inProgressAttempts } = await supabaseAdmin
        .from('attempts')
        .select('id, question_order')
        .eq('round_id', round_id)
        .eq('status', 'in_progress');

      if (inProgressAttempts && inProgressAttempts.length > 0) {
        const { data: roundQuestions } = await supabaseAdmin
          .from('questions')
          .select('id, question_type, options, correct_answer, marks')
          .eq('round_id', round_id);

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

          const qIds: string[] = Array.isArray(att.question_order) && att.question_order.length > 0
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
              submitted_at: now.toISOString(),
              score: Math.max(0, Math.round(score * 100) / 100),
              total_marks: totalMarks,
            })
            .eq('id', att.id);
        }
      }

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({
          status: 'closed',
          ended_at: now.toISOString(),
        })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `"${existingRound.title}" closed and finalized. Results are ready for download.`,
      });
    }

    if (action === 'update_duration' && duration_minutes) {
      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({ duration_minutes: Math.max(1, Number(duration_minutes)) })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `Duration updated to ${duration_minutes} minutes.`,
      });
    }

    if (action === 'update_schedule') {
      const patch: Record<string, any> = {};
      if (title !== undefined && String(title).trim()) patch.title = String(title).trim();
      if (duration_minutes !== undefined) patch.duration_minutes = Math.max(1, Number(duration_minutes));
      if (start_time !== undefined) patch.start_time = start_time ? new Date(start_time).toISOString() : null;

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update(patch)
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: 'Emergency Test schedule updated.',
      });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}

// ── DELETE: Remove an Emergency Test ──
export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const roundId = req.nextUrl.searchParams.get('roundId');
    if (!roundId) {
      return NextResponse.json({ error: 'roundId is required' }, { status: 400 });
    }

    const { error } = await supabaseAdmin.from('rounds').delete().eq('id', roundId);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'Emergency Test deleted.' });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}
