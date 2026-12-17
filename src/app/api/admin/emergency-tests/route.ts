import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthError } from '@/lib/auth-helpers';
import { supabaseAdmin } from '@/lib/supabase/server';
import { formatImageUrl } from '@/lib/utils';
import {
  syncScheduledRounds,
  finalizeInProgressAttemptsForRound,
} from '@/lib/round-scheduler';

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

function buildEmergencyDescription(subject: string, section: string, cleanNotes: string): string {
  return [
    EMERGENCY_MARKER,
    `[SUBJECT:${subject}]`,
    `[SECTION:${section}]`,
    cleanNotes,
  ]
    .filter(Boolean)
    .join(' ');
}

// ── GET: Sync schedules & list all Emergency Tests with full metadata & stats ──
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    // Enforce scheduled start_time / end_time automatically on every fetch
    await syncScheduledRounds();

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
    const attemptStats: Record<
      string,
      {
        total: number;
        submitted: number;
        inProgress: number;
        disqualified: number;
        scores: number[];
      }
    > = {};

    if (roundIds.length > 0) {
      const { data: attempts } = await supabaseAdmin
        .from('attempts')
        .select('round_id, status, disqualified, score')
        .in('round_id', roundIds);

      (attempts || []).forEach((a) => {
        if (!attemptStats[a.round_id]) {
          attemptStats[a.round_id] = {
            total: 0,
            submitted: 0,
            inProgress: 0,
            disqualified: 0,
            scores: [],
          };
        }
        attemptStats[a.round_id].total += 1;
        if (a.disqualified || a.status === 'disqualified') {
          attemptStats[a.round_id].disqualified += 1;
        } else if (a.status === 'submitted') {
          attemptStats[a.round_id].submitted += 1;
          attemptStats[a.round_id].scores.push(Number(a.score || 0));
        } else if (a.status === 'in_progress') {
          attemptStats[a.round_id].inProgress += 1;
        }
      });
    }

    const formatted = emergencyRounds.map((r) => {
      const meta = extractEmergencyMeta(r.description);
      const qCount = (r.questions as any)?.[0]?.count ?? 0;
      const stats = attemptStats[r.id] || {
        total: 0,
        submitted: 0,
        inProgress: 0,
        disqualified: 0,
        scores: [],
      };
      const avgScore =
        stats.scores.length > 0
          ? Math.round((stats.scores.reduce((a, b) => a + b, 0) / stats.scores.length) * 10) / 10
          : 0;
      const highestScore = stats.scores.length > 0 ? Math.max(...stats.scores) : 0;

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
        show_leaderboard: r.show_leaderboard,
        randomize_questions: r.randomize_questions,
        randomize_options: r.randomize_options,
        created_at: r.created_at,
        question_count: qCount,
        attempts_total: stats.total,
        submitted_count: stats.submitted,
        in_progress_count: stats.inProgress,
        disqualified_count: stats.disqualified,
        avg_score: avgScore,
        highest_score: highestScore,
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
      end_time = null,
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

    let finalTitle = baseTitle;
    if (
      ['A', 'B', 'C', 'D'].includes(cleanSection) &&
      !finalTitle.toUpperCase().includes(`SECTION ${cleanSection}`)
    ) {
      finalTitle = `${finalTitle} — Section ${cleanSection}`;
    }

    const { data: maxRoundRow } = await supabaseAdmin
      .from('rounds')
      .select('round_number')
      .order('round_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextRoundNumber = Math.max(1001, (maxRoundRow?.round_number || 1000) + 1);

    const now = new Date();
    const durationNum = Math.max(1, Number(duration_minutes) || 45);

    let startIso: string | null = null;
    let endIso: string | null = null;

    if (activate_now) {
      startIso = now.toISOString();
      const parsedEnd = end_time ? new Date(end_time) : null;
      if (parsedEnd && !isNaN(parsedEnd.getTime()) && parsedEnd.getTime() > now.getTime()) {
        endIso = parsedEnd.toISOString();
      } else {
        endIso = new Date(now.getTime() + durationNum * 60 * 1000).toISOString();
      }
    } else {
      const parsedStart = start_time ? new Date(start_time) : null;
      const parsedEnd = end_time ? new Date(end_time) : null;
      startIso = parsedStart && !isNaN(parsedStart.getTime()) ? parsedStart.toISOString() : null;

      if (parsedEnd && !isNaN(parsedEnd.getTime())) {
        if (startIso && parsedEnd.getTime() <= new Date(startIso).getTime()) {
          return NextResponse.json(
            { error: 'Scheduled End Time must be later than Scheduled Start Time.' },
            { status: 400 }
          );
        }
        endIso = parsedEnd.toISOString();
      } else if (startIso) {
        endIso = new Date(new Date(startIso).getTime() + durationNum * 60 * 1000).toISOString();
      }
    }

    // If activating immediately, pause currently live rounds so students route cleanly here
    if (activate_now) {
      await supabaseAdmin
        .from('rounds')
        .update({ status: 'draft' })
        .eq('status', 'live');
    }

    const metadataDescription = buildEmergencyDescription(
      cleanSubject,
      cleanSection,
      notes ? String(notes).trim() : `Emergency ${cleanSubject} Assessment (${questions.length} Questions)`
    );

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

    // Ensure subject exists in subjects table (best-effort)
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
      // non-fatal
    }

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
      } else if (
        typeof correctAnswer === 'string' &&
        !isNaN(Number(correctAnswer)) &&
        (q.question_type || 'mcq') === 'mcq'
      ) {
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
        image_alt: formattedImage ? q.image_alt || `Question Figure ${idx + 1}` : null,
        category: q.category || qSub,
        difficulty: q.difficulty || 'medium',
        explanation: q.explanation || null,
        order_index: idx + 1,
      };
    });

    const CHUNK_SIZE = 100;
    let insertedCount = 0;

    for (let i = 0; i < formattedQuestions.length; i += CHUNK_SIZE) {
      const chunk = formattedQuestions.slice(i, i + CHUNK_SIZE);
      const { data: inserted, error: qErr } = await supabaseAdmin
        .from('questions')
        .insert(chunk)
        .select('id');

      if (qErr) {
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
          : startIso
          ? `Emergency Test "${finalTitle}" scheduled (${insertedCount} questions). Will auto-start & auto-end on schedule, or you can Start Now anytime.`
          : `Emergency Test "${finalTitle}" created with ${insertedCount} questions (Draft — ready to activate anytime).`,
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

// ── PUT: Manual Start (even early), Pause, Extend, Close & Grade, or Edit Metadata/Schedule ──
export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (isAuthError(auth)) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json();
    const {
      round_id,
      action,
      duration_minutes,
      start_time,
      end_time,
      title,
      subject_name,
      target_section,
      randomize_questions,
      randomize_options,
      show_results,
      extra_minutes,
    } = body;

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
    const nowIso = now.toISOString();

    if (action === 'activate') {
      await supabaseAdmin
        .from('rounds')
        .update({ status: 'draft', start_time: null })
        .eq('status', 'live')
        .neq('id', round_id);

      const dur = Number(duration_minutes || existingRound.duration_minutes || 45);
      // Preserve explicit future end_time if valid, otherwise compute now + duration
      let endIso = new Date(now.getTime() + dur * 60 * 1000).toISOString();
      if (end_time) {
        const customEnd = new Date(end_time);
        if (!isNaN(customEnd.getTime()) && customEnd.getTime() > now.getTime()) {
          endIso = customEnd.toISOString();
        }
      } else if (existingRound.end_time) {
        const prevEnd = new Date(existingRound.end_time);
        if (!isNaN(prevEnd.getTime()) && prevEnd.getTime() > now.getTime()) {
          endIso = prevEnd.toISOString();
        }
      }

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({
          status: 'live',
          started_at: nowIso,
          start_time: nowIso,
          end_time: endIso,
          ended_at: null,
        })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `"${existingRound.title}" is now LIVE! Auto-ends at ${new Date(endIso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST (or end manually anytime).`,
      });
    }

    if (action === 'deactivate') {
      // Clear start_time so auto-scheduler won't re-activate a manually paused round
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
        message: `"${existingRound.title}" paused (Draft mode).`,
      });
    }

    if (action === 'extend_end') {
      const addMins = Math.max(1, Number(extra_minutes || 15));
      const baseEnd = existingRound.end_time
        ? Math.max(now.getTime(), new Date(existingRound.end_time).getTime())
        : now.getTime();
      const newEndIso = new Date(baseEnd + addMins * 60 * 1000).toISOString();
      const newDuration = Number(existingRound.duration_minutes || 45) + addMins;

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({
          end_time: newEndIso,
          duration_minutes: newDuration,
        })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `Extended end time by +${addMins} minutes.`,
      });
    }

    if (action === 'complete') {
      await finalizeInProgressAttemptsForRound(round_id, nowIso);

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('rounds')
        .update({
          status: 'closed',
          ended_at: nowIso,
          end_time: nowIso,
        })
        .eq('id', round_id)
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      return NextResponse.json({
        success: true,
        round: updated,
        message: `"${existingRound.title}" ended, graded, and finalized.`,
      });
    }

    if (action === 'update_duration' && duration_minutes) {
      const dur = Math.max(1, Number(duration_minutes));
      const patch: Record<string, any> = { duration_minutes: dur };
      if (existingRound.status === 'live' && existingRound.started_at) {
        patch.end_time = new Date(
          new Date(existingRound.started_at).getTime() + dur * 60 * 1000
        ).toISOString();
      } else if (existingRound.start_time) {
        patch.end_time = new Date(
          new Date(existingRound.start_time).getTime() + dur * 60 * 1000
        ).toISOString();
      }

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
        message: `Duration updated to ${dur} minutes.`,
      });
    }

    if (action === 'update_schedule') {
      const patch: Record<string, any> = {};
      if (title !== undefined && String(title).trim()) patch.title = String(title).trim();
      if (duration_minutes !== undefined) patch.duration_minutes = Math.max(1, Number(duration_minutes));
      if (randomize_questions !== undefined) patch.randomize_questions = Boolean(randomize_questions);
      if (randomize_options !== undefined) patch.randomize_options = Boolean(randomize_options);
      if (show_results !== undefined) patch.show_results = Boolean(show_results);

      if (start_time !== undefined) {
        patch.start_time = start_time ? new Date(start_time).toISOString() : null;
      }
      if (end_time !== undefined) {
        patch.end_time = end_time ? new Date(end_time).toISOString() : null;
      }

      const effectiveStart = patch.start_time !== undefined ? patch.start_time : existingRound.start_time;
      const effectiveEnd = patch.end_time !== undefined ? patch.end_time : existingRound.end_time;
      if (effectiveStart && effectiveEnd && new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
        return NextResponse.json(
          { error: 'End Time must be later than Start Time.' },
          { status: 400 }
        );
      }

      if (subject_name !== undefined || target_section !== undefined) {
        const meta = extractEmergencyMeta(existingRound.description);
        const newSub = subject_name ? String(subject_name).trim() : meta.subject || 'General ECE';
        const newSec = target_section ? String(target_section).trim().toUpperCase() : meta.targetSection;
        patch.description = buildEmergencyDescription(newSub, newSec, meta.cleanDescription);
      }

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
        message: 'Emergency Test schedule & metadata updated.',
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
