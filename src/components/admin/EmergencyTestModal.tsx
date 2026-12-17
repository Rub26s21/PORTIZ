'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase/client';
import { formatImageUrl, formatDateIST } from '@/lib/utils';
import {
  Zap, UploadCloud, Download, Play, Pause, CheckCircle2, Trash2,
  Clock, Calendar, Users, FileSpreadsheet, BarChart3, X, Plus, BookOpen,
  Settings2, Activity, HelpCircle, SlidersHorizontal, Timer
} from 'lucide-react';

export interface EmergencyTestItem {
  id: string;
  round_number: number;
  title: string;
  description: string;
  subject_name: string;
  target_section: string;
  duration_minutes: number;
  status: 'draft' | 'published' | 'live' | 'closed' | string;
  start_time: string | null;
  end_time: string | null;
  started_at: string | null;
  ended_at: string | null;
  show_results?: boolean;
  show_leaderboard?: boolean;
  randomize_questions?: boolean;
  randomize_options?: boolean;
  question_count: number;
  attempts_total: number;
  submitted_count: number;
  in_progress_count: number;
  disqualified_count: number;
  avg_score?: number;
  highest_score?: number;
  created_at: string;
}

const DEFAULT_SUBJECTS = [
  'Analog Electronics',
  'Circuit Analysis',
  'Communication Systems',
  'Control Systems',
  'Digital Signal Processing',
  'Digital System Design',
  'Electronic Devices & Circuits',
  'Embedded Systems',
  'EMFT',
  'Image Processing',
  'Linear Integrated Circuits',
  'Microprocessors & Microcontrollers',
  'Network Security',
  'Satellite Communication',
  'Signals & Systems',
  'VLSI Design',
];

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function addMinutesToLocalInput(startStr: string, minutes: number): string {
  const base = startStr ? new Date(startStr) : new Date();
  if (isNaN(base.getTime())) return '';
  return toLocalDateTimeInput(new Date(base.getTime() + minutes * 60 * 1000));
}

function getTodayEveningDefault(): string {
  const d = new Date();
  d.setHours(18, 0, 0, 0);
  return toLocalDateTimeInput(d);
}

function parseSpreadsheetRow(row: any, rowIndex: number, fallbackSubject: string) {
  const rawSub =
    row['Subject Name'] ||
    row['Subject'] ||
    row['Department Subject'] ||
    row['Subject / Topic'] ||
    row['Category'] ||
    row['Course'] ||
    row['Topic'] ||
    fallbackSubject;

  const subjectName = String(rawSub || fallbackSubject).trim();
  const qType = String(row['Question Type'] || row['Type'] || 'mcq').trim().toLowerCase();
  const qText = String(
    row['Questions'] ||
    row['Question Text'] ||
    row['Question'] ||
    row['QuestionDescription'] ||
    ''
  ).trim();

  const optA = String(row['option 1'] ?? row['Option A'] ?? row['option A'] ?? row['Option 1'] ?? row['A'] ?? '').trim();
  const optB = String(row['option 2'] ?? row['Option B'] ?? row['option B'] ?? row['Option 2'] ?? row['B'] ?? '').trim();
  const optC = String(row['option 3'] ?? row['Option C'] ?? row['option C'] ?? row['Option 3'] ?? row['C'] ?? '').trim();
  const optD = String(row['option 4'] ?? row['Option D'] ?? row['option D'] ?? row['Option 4'] ?? row['D'] ?? '').trim();

  const correctVal =
    row['Correct Option (1-4)'] !== undefined
      ? row['Correct Option (1-4)']
      : row['Correct Answer'] !== undefined
      ? row['Correct Answer']
      : row['correct_answer'] !== undefined
      ? row['correct_answer']
      : row['Answer'];

  let correctIndex = 0;
  if (typeof correctVal === 'number') {
    correctIndex = correctVal >= 1 && correctVal <= 4 ? correctVal - 1 : correctVal;
  } else if (typeof correctVal === 'string') {
    const parsedNum = parseInt(correctVal.trim(), 10);
    if (!isNaN(parsedNum) && parsedNum >= 1 && parsedNum <= 4) {
      correctIndex = parsedNum - 1;
    } else {
      const letter = correctVal.trim().toUpperCase();
      if (letter === 'A' || letter === 'OPTION A' || letter === 'OPTION 1') correctIndex = 0;
      else if (letter === 'B' || letter === 'OPTION B' || letter === 'OPTION 2') correctIndex = 1;
      else if (letter === 'C' || letter === 'OPTION C' || letter === 'OPTION 3') correctIndex = 2;
      else if (letter === 'D' || letter === 'OPTION D' || letter === 'OPTION 4') correctIndex = 3;
    }
  }

  const marks = Number(row['Marks'] || row['Mark'] || row['Points']) || 2;
  const difficulty = String(row['Difficulty'] || 'medium').toLowerCase();
  const category = String(row['Category'] || subjectName).trim();
  const explanation = String(row['Explanation'] || row['Solution'] || '').trim();

  const rawImageUrl =
    row['Image Link / Drive URL'] ||
    row['Image Link'] ||
    row['Drive Link'] ||
    row['image_url'] ||
    row['Figure'] ||
    row['Image'] ||
    null;

  let imageUrl: string | null = null;
  if (rawImageUrl && String(rawImageUrl).trim() !== '' && String(rawImageUrl).trim() !== 'null') {
    const formatted = formatImageUrl(String(rawImageUrl).trim());
    if (formatted && formatted.trim()) {
      imageUrl = formatted;
    }
  }

  const optionsArray = [optA, optB, optC, optD].filter(Boolean);

  return {
    subject_name: subjectName,
    question_type: qType,
    question_text: qText,
    options: optionsArray,
    image_url: imageUrl,
    image_alt: imageUrl ? `Question Diagram ${rowIndex}` : null,
    correct_answer: {
      type: qType,
      value: qType === 'mcq' ? correctIndex : String(correctVal ?? ''),
    },
    marks,
    negative_marks: 0,
    difficulty,
    category,
    explanation: explanation || null,
    order_index: rowIndex,
  };
}

