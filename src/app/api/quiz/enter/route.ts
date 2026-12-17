import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { MASTER_QUESTION_POOL } from '@/lib/question-seed';
import { checkRateLimit, getClientIp } from '@/lib/rate-limiter';
import { validateStudentSection } from '@/data/studentRoster';
import { syncScheduledRounds } from '@/lib/round-scheduler';

function shuffleArray<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function POST(req: NextRequest) {
  try {
    // 0. Rate Limiting: Max 10 attempts per minute per IP
    const clientIp = getClientIp(req);
    const rateLimit = checkRateLimit(`enter:${clientIp}`, 10, 60 * 1000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: `Too many attempts. Please wait ${rateLimit.retryAfterSeconds} seconds.` },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
      );
    }

    const body = await req.json();
    const { name, register_no, email, phone, round_id, section } = body;

    if (!name || !register_no || !email) {
      return NextResponse.json(
        { error: 'Missing required fields (name, register_no, email)' },
        { status: 400 }
      );
    }

    const regNoUpper = register_no.trim().toUpperCase();
    let studentSection = (section || '').trim().toUpperCase();

    // Ensure valid section 'A' | 'B' | 'C' | 'D' directly from input card selection
    if (!['A', 'B', 'C', 'D'].includes(studentSection)) {
      studentSection = 'A';
    }

    // Strict Official Roster Section Verification
    const rosterCheck = validateStudentSection(regNoUpper, studentSection);
    if (!rosterCheck.isValid) {
      return NextResponse.json(
        {
          error: rosterCheck.error || `Register number ${regNoUpper} cannot take the test under Section ${studentSection}.`,
          officialSection: rosterCheck.officialSection,
          regNo: regNoUpper,
        },
        { status: 403 }
      );
    }

    // Enforce scheduled start/end transitions in real time
    await syncScheduledRounds();

    // 1. Fetch active/live/published round
    let roundIdToUse = round_id;
    let targetRound: any = null;

    if (roundIdToUse) {
      const { data: round } = await supabaseAdmin
        .from('rounds')
        .select('id, status, title, description, randomize_questions, show_results')
        .eq('id', roundIdToUse)
        .maybeSingle();

      if (round && ['active', 'live', 'published', 'ongoing'].includes(round.status)) {
        // Cross-section mismatch check: If round is explicitly named for a DIFFERENT section, reject it
        const t = (round.title + ' ' + (round.description || '')).toUpperCase();
        const hasOtherSection = ['A', 'B', 'C', 'D'].some(
          (s) => s !== studentSection && (t.includes(`SECTION ${s}`) || t.includes(`SEC ${s}`))
        );
        if (!hasOtherSection) {
          targetRound = round;
        } else {
          // Explicit mismatch! Reroute to student's proper section round
          roundIdToUse = null;
        }
      } else {
        roundIdToUse = null;
      }
    }

    // 1b. Search for currently LIVE rounds (prioritize Emergency Test, then exact section, then general)
    if (!targetRound) {
      const { data: liveRounds } = await supabaseAdmin
        .from('rounds')
        .select('id, status, title, description, randomize_questions, show_results, round_number')
        .in('status', ['active', 'live', 'ongoing'])
        .order('round_number', { ascending: false });

      if (liveRounds && liveRounds.length > 0) {
        // 1. Prioritize live Emergency Test matching student's section OR open to all sections
        const emergencyMatch = liveRounds.find((r) => {
          const t = (r.title + ' ' + (r.description || '')).toUpperCase();
          const isEmg = t.includes('[EMERGENCY_TEST]') || t.startsWith('EMERGENCY TEST');
          if (!isEmg) return false;
          const hasOtherSec = ['A', 'B', 'C', 'D'].some(
            (s) => s !== studentSection && (t.includes(`SECTION ${s}`) || t.includes(`SEC ${s}`) || t.includes(`[SECTION:${s}]`))
          );
          return !hasOtherSec;
        });

        if (emergencyMatch) {
          targetRound = emergencyMatch;
          roundIdToUse = targetRound.id;
        } else {
          // 2. Prioritize round strictly matching student's section
          const sectionMatch = liveRounds.find((r) => {
            const t = (r.title + ' ' + (r.description || '')).toUpperCase();
            return t.includes(`SECTION ${studentSection}`) || t.includes(`SEC ${studentSection}`) || t.endsWith(`— ${studentSection}`) || t.endsWith(`- ${studentSection}`);
          });

          if (sectionMatch) {
            targetRound = sectionMatch;
            roundIdToUse = targetRound.id;
          } else {
            // 3. General all-section live round (no conflicting SECTION X)
            const generalLiveMatch = liveRounds.find((r) => {
              const t = (r.title + ' ' + (r.description || '')).toUpperCase();
              const hasConflictingSec = ['A', 'B', 'C', 'D'].some(
                (s) => s !== studentSection && (t.includes(`SECTION ${s}`) || t.includes(`SEC ${s}`))
              );
              return !hasConflictingSec;
            });

            if (generalLiveMatch) {
              targetRound = generalLiveMatch;
              roundIdToUse = targetRound.id;
            }
          }
        }
      }
    }

    // 1c. If NO test is currently live, do NOT silently activate unrelated draft tests (like Test 32).
    // Send the student cleanly to the waiting room until the coordinator / schedule starts the test.
    if (!targetRound || !roundIdToUse) {
      return NextResponse.json({
        waiting: true,
        message: 'No live assessment is currently active. Please wait for the coordinator to start the round.',
      });
    }

    // 2. Upsert participant in participants table WITH EXPLICIT SECTION PRESERVATION
    const { data: participant } = await supabaseAdmin
      .from('participants')
      .upsert(
        {
          name: name.trim(),
          register_no: regNoUpper,
          email: email.trim(),
          phone: phone ? phone.trim() : null,
          roll_number: studentSection,
          college: `Section ${studentSection}`,
          department: 'ECE',
        },
        { onConflict: 'register_no' }
      )
      .select('id')
      .single();

    let participantId = (participant as any)?.id;

    if (!participantId) {
      const { data: existingPart } = await supabaseAdmin
        .from('participants')
        .select('id')
        .eq('register_no', regNoUpper)
        .maybeSingle();

      if (!existingPart) {
        return NextResponse.json({ error: 'Failed to record participant details' }, { status: 500 });
      }
      participantId = existingPart.id;

      // Update existing record with section
      await supabaseAdmin
        .from('participants')
        .update({
          roll_number: studentSection,
          college: `Section ${studentSection}`,
          department: 'ECE',
        })
        .eq('id', participantId);
    }

    // 3. Check for existing attempt
    const { data: existingAttempt } = await supabaseAdmin
      .from('attempts')
      .select('id, status, score, question_order')
      .eq('participant_id', participantId)
      .eq('round_id', roundIdToUse)
      .maybeSingle();

    if (existingAttempt) {
      if (existingAttempt.status === 'in_progress') {
        const response = NextResponse.json({
          attempt_id: existingAttempt.id,
          participant_id: participantId,
          round_id: roundIdToUse,
          resumed: true,
          question_count: existingAttempt.question_order?.length || 50,
        });

        response.cookies.set('participant_session', existingAttempt.id, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 86400,
          path: '/',
        });

        return response;
      }

      return NextResponse.json({
        alreadyAttempted: true,
        attempt_id: existingAttempt.id,
        participant_id: participantId,
        round_id: roundIdToUse,
        status: existingAttempt.status,
        score: targetRound.show_results ? existingAttempt.score : null,
      });
    }

    // 4. Fetch question IDs for this round
    let { data: questions } = await supabaseAdmin
      .from('questions')
      .select('id, order_index, subject_name, category, marks')
      .eq('round_id', roundIdToUse)
      .order('order_index', { ascending: true });

    // 4b. Fallback: If round has 0 questions assigned, fetch all available questions or seed from master pool
    if (!questions || questions.length === 0) {
      const { data: allAvailableQs } = await supabaseAdmin
        .from('questions')
        .select('id, order_index, subject_name, category, marks')
        .limit(200);

      if (allAvailableQs && allAvailableQs.length >= 50) {
        questions = allAvailableQs;
      } else {
        // Auto-seed from master pool
        const seedPayloads = MASTER_QUESTION_POOL.map((q, idx) => ({
          round_id: roundIdToUse,
          subject_name: q.subject_name,
          category: q.category,
          question_type: q.question_type,
          question_text: q.question_text,
          options: q.options,
          correct_answer: q.correct_answer,
          marks: q.marks,
          negative_marks: q.negative_marks,
          difficulty: q.difficulty,
          explanation: q.explanation || null,
          order_index: idx + 1,
        }));

        const { data: seededQs } = await supabaseAdmin
          .from('questions')
          .insert(seedPayloads)
          .select('id, order_index, subject_name, category, marks');

        questions = seededQs || [];
      }
    }

    const rawQuestions = questions || [];
    const targetCount = 50;

    let selectedQIds: string[] = [];

    // Subject distribution balancing
    const subjectMap: Record<string, string[]> = {};
    rawQuestions.forEach((q) => {
      const sub = q.subject_name || q.category || 'General';
      if (!subjectMap[sub]) subjectMap[sub] = [];
      subjectMap[sub].push(q.id);
    });

    const subjects = Object.keys(subjectMap);
    if (subjects.length > 1 && rawQuestions.length > targetCount) {
      const perSubQuota = Math.floor(targetCount / subjects.length);
      const remainder = targetCount % subjects.length;

      subjects.forEach((sub, sIdx) => {
        const pool = [...subjectMap[sub]].sort(() => Math.random() - 0.5);
        const take = perSubQuota + (sIdx < remainder ? 1 : 0);
        selectedQIds.push(...pool.slice(0, take));
      });

      if (selectedQIds.length < targetCount) {
        const remaining = rawQuestions
          .map((q) => q.id)
          .filter((id) => !selectedQIds.includes(id))
          .sort(() => Math.random() - 0.5);
        selectedQIds.push(...remaining.slice(0, targetCount - selectedQIds.length));
      }
    } else {
      selectedQIds = rawQuestions.map((q) => q.id);
    }

    // Strictly enforce 50 questions limit per test
    if (selectedQIds.length > targetCount) {
      selectedQIds = selectedQIds.slice(0, targetCount);
    }

    let questionOrderIds = selectedQIds;

    // Shuffle if round config specifies randomize_questions (default true)
    if (targetRound.randomize_questions !== false && questionOrderIds.length > 1) {
      questionOrderIds = shuffleArray(questionOrderIds);
    }

    // Calculate total marks for selected questions
    const selectedIdSet = new Set(questionOrderIds);
    const totalMarks = rawQuestions
      .filter((q) => selectedIdSet.has(q.id))
      .reduce((sum, q) => sum + Number((q as any).marks || 2), 0);

    // 5. Create new attempt
    const { data: newAttempt, error: attemptErr } = await supabaseAdmin
      .from('attempts')
      .insert({
        participant_id: participantId,
        round_id: roundIdToUse,
        status: 'in_progress',
        total_marks: totalMarks,
        question_order: questionOrderIds,
        started_at: new Date().toISOString(),
      })
      .select('id')
      .single();

    if (attemptErr || !newAttempt) {
      return NextResponse.json({ error: 'Failed to initialize exam attempt' }, { status: 500 });
    }

    // 6. Create response cookie & json payload
    const response = NextResponse.json({
      attempt_id: newAttempt.id,
      participant_id: participantId,
      round_id: roundIdToUse,
      section: studentSection,
      question_count: questionOrderIds.length,
    });

    response.cookies.set('participant_session', newAttempt.id, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 86400, // 24 hours
      path: '/',
    });

    return response;
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
