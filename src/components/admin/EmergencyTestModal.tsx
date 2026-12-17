'use client';

import { useState, useCallback } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase/client';
import { formatImageUrl, formatDateIST } from '@/lib/utils';
import {
  Zap, UploadCloud, Download, Play, Pause, CheckCircle2, Trash2,
  Clock, Calendar, Users, FileSpreadsheet, BarChart3, X, Plus, BookOpen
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
  question_count: number;
  attempts_total: number;
  submitted_count: number;
  in_progress_count: number;
  disqualified_count: number;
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
  const [durationMinutes, setDurationMinutes] = useState<number>(45);
  const [activateNow, setActivateNow] = useState<boolean>(false);
  const [randomizeQuestions, setRandomizeQuestions] = useState<boolean>(true);
  const [randomizeOptions, setRandomizeOptions] = useState<boolean>(true);

  const [fileName, setFileName] = useState<string>('');
  const [parsedQuestions, setParsedQuestions] = useState<any[]>([]);
  const [parsing, setParsing] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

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
      setScheduledAt(toLocalDateTimeInput(d));
      setActivateNow(true);
    } else if (preset === 'afternoon') {
      d.setHours(14, 0, 0, 0);
      setScheduledAt(toLocalDateTimeInput(d));
    } else {
      d.setHours(18, 0, 0, 0);
      setScheduledAt(toLocalDateTimeInput(d));
    }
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
          activate_now: activateNow,
          randomize_questions: randomizeQuestions,
          randomize_options: randomizeOptions,
          show_results: true,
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
              Bypasses the 1600-question Master Bank slots completely. Upload your subject Excel directly into a new round for today or any emergency slot.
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

          {/* Row 2: Target Section, Date/Time, Duration */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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
                4. Scheduled Date & Time
              </label>
              <input
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
                className="w-full bg-black text-white border border-white/20 rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-rose-400"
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
                  Now
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#CBD5E1] uppercase tracking-wider block">
                5. Duration (Minutes)
              </label>
              <input
                type="number"
                min={5}
                max={180}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full bg-black text-white border border-white/20 rounded-xl px-3 py-2 text-xs font-mono font-bold outline-none focus:border-rose-400"
              />
              <div className="flex gap-1.5 pt-1">
                {[30, 45, 60, 90].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDurationMinutes(m)}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-mono border cursor-pointer ${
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

          {/* Row 3: Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Activate Immediately</span>
                <span className="text-[10px] text-[#94A3B8]">Go Live right after upload</span>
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
                <span className="text-xs font-bold text-white block">Shuffle Questions</span>
                <span className="text-[10px] text-[#94A3B8]">Randomize order per student</span>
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
                <span className="text-xs font-bold text-white block">Shuffle Options</span>
                <span className="text-[10px] text-[#94A3B8]">Randomize MCQ choices</span>
              </div>
              <input
                type="checkbox"
                checked={randomizeOptions}
                onChange={(e) => setRandomizeOptions(e.target.checked)}
                className="accent-[#00E5FF] w-4 h-4"
              />
            </label>
          </div>

          {/* Row 4: Excel Upload Zone */}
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
                  ? `Create & Activate Now (${parsedQuestions.length} Qs)`
                  : `Create Emergency Test (${parsedQuestions.length} Qs)`}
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
  const [editingDurId, setEditingDurId] = useState<string | null>(null);
  const [durValue, setDurValue] = useState<number>(45);

  const getToken = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token || 'admin';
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
      setEditingDurId(null);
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

  const handleDownloadResultsExcel = async (test: EmergencyTestItem) => {
    setBusyId(`export-${test.id}`);
    try {
      const token = await getToken();
      const res = await fetch(`/api/admin/rounds/${test.id}/results`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load results');

      const results: any[] = data.results || [];
      if (results.length === 0) {
        toast.error('No student attempts recorded for this Emergency Test yet.');
        return;
      }

      const rankingsRows = results.map((r, idx) => ({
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
        Status: r.disqualified || r.status === 'disqualified' ? 'DISQUALIFIED' : String(r.status || '').toUpperCase(),
        Violations: r.violations ?? 0,
        'Submitted At': r.submitted_at ? formatDateIST(r.submitted_at) : 'In Progress',
      }));

      const submittedOnly = results.filter((r) => r.status === 'submitted' && !r.disqualified);
      const scores = submittedOnly.map((r) => Number(r.score || 0));
      const avgScore = scores.length > 0 ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : '0';

      const summaryRows = [
        { Metric: 'Emergency Test Title', Value: test.title },
        { Metric: 'Subject', Value: test.subject_name },
        { Metric: 'Target Section(s)', Value: test.target_section },
        { Metric: 'Total Questions', Value: test.question_count },
        { Metric: 'Total Attempts', Value: results.length },
        { Metric: 'Submitted Count', Value: submittedOnly.length },
        { Metric: 'Highest Score', Value: scores.length > 0 ? Math.max(...scores) : 0 },
        { Metric: 'Average Score', Value: avgScore },
        { Metric: 'Exported At', Value: new Date().toLocaleString('en-IN') },
      ];

      const wb = XLSX.utils.book_new();
      const wsRankings = XLSX.utils.json_to_sheet(rankingsRows);
      wsRankings['!cols'] = [
        { wch: 7 }, { wch: 16 }, { wch: 24 }, { wch: 12 }, { wch: 26 },
        { wch: 14 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 15 },
        { wch: 14 }, { wch: 11 }, { wch: 22 },
      ];
      const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
      wsSummary['!cols'] = [{ wch: 24 }, { wch: 36 }];

      XLSX.utils.book_append_sheet(wb, wsRankings, 'Emergency_Test_Results');
      XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

      const safeTitle = test.title.replace(/[^a-zA-Z0-9_-]+/g, '_');
      XLSX.writeFile(wb, `${safeTitle}_Results_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Emergency Test Excel Results downloaded!');
    } catch (err: any) {
      toast.error(err.message || 'Failed to export results');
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
            Standalone 50-question subject tests uploaded via Excel. Activate/deactivate on the day of the test and export results directly.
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
            Click <strong className="text-rose-300">New Emergency Test</strong> to upload a 50-question Excel sheet for today evening or any urgent session.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {tests.map((t) => {
            const isLive = t.status === 'live';
            const isClosed = t.status === 'closed';
            const isBusy = busyId === t.id;
            const isExporting = busyId === `export-${t.id}`;

            return (
              <div
                key={t.id}
                className="p-4 md:p-5 rounded-2xl border bg-black/75 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-all"
                style={{
                  borderColor: isLive
                    ? 'rgba(16, 185, 129, 0.5)'
                    : isClosed
                    ? 'rgba(129, 140, 248, 0.35)'
                    : 'rgba(255, 255, 255, 0.12)',
                  boxShadow: isLive ? '0 0 25px rgba(16,185,129,0.18)' : undefined,
                }}
              >
                <div className="space-y-2 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase"
                      style={{
                        background: isLive
                          ? 'rgba(16,185,129,0.2)'
                          : isClosed
                          ? 'rgba(129,140,248,0.2)'
                          : 'rgba(255,255,255,0.08)',
                        color: isLive ? '#10B981' : isClosed ? '#818CF8' : '#CBD5E1',
                        border: `1px solid ${isLive ? 'rgba(16,185,129,0.4)' : isClosed ? 'rgba(129,140,248,0.4)' : 'rgba(255,255,255,0.18)'}`,
                      }}
                    >
                      {isLive ? '🔴 LIVE NOW' : isClosed ? '✅ CLOSED' : '⏸️ DRAFT / SCHEDULED'}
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
                      {t.question_count} Qs
                    </span>
                  </div>

                  <h3 className="font-[family-name:var(--font-display)] font-bold text-base text-white truncate">
                    {t.title}
                  </h3>

                  <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-[#94A3B8]">
                    <span className="flex items-center gap-1">
                      <Clock size={12} className="text-[#00E5FF]" />
                      {t.duration_minutes} mins
                    </span>
                    {t.start_time && (
                      <span className="flex items-center gap-1">
                        <Calendar size={12} className="text-amber-300" />
                        Slot: {formatDateIST(t.start_time)}
                      </span>
                    )}
                    <span className="text-emerald-300">
                      Attempts: {t.attempts_total} (Submitted: {t.submitted_count})
                    </span>
                  </div>
                </div>

                {/* Controls */}
                <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                  {editingDurId === t.id ? (
                    <div className="flex items-center gap-1 bg-white/5 px-2 py-1 rounded-xl border border-white/15">
                      <input
                        type="number"
                        min={5}
                        max={180}
                        value={durValue}
                        onChange={(e) => setDurValue(Number(e.target.value))}
                        className="w-14 bg-black border border-white/20 rounded-lg px-2 py-1 text-xs font-mono text-white"
                      />
                      <button
                        onClick={() => handleAction(t.id, 'update_duration', { duration_minutes: durValue })}
                        disabled={isBusy}
                        className="px-2.5 py-1 rounded-lg bg-cyan-500/20 text-[#00E5FF] text-[11px] font-bold cursor-pointer"
                      >
                        Save
                      </button>
                      <button
                        onClick={() => setEditingDurId(null)}
                        className="px-2 py-1 text-[11px] text-[#94A3B8] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => {
                        setEditingDurId(t.id);
                        setDurValue(t.duration_minutes || 45);
                      }}
                      className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-[11px] font-semibold text-[#CBD5E1] cursor-pointer"
                    >
                      ⏱ Timer
                    </button>
                  )}

                  {isLive ? (
                    <>
                      <button
                        onClick={() => handleAction(t.id, 'deactivate')}
                        disabled={isBusy}
                        className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/50 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Pause size={13} />
                        <span>Deactivate</span>
                      </button>
                      <button
                        onClick={() => handleAction(t.id, 'complete')}
                        disabled={isBusy}
                        className="px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-500/50 text-indigo-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 size={13} />
                        <span>Close & Finalize</span>
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => handleAction(t.id, 'activate')}
                      disabled={isBusy}
                      className="px-3.5 py-2 rounded-xl bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-500/60 text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Play size={13} />
                      <span>{isClosed ? 'Re-Activate' : 'Activate (Go Live)'}</span>
                    </button>
                  )}

                  <Link
                    href={`/admin/rounds/${t.id}/results`}
                    className="px-3 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/35 border border-purple-500/40 text-purple-200 text-xs font-bold flex items-center gap-1.5"
                  >
                    <BarChart3 size={13} />
                    <span>Results</span>
                  </Link>

                  <button
                    onClick={() => handleDownloadResultsExcel(t)}
                    disabled={isExporting}
                    className="px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/40 text-[#00E5FF] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <FileSpreadsheet size={13} />
                    <span>{isExporting ? 'Exporting...' : 'Excel Results'}</span>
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
            );
          })}
        </div>
      )}
    </div>
  );
}