interface EmergencyTestModalProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (round: any) => void;
  availableSubjects?: string[];
}

export function EmergencyTestModal({
  open,
  onClose,
  onCreated,
  availableSubjects = DEFAULT_SUBJECTS,
}: EmergencyTestModalProps) {
  const subjectChoices = Array.from(new Set([...availableSubjects, ...DEFAULT_SUBJECTS]));

  const [selectedSubject, setSelectedSubject] = useState<string>(subjectChoices[0] || 'Digital System Design');
  const [customSubject, setCustomSubject] = useState<string>('');
  const [isCustomSubject, setIsCustomSubject] = useState<boolean>(false);
  const [title, setTitle] = useState<string>(`Emergency Test — ${subjectChoices[0] || 'Digital System Design'}`);
  const [titleEditedManually, setTitleEditedManually] = useState<boolean>(false);
  const [targetSection, setTargetSection] = useState<'ALL' | 'A' | 'B' | 'C' | 'D'>('ALL');
  const [scheduledAt, setScheduledAt] = useState<string>(getTodayEveningDefault);
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [scheduledEndAt, setScheduledEndAt] = useState<string>(() =>
    addMinutesToLocalInput(getTodayEveningDefault(), 60)
  );
  const [endTimeEditedManually, setEndTimeEditedManually] = useState<boolean>(false);
  const [activateNow, setActivateNow] = useState<boolean>(false);
  const [randomizeQuestions, setRandomizeQuestions] = useState<boolean>(true);
  const [randomizeOptions, setRandomizeOptions] = useState<boolean>(true);
  const [showResults, setShowResults] = useState<boolean>(true);

  const [fileName, setFileName] = useState<string>('');
  const [parsedQuestions, setParsedQuestions] = useState<any[]>([]);
  const [parsing, setParsing] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Keep end_time synced with start_time + duration unless admin manually edited end_time
  useEffect(() => {
    if (!endTimeEditedManually && scheduledAt) {
      setScheduledEndAt(addMinutesToLocalInput(scheduledAt, durationMinutes));
    }
  }, [scheduledAt, durationMinutes, endTimeEditedManually]);

  const effectiveSubject = isCustomSubject
    ? customSubject.trim() || 'Custom Subject'
    : selectedSubject;

  const handleSubjectSelect = (val: string) => {
    if (val === '__CUSTOM__') {
      setIsCustomSubject(true);
      if (!titleEditedManually) {
        setTitle(`Emergency Test — ${customSubject.trim() || 'Custom Subject'}`);
      }
    } else {
      setIsCustomSubject(false);
      setSelectedSubject(val);
      if (!titleEditedManually) {
        setTitle(`Emergency Test — ${val}`);
      }
    }
  };

  const handlePresetTime = (preset: 'now' | 'afternoon' | 'evening') => {
    const d = new Date();
    if (preset === 'now') {
      const startStr = toLocalDateTimeInput(d);
      setScheduledAt(startStr);
      setEndTimeEditedManually(false);
      setScheduledEndAt(addMinutesToLocalInput(startStr, durationMinutes));
      setActivateNow(true);
    } else if (preset === 'afternoon') {
      d.setHours(14, 0, 0, 0);
      const startStr = toLocalDateTimeInput(d);
      setScheduledAt(startStr);
      setEndTimeEditedManually(false);
      setScheduledEndAt(addMinutesToLocalInput(startStr, durationMinutes));
    } else {
      d.setHours(18, 0, 0, 0);
      const startStr = toLocalDateTimeInput(d);
      setScheduledAt(startStr);
      setEndTimeEditedManually(false);
      setScheduledEndAt(addMinutesToLocalInput(startStr, durationMinutes));
    }
  };

  const handlePresetEndOffset = (mins: number) => {
    const base = activateNow ? toLocalDateTimeInput(new Date()) : scheduledAt || toLocalDateTimeInput(new Date());
    setEndTimeEditedManually(true);
    setScheduledEndAt(addMinutesToLocalInput(base, mins));
  };

  const handleDownloadTemplate = () => {
    const sampleRows = [
      {
        'Subject Name': effectiveSubject,
        'Questions': 'Which logic gate produces a HIGH output only when all inputs are HIGH?',
        'Question Type': 'mcq',
        'Image Link / Drive URL': '',
        'Option A': 'OR Gate',
        'Option B': 'AND Gate',
        'Option C': 'XOR Gate',
        'Option D': 'NAND Gate',
        'Correct Option (1-4)': 2,
        'Marks': 2,
      },
      {
        'Subject Name': effectiveSubject,
        'Questions': 'The decimal equivalent of binary 1010 is _____',
        'Question Type': 'fill_blank',
        'Image Link / Drive URL': '',
        'Option A': '',
        'Option B': '',
        'Option C': '',
        'Option D': '',
        'Correct Option (1-4)': '10',
        'Marks': 2,
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    ws['!cols'] = [{ wch: 26 }, { wch: 52 }, { wch: 14 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 10 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Emergency_50Q_Template');
    XLSX.writeFile(wb, `Emergency_Test_Template_${effectiveSubject.replace(/\s+/g, '_')}.xlsx`);
    toast.success('Emergency Test Excel Template downloaded!');
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setFileName(file.name);
    setParsing(true);
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });

      let allRows: any[] = [];
      wb.SheetNames.forEach((name) => {
        const sheet = wb.Sheets[name];
        const rows: any[] = XLSX.utils.sheet_to_json(sheet);
        if (rows && rows.length > 0) {
          allRows = allRows.concat(rows);
        }
      });

      const parsed = allRows
        .map((row, idx) => parseSpreadsheetRow(row, idx + 1, effectiveSubject))
        .filter((q) => q.question_text.length > 0);

      if (parsed.length === 0) {
        toast.error('No valid question rows found in the uploaded spreadsheet.');
        setParsedQuestions([]);
      } else {
        setParsedQuestions(parsed);
        toast.success(`Parsed ${parsed.length} questions from "${file.name}" — ready for Emergency Test!`);
      }
    } catch (err: any) {
      toast.error(`Failed to read spreadsheet: ${err.message}`);
      setParsedQuestions([]);
    } finally {
      setParsing(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedQuestions.length === 0) {
      toast.error('Please upload your 50-question Excel/CSV file first.');
      return;
    }

    if (!activateNow && scheduledAt && scheduledEndAt) {
      if (new Date(scheduledEndAt).getTime() <= new Date(scheduledAt).getTime()) {
        toast.error('Scheduled End Time must be later than Scheduled Start Time.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token || 'admin';

      const finalQuestions = parsedQuestions.map((q) => ({
        ...q,
        subject_name: effectiveSubject || q.subject_name,
        category: effectiveSubject || q.category,
      }));

      const res = await fetch('/api/admin/emergency-tests', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: title.trim() || `Emergency Test — ${effectiveSubject}`,
          subject_name: effectiveSubject,
          target_section: targetSection,
          duration_minutes: durationMinutes,
          start_time: scheduledAt ? new Date(scheduledAt).toISOString() : null,
          end_time: scheduledEndAt ? new Date(scheduledEndAt).toISOString() : null,
          activate_now: activateNow,
          randomize_questions: randomizeQuestions,
          randomize_options: randomizeOptions,
          show_results: showResults,
          questions: finalQuestions,
        }),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to create Emergency Test');

      toast.success(json.message || 'Emergency Test created!');
      setParsedQuestions([]);
      setFileName('');
      onCreated?.(json.round);
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Error creating Emergency Test');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const mcqCount = parsedQuestions.filter((q) => q.question_type === 'mcq').length;
  const otherCount = parsedQuestions.length - mcqCount;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md overflow-y-auto">
      <div
        className="w-full max-w-3xl rounded-3xl border border-rose-500/40 bg-[#05050A] p-6 md:p-8 shadow-[0_0_60px_rgba(244,63,94,0.25)] my-8 max-h-[92vh] overflow-y-auto"
        style={{ color: '#FFFFFF' }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-white/10">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[10px] font-mono font-bold uppercase tracking-widest mb-2">
              <Zap size={12} className="text-rose-400" />
              EMERGENCY / ON-DEMAND TEST CREATOR
            </div>
            <h2 className="font-[family-name:var(--font-display)] font-extrabold text-xl md:text-2xl text-white">
              Create Emergency Test (Direct 50-Q Excel)
            </h2>
            <p className="text-xs text-[#94A3B8] mt-1">
              Set an auto-start & auto-end window, or manually Start Early / Pause / End anytime from the control panel.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleCreate} className="space-y-5 mt-5">
          {/* Row 1: Subject & Round Title */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider block">
                1. Subject / Topic *
              </label>
              <select
                value={isCustomSubject ? '__CUSTOM__' : selectedSubject}
                onChange={(e) => handleSubjectSelect(e.target.value)}
                className="w-full bg-black text-white border border-white/20 rounded-xl px-3.5 py-2.5 text-xs outline-none focus:border-rose-400"
              >
                {subjectChoices.map((sub) => (
                  <option key={sub} value={sub}>
                    {sub}
                  </option>
                ))}
                <option value="__CUSTOM__">+ Enter Custom / New Subject Name...</option>
              </select>

              {isCustomSubject && (
                <input
                  type="text"
                  value={customSubject}
                  onChange={(e) => {
                    setCustomSubject(e.target.value);
                    if (!titleEditedManually) {
                      setTitle(`Emergency Test — ${e.target.value || 'Custom Subject'}`);
                    }
                  }}
                  placeholder="Type custom subject name (e.g. Antenna Design)"
                  className="w-full bg-black text-white border border-rose-500/40 rounded-xl px-3.5 py-2 text-xs outline-none mt-2"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider block">
                2. Round Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => {
                  setTitleEditedManually(true);
                  setTitle(e.target.value);
                }}
                placeholder="e.g. Emergency Test — Digital Electronics"
                className="w-full bg-black text-white border border-white/20 rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none focus:border-rose-400"
                required
              />
            </div>
          </div>

          {/* Row 2: Target Section & Duration */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider block">
                3. Target Section(s)
              </label>
              <select
                value={targetSection}
                onChange={(e) => setTargetSection(e.target.value as any)}
                className="w-full bg-black text-white border border-white/20 rounded-xl px-3 py-2.5 text-xs outline-none focus:border-rose-400"
              >
                <option value="ALL">All Sections (A, B, C, D)</option>
                <option value="A">Section A Only</option>
                <option value="B">Section B Only</option>
                <option value="C">Section C Only</option>
                <option value="D">Section D Only</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider block">
                4. Student Test Duration (Minutes)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={5}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-24 bg-black text-white border border-white/20 rounded-xl px-3 py-2 text-xs font-mono font-bold outline-none focus:border-rose-400"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[30, 45, 60, 90].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDurationMinutes(m)}
                      className={`px-2.5 py-1.5 rounded-lg text-[10px] font-mono border cursor-pointer ${
                        durationMinutes === m
                          ? 'bg-rose-500/25 border-rose-400 text-rose-200 font-bold'
                          : 'bg-white/5 border-white/10 text-[#94A3B8]'
                      }`}
                    >
                      {m}m
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Row 3: Scheduled Start Time & Auto-End Time */}
          <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#00E5FF] uppercase tracking-wider">
                5. Round Schedule Window (Auto-Start & Auto-End)
              </span>
              <span className="text-[10px] text-[#94A3B8] font-mono">
                Admin can still manually Start Early, Extend, or End anytime
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Start Time */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-[#CBD5E1] uppercase tracking-wider block">
                  Start Date & Time
                </label>
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="w-full bg-black text-white border border-white/20 rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-[#00E5FF]"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => handlePresetTime('evening')}
                    className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 text-[10px] text-[#00E5FF] cursor-pointer"
                  >
                    Today 6:00 PM
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePresetTime('afternoon')}
                    className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 text-[10px] text-[#CBD5E1] cursor-pointer"
                  >
                    Today 2:00 PM
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePresetTime('now')}
                    className="px-2 py-0.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[10px] text-emerald-300 cursor-pointer"
                  >
                    Now (Go Live)
                  </button>
                </div>
              </div>

              {/* End Time */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase tracking-wider">
                    Auto-End Date & Time
                  </label>
                  {endTimeEditedManually && (
                    <button
                      type="button"
                      onClick={() => {
                        setEndTimeEditedManually(false);
                        setScheduledEndAt(addMinutesToLocalInput(scheduledAt, durationMinutes));
                      }}
                      className="text-[10px] text-[#00E5FF] hover:underline cursor-pointer"
                    >
                      Sync to +{durationMinutes}m
                    </button>
                  )}
                </div>
                <input
                  type="datetime-local"
                  value={scheduledEndAt}
                  onChange={(e) => {
                    setEndTimeEditedManually(true);
                    setScheduledEndAt(e.target.value);
                  }}
                  className="w-full bg-black text-white border border-white/20 rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-rose-400"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[30, 45, 60, 90, 120].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handlePresetEndOffset(m)}
                      className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 text-[10px] font-mono text-rose-300 cursor-pointer"
                    >
                      +{m}m
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Row 4: Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Start Now</span>
                <span className="text-[10px] text-[#94A3B8]">Live immediately</span>
              </div>
              <input
                type="checkbox"
                checked={activateNow}
                onChange={(e) => setActivateNow(e.target.checked)}
                className="accent-emerald-500 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Shuffle Qs</span>
                <span className="text-[10px] text-[#94A3B8]">Per student</span>
              </div>
              <input
                type="checkbox"
                checked={randomizeQuestions}
                onChange={(e) => setRandomizeQuestions(e.target.checked)}
                className="accent-[#00E5FF] w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Shuffle Opts</span>
                <span className="text-[10px] text-[#94A3B8]">MCQ choices</span>
              </div>
              <input
                type="checkbox"
                checked={randomizeOptions}
                onChange={(e) => setRandomizeOptions(e.target.checked)}
                className="accent-[#00E5FF] w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Show Results</span>
                <span className="text-[10px] text-[#94A3B8]">After submit</span>
              </div>
              <input
                type="checkbox"
                checked={showResults}
                onChange={(e) => setShowResults(e.target.checked)}
                className="accent-[#00E5FF] w-4 h-4"
              />
            </label>
          </div>

          {/* Row 5: Excel Upload Zone */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider">
                6. Upload 50-Question Excel / CSV File *
              </label>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white/5 hover:bg-white/15 border border-white/15 text-[11px] text-[#00E5FF] font-semibold cursor-pointer"
              >
                <Download size={12} /> Download Template (.xlsx)
              </button>
            </div>

            <label className="block border-2 border-dashed border-rose-500/35 hover:border-rose-400/70 rounded-2xl p-6 text-center bg-rose-950/10 cursor-pointer transition-all">
              <UploadCloud size={28} className="mx-auto text-rose-400 mb-2" />
              <div className="text-xs font-bold text-white">
                {parsing
                  ? 'Reading spreadsheet...'
                  : fileName
                  ? `Selected: ${fileName}`
                  : 'Click to upload your 50-Question Excel (.xlsx, .xls) or CSV'}
              </div>
              <div className="text-[11px] text-[#94A3B8] mt-1">
                No Master Bank slot limits — every question goes straight into this Emergency Test round.
              </div>
              <input
                type="file"
                accept=".xlsx, .xls, .csv"
                className="hidden"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
              />
            </label>

            {/* Parsed Preview */}
            {parsedQuestions.length > 0 && (
              <div className="p-4 rounded-2xl bg-emerald-950/20 border border-emerald-500/35 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                    <CheckCircle2 size={16} />
                    <span>{parsedQuestions.length} Questions Parsed & Ready</span>
                    {parsedQuestions.length !== 50 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px] font-mono">
                        Note: {parsedQuestions.length} Qs (expected 50)
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-[#CBD5E1]">
                    MCQ: {mcqCount} · Other/FITB: {otherCount}
                  </div>
                </div>

                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {parsedQuestions.slice(0, 3).map((q, i) => (
                    <div key={i} className="text-[11px] text-[#CBD5E1] bg-black/40 px-3 py-2 rounded-lg border border-white/10 truncate">
                      <span className="font-mono text-[#00E5FF] mr-2">Q{i + 1}.</span>
                      {q.question_text}
                    </div>
                  ))}
                  {parsedQuestions.length > 3 && (
                    <div className="text-[10px] font-mono text-[#94A3B8] text-center">
                      + {parsedQuestions.length - 3} more questions included
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-3 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-xs font-semibold text-[#CBD5E1] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || parsedQuestions.length === 0}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#F43F5E] to-[#E11D48] hover:opacity-95 text-white text-xs font-extrabold shadow-[0_0_25px_rgba(244,63,94,0.4)] disabled:opacity-40 cursor-pointer flex items-center gap-2"
            >
              <Zap size={14} />
              <span>
                {submitting
                  ? 'Creating Emergency Test...'
                  : activateNow
                  ? `Create & Start Now (${parsedQuestions.length} Qs)`
                  : `Create & Schedule Test (${parsedQuestions.length} Qs)`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface EmergencyTestsPanelProps {
  tests: EmergencyTestItem[];
  loading?: boolean;
  onRefresh: () => void;
  onOpenCreate: () => void;
}

export function EmergencyTestsPanel({
  tests,
  loading = false,
  onRefresh,
  onOpenCreate,
}: EmergencyTestsPanelProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingTest, setEditingTest] = useState<EmergencyTestItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editSection, setEditSection] = useState('ALL');
  const [editDuration, setEditDuration] = useState(45);
  const [editStartTime, setEditStartTime] = useState('');
  const [editEndTime, setEditEndTime] = useState('');
  const [editRandomizeQ, setEditRandomizeQ] = useState(true);
  const [editRandomizeOpt, setEditRandomizeOpt] = useState(true);
  const [editShowResults, setEditShowResults] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);

  const getToken = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token || 'admin';
  };

  const openEditModal = (t: EmergencyTestItem) => {
    setEditingTest(t);
    setEditTitle(t.title);
    setEditSubject(t.subject_name);
    setEditSection(t.target_section || 'ALL');
    setEditDuration(t.duration_minutes || 45);
    setEditStartTime(t.start_time ? toLocalDateTimeInput(new Date(t.start_time)) : '');
    setEditEndTime(t.end_time ? toLocalDateTimeInput(new Date(t.end_time)) : '');
    setEditRandomizeQ(t.randomize_questions !== false);
    setEditRandomizeOpt(t.randomize_options !== false);
    setEditShowResults(t.show_results !== false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTest) return;
    if (editStartTime && editEndTime && new Date(editEndTime).getTime() <= new Date(editStartTime).getTime()) {
      toast.error('End Time must be later than Start Time.');
      return;
    }

    setSavingEdit(true);
    try {
      const token = await getToken();
      const res = await fetch('/api/admin/emergency-tests', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          round_id: editingTest.id,
          action: 'update_schedule',
          title: editTitle,
          subject_name: editSubject,
          target_section: editSection,
          duration_minutes: editDuration,
          start_time: editStartTime ? new Date(editStartTime).toISOString() : null,
          end_time: editEndTime ? new Date(editEndTime).toISOString() : null,
          randomize_questions: editRandomizeQ,
          randomize_options: editRandomizeOpt,
          show_results: editShowResults,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update schedule');
      toast.success(json.message || 'Updated schedule & metadata!');
      setEditingTest(null);
      onRefresh();
    } catch (err: any) {
      toast.error(err.message || 'Update failed');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAction = async (roundId: string, action: string, extra?: Record<string, any>) => {
    setBusyId(roundId);
    try {
      const token = await getToken();
      const res = await fetch('/api/admin/emergency-tests', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ round_id: roundId, action, ...extra }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Action failed');
      toast.success(json.message || 'Updated successfully');
      onRefresh();
    } catch (err: any) {
      toast.error(err.message || 'Failed to update Emergency Test');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (test: EmergencyTestItem) => {
    if (!confirm(`Delete "${test.title}" and its ${test.question_count} questions?`)) return;
    setBusyId(test.id);
    try {
      const token = await getToken();
      const res = await fetch(`/api/admin/emergency-tests?roundId=${test.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Delete failed');
      toast.success('Emergency Test deleted');
      onRefresh();
    } catch (err: any) {
      toast.error(err.message || 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadFullRoundExcel = async (test: EmergencyTestItem) => {
    setBusyId(`export-${test.id}`);
    try {
      const token = await getToken();
      const [resultsRes, questionsRes] = await Promise.all([
        fetch(`/api/admin/rounds/${test.id}/results`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`/api/admin/rounds/${test.id}/questions`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);

      const resultsData = await resultsRes.json();
      if (!resultsRes.ok) throw new Error(resultsData.error || 'Failed to load results');
      const questionsData = questionsRes.ok ? await questionsRes.json() : { questions: [] };

      const results: any[] = resultsData.results || [];
      const roundQuestions: any[] = questionsData.questions || [];

      const rankingsRows =
        results.length > 0
          ? results.map((r, idx) => ({
              Rank: idx + 1,
              'Register No': r.participants?.register_no || r.profiles?.register_number || 'N/A',
              'Student Name': r.participants?.name || r.profiles?.display_name || 'Participant',
              Section: r.section ? `Section ${r.section}` : 'N/A',
              Email: r.participants?.email || r.profiles?.email || '',
              Phone: r.participants?.phone || '',
              Score: r.score ?? 0,
              'Total Marks': r.total_marks ?? 100,
              'Percentage (%)': `${r.percentage ?? 0}%`,
              'Time Taken (s)': r.time_taken_seconds ?? 'N/A',
              Status:
                r.disqualified || r.status === 'disqualified'
                  ? 'DISQUALIFIED'
                  : String(r.status || '').toUpperCase(),
              Violations: r.violations ?? 0,
              'Started At': r.started_at ? formatDateIST(r.started_at) : 'N/A',
              'Submitted At': r.submitted_at ? formatDateIST(r.submitted_at) : 'In Progress',
            }))
          : [{ Info: 'No student attempts recorded yet.' }];

      const submittedOnly = results.filter((r) => r.status === 'submitted' && !r.disqualified);
      const scores = submittedOnly.map((r) => Number(r.score || 0));
      const avgScore =
        scores.length > 0
          ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)
          : '0';

      const metadataRows = [
        { Field: 'Round ID', Value: test.id },
        { Field: 'Round Number', Value: test.round_number },
        { Field: 'Test Title', Value: test.title },
        { Field: 'Subject', Value: test.subject_name },
        { Field: 'Target Section(s)', Value: test.target_section },
        { Field: 'Status', Value: String(test.status).toUpperCase() },
        { Field: 'Duration (Minutes)', Value: test.duration_minutes },
        { Field: 'Scheduled Start', Value: test.start_time ? formatDateIST(test.start_time) : 'Manual' },
        { Field: 'Scheduled Auto-End', Value: test.end_time ? formatDateIST(test.end_time) : 'Manual' },
        { Field: 'Actual Started At', Value: test.started_at ? formatDateIST(test.started_at) : 'Not Started' },
        { Field: 'Actual Ended At', Value: test.ended_at ? formatDateIST(test.ended_at) : 'Not Ended' },
        { Field: 'Shuffle Questions', Value: test.randomize_questions !== false ? 'YES' : 'NO' },
        { Field: 'Shuffle Options', Value: test.randomize_options !== false ? 'YES' : 'NO' },
        { Field: 'Show Results to Students', Value: test.show_results !== false ? 'YES' : 'NO' },
        { Field: 'Total Questions', Value: roundQuestions.length || test.question_count },
        { Field: 'Total Attempts', Value: results.length },
        { Field: 'Submitted Count', Value: submittedOnly.length },
        { Field: 'Disqualified Count', Value: test.disqualified_count },
        { Field: 'Highest Score', Value: scores.length > 0 ? Math.max(...scores) : 0 },
        { Field: 'Average Score', Value: avgScore },
        { Field: 'Exported At', Value: new Date().toLocaleString('en-IN') },
      ];

      const questionRows =
        roundQuestions.length > 0
          ? roundQuestions.map((q, idx) => {
              const opts = Array.isArray(q.options) ? q.options : [];
              const ansVal = q.correct_answer?.value ?? q.correct_answer;
              const resolvedAns =
                q.question_type === 'mcq' && typeof ansVal === 'number' && opts[ansVal]
                  ? `Option ${ansVal + 1}: ${opts[ansVal]}`
                  : String(ansVal ?? '');
              return {
                'Q#': idx + 1,
                Subject: q.subject_name || q.category || test.subject_name,
                Type: q.question_type,
                Question: q.question_text,
                'Option A': opts[0] || '',
                'Option B': opts[1] || '',
                'Option C': opts[2] || '',
                'Option D': opts[3] || '',
                'Correct Answer': resolvedAns,
                Marks: q.marks ?? 2,
                Difficulty: q.difficulty || 'medium',
              };
            })
          : [{ Info: 'No questions found.' }];

      const dqRows = results
        .filter((r) => r.disqualified || r.status === 'disqualified' || (r.violations || 0) > 0)
        .map((r, idx) => ({
          '#': idx + 1,
          'Register No': r.participants?.register_no || r.profiles?.register_number || 'N/A',
          'Student Name': r.participants?.name || r.profiles?.display_name || 'Participant',
          Status: r.status,
          Violations: r.violations ?? 0,
          Reason: r.disqualification_reason || 'Proctoring violation',
        }));

      const wb = XLSX.utils.book_new();
      const wsRankings = XLSX.utils.json_to_sheet(rankingsRows);
      wsRankings['!cols'] = [
        { wch: 7 }, { wch: 16 }, { wch: 24 }, { wch: 12 }, { wch: 26 },
        { wch: 14 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 15 },
        { wch: 14 }, { wch: 11 }, { wch: 22 }, { wch: 22 },
      ];
      const wsMeta = XLSX.utils.json_to_sheet(metadataRows);
      wsMeta['!cols'] = [{ wch: 26 }, { wch: 42 }];
      const wsQuestions = XLSX.utils.json_to_sheet(questionRows);
      wsQuestions['!cols'] = [
        { wch: 6 }, { wch: 24 }, { wch: 12 }, { wch: 48 },
        { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 20 },
        { wch: 26 }, { wch: 8 }, { wch: 12 },
      ];
      const wsDq = XLSX.utils.json_to_sheet(
        dqRows.length > 0 ? dqRows : [{ Note: 'No disqualifications or proctor violations recorded.' }]
      );

      XLSX.utils.book_append_sheet(wb, wsRankings, 'Rankings_Scores');
      XLSX.utils.book_append_sheet(wb, wsMeta, 'Round_Metadata');
      XLSX.utils.book_append_sheet(wb, wsQuestions, 'Questions_Key');
      XLSX.utils.book_append_sheet(wb, wsDq, 'Disqualified_Proctor');

      const safeTitle = test.title.replace(/[^a-zA-Z0-9_-]+/g, '_');
      XLSX.writeFile(wb, `${safeTitle}_Full_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Full Round Data & Metadata Excel downloaded!');
    } catch (err: any) {
      toast.error(err.message || 'Failed to export round data');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="rounded-3xl p-6 border relative overflow-hidden space-y-4"
      style={{
        background: 'linear-gradient(135deg, rgba(244, 63, 94, 0.08) 0%, rgba(168, 85, 247, 0.06) 50%, rgba(0, 0, 0, 0.96) 100%)',
        borderColor: 'rgba(244, 63, 94, 0.35)',
        boxShadow: '0 10px 35px rgba(0, 0, 0, 0.7)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[10px] font-mono font-bold uppercase tracking-widest mb-1.5">
            <Zap size={12} className="text-rose-400" />
            EMERGENCY & SAME-DAY CUSTOM TESTS
          </div>
          <h2 className="font-[family-name:var(--font-display)] font-extrabold text-xl text-white">
            Emergency Tests ({tests.length})
          </h2>
          <p className="text-xs text-[#94A3B8]">
            Full control: auto-starts & auto-ends on schedule, or Start Early, Pause, Extend, End Now, inspect Metadata & Export full round Excel.
          </p>
        </div>

        <button
          onClick={onOpenCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gradient-to-r from-[#F43F5E] to-[#E11D48] hover:opacity-95 text-white text-xs font-extrabold shadow-[0_0_20px_rgba(244,63,94,0.35)] cursor-pointer transition-all"
        >
          <Plus size={15} />
          <span>New Emergency Test</span>
        </button>
      </div>

      {loading ? (
        <div className="py-8 text-center text-xs text-[#94A3B8]">Loading Emergency Tests...</div>
      ) : tests.length === 0 ? (
        <div className="p-6 rounded-2xl bg-black/50 border border-white/10 text-center space-y-2">
          <p className="text-xs text-[#CBD5E1]">No Emergency Tests created yet.</p>
          <p className="text-[11px] text-[#94A3B8]">
            Click <strong className="text-rose-300">New Emergency Test</strong> to upload a 50-question Excel sheet with Start & Auto-End times.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {tests.map((t) => {
            const isLive = t.status === 'live';
            const isClosed = t.status === 'closed';
            const isScheduled =
              !isLive && !isClosed && t.start_time && new Date(t.start_time).getTime() > Date.now();
            const isBusy = busyId === t.id;
            const isExporting = busyId === `export-${t.id}`;

            return (
              <div
                key={t.id}
                className="p-5 rounded-2xl border bg-black/80 space-y-4 transition-all"
                style={{
                  borderColor: isLive
                    ? 'rgba(16, 185, 129, 0.55)'
                    : isClosed
                    ? 'rgba(129, 140, 248, 0.35)'
                    : isScheduled
                    ? 'rgba(0, 229, 255, 0.4)'
                    : 'rgba(255, 255, 255, 0.14)',
                  boxShadow: isLive ? '0 0 28px rgba(16,185,129,0.18)' : undefined,
                }}
              >
                {/* Top Row: Badges + Title + Primary Start/End Controls */}
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                  <div className="space-y-2 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase"
                        style={{
                          background: isLive
                            ? 'rgba(16,185,129,0.2)'
                            : isClosed
                            ? 'rgba(129,140,248,0.2)'
                            : isScheduled
                            ? 'rgba(0,229,255,0.15)'
                            : 'rgba(255,255,255,0.08)',
                          color: isLive
                            ? '#10B981'
                            : isClosed
                            ? '#818CF8'
                            : isScheduled
                            ? '#00E5FF'
                            : '#CBD5E1',
                          border: `1px solid ${
                            isLive
                              ? 'rgba(16,185,129,0.45)'
                              : isClosed
                              ? 'rgba(129,140,248,0.4)'
                              : isScheduled
                              ? 'rgba(0,229,255,0.45)'
                              : 'rgba(255,255,255,0.18)'
                          }`,
                        }}
                      >
                        {isLive
                          ? '🔴 LIVE NOW'
                          : isClosed
                          ? '✅ CLOSED & GRADED'
                          : isScheduled
                          ? '⏳ SCHEDULED (AUTO-START)'
                          : '⏸️ DRAFT / PAUSED'}
                      </span>

                      <span className="px-2.5 py-0.5 rounded-full bg-white/5 border border-white/15 text-[#94A3B8] text-[10px] font-mono">
                        Round #{t.round_number}
                      </span>

                      <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-[#00E5FF] text-[10px] font-mono font-bold">
                        <BookOpen size={10} className="inline mr-1" />
                        {t.subject_name}
                      </span>

                      <span className="px-2.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/30 text-purple-300 text-[10px] font-mono font-bold">
                        <Users size={10} className="inline mr-1" />
                        {t.target_section === 'ALL' ? 'All Sections (A–D)' : `Section ${t.target_section}`}
                      </span>

                      <span className="px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[10px] font-mono font-bold">
                        {t.question_count} Qs · {t.duration_minutes}m
                      </span>
                    </div>

                    <h3 className="font-[family-name:var(--font-display)] font-extrabold text-lg text-white truncate">
                      {t.title}
                    </h3>
                  </div>

                  {/* Lifecycle Control Buttons */}
                  <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                    {isLive ? (
                      <>
                        <button
                          onClick={() => handleAction(t.id, 'extend_end', { extra_minutes: 15 })}
                          disabled={isBusy}
                          className="px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-500/40 text-[#00E5FF] text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Timer size={13} />
                          <span>+15m</span>
                        </button>
                        <button
                          onClick={() => handleAction(t.id, 'deactivate')}
                          disabled={isBusy}
                          className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/50 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Pause size={13} />
                          <span>Pause</span>
                        </button>
                        <button
                          onClick={() => handleAction(t.id, 'complete')}
                          disabled={isBusy}
                          className="px-3.5 py-2 rounded-xl bg-rose-500/25 hover:bg-rose-500/40 border border-rose-500/55 text-rose-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 size={13} />
                          <span>End Round Now & Grade</span>
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => handleAction(t.id, 'activate')}
                        disabled={isBusy}
                        className="px-4 py-2 rounded-xl bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-500/60 text-emerald-300 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-[0_0_16px_rgba(16,185,129,0.2)]"
                      >
                        <Play size={13} />
                        <span>
                          {isClosed
                            ? 'Re-Open Round'
                            : isScheduled
                            ? 'Start Now (Before Schedule)'
                            : 'Start Now (Go Live)'}
                        </span>
                      </button>
                    )}

                    <button
                      onClick={() => openEditModal(t)}
                      disabled={isBusy}
                      className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-xs font-semibold text-[#CBD5E1] flex items-center gap-1.5 cursor-pointer"
                    >
                      <SlidersHorizontal size={13} />
                      <span>Edit Schedule / Meta</span>
                    </button>

                    <button
                      onClick={() => handleDelete(t)}
                      disabled={isBusy}
                      className="p-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/30 text-rose-400 cursor-pointer disabled:opacity-50"
                      title="Delete Emergency Test"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Middle Row: Round Schedule & Metadata Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 pt-3 border-t border-white/10 text-[11px] font-mono">
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Scheduled Start</span>
                    <span className="text-white font-semibold mt-0.5 block">
                      {t.start_time ? formatDateIST(t.start_time) : 'Manual Start'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Auto-End Time</span>
                    <span className="text-rose-300 font-semibold mt-0.5 block">
                      {t.end_time ? formatDateIST(t.end_time) : 'Manual End'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Actual Started / Ended</span>
                    <span className="text-[#CBD5E1] mt-0.5 block truncate">
                      {t.started_at ? formatDateIST(t.started_at) : '—'}
                      {t.ended_at ? ` → ${formatDateIST(t.ended_at)}` : ''}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Participation</span>
                    <span className="text-emerald-300 font-bold mt-0.5 block">
                      {t.attempts_total} Total · {t.submitted_count} Done
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Scores (Avg / Top)</span>
                    <span className="text-[#FFD700] font-bold mt-0.5 block">
                      {t.avg_score ?? 0} / {t.highest_score ?? 0} pts
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Round Flags</span>
                    <span className="text-[#00E5FF] mt-0.5 block truncate">
                      {t.randomize_questions !== false ? 'ShuffleQ' : 'FixedQ'} · {t.show_results !== false ? 'ShowRes' : 'HideRes'}
                    </span>
                  </div>
                </div>

                {/* Bottom Row: Direct Inspection & Full Data Export Links */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                  <div className="text-[10px] font-mono text-[#64748B]">
                    ID: {t.id}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/admin/rounds/${t.id}`}
                      className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-[11px] font-bold text-white flex items-center gap-1.5"
                    >
                      <Settings2 size={12} />
                      <span>Workspace</span>
                    </Link>
                    <Link
                      href={`/admin/rounds/${t.id}/questions`}
                      className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-[11px] font-bold text-[#CBD5E1] flex items-center gap-1.5"
                    >
                      <HelpCircle size={12} />
                      <span>Questions ({t.question_count})</span>
                    </Link>
                    <Link
                      href={`/admin/rounds/${t.id}/monitoring`}
                      className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/30 text-[11px] font-bold text-rose-300 flex items-center gap-1.5"
                    >
                      <Activity size={12} />
                      <span>Live Monitor ({t.in_progress_count})</span>
                    </Link>
                    <Link
                      href={`/admin/rounds/${t.id}/results`}
                      className="px-3 py-1.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/35 border border-purple-500/40 text-[11px] font-bold text-purple-200 flex items-center gap-1.5"
                    >
                      <BarChart3 size={12} />
                      <span>Results</span>
                    </Link>
                    <button
                      onClick={() => handleDownloadFullRoundExcel(t)}
                      disabled={isExporting}
                      className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/40 text-[11px] font-bold text-[#00E5FF] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <FileSpreadsheet size={12} />
                      <span>{isExporting ? 'Exporting...' : 'Full Data & Meta (.xlsx)'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ═══ EDIT SCHEDULE & ROUND METADATA MODAL ═══ */}
      {editingTest && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
          <div className="w-full max-w-xl rounded-3xl border border-cyan-500/40 bg-[#05050A] p-6 space-y-4 text-white shadow-[0_0_50px_rgba(0,229,255,0.2)]">
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div>
                <span className="text-[10px] font-mono text-[#00E5FF] uppercase tracking-widest">
                  ROUND #{editingTest.round_number} METADATA & SCHEDULE
                </span>
                <h3 className="font-[family-name:var(--font-display)] font-extrabold text-lg text-white">
                  Edit Emergency Test Controls
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingTest(null)}
                className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/15 flex items-center justify-center text-[#94A3B8] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Title</label>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs text-white"
                    required
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Subject</label>
                  <input
                    type="text"
                    value={editSubject}
                    onChange={(e) => setEditSubject(e.target.value)}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Target Section(s)</label>
                  <select
                    value={editSection}
                    onChange={(e) => setEditSection(e.target.value)}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="ALL">All Sections (A–D)</option>
                    <option value="A">Section A</option>
                    <option value="B">Section B</option>
                    <option value="C">Section C</option>
                    <option value="D">Section D</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Duration (Minutes)</label>
                  <input
                    type="number"
                    min={1}
                    max={180}
                    value={editDuration}
                    onChange={(e) => setEditDuration(Number(e.target.value))}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Scheduled Start Time</label>
                  <input
                    type="datetime-local"
                    value={editStartTime}
                    onChange={(e) => setEditStartTime(e.target.value)}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-[#CBD5E1] uppercase block mb-1">Auto-End Time</label>
                  <input
                    type="datetime-local"
                    value={editEndTime}
                    onChange={(e) => setEditEndTime(e.target.value)}
                    className="w-full bg-black border border-white/20 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/10 text-xs cursor-pointer">
                  <span>Shuffle Qs</span>
                  <input type="checkbox" checked={editRandomizeQ} onChange={(e) => setEditRandomizeQ(e.target.checked)} className="accent-[#00E5FF]" />
                </label>
                <label className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/10 text-xs cursor-pointer">
                  <span>Shuffle Opts</span>
                  <input type="checkbox" checked={editRandomizeOpt} onChange={(e) => setEditRandomizeOpt(e.target.checked)} className="accent-[#00E5FF]" />
                </label>
                <label className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/10 text-xs cursor-pointer">
                  <span>Show Results</span>
                  <input type="checkbox" checked={editShowResults} onChange={(e) => setEditShowResults(e.target.checked)} className="accent-[#00E5FF]" />
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setEditingTest(null)}
                  className="px-4 py-2 rounded-xl bg-white/5 border border-white/15 text-xs text-[#CBD5E1] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#00E5FF] to-[#0066FF] text-black font-extrabold text-xs cursor-pointer disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
