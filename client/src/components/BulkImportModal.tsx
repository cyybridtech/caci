import React, { useState, useMemo, useRef } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Ban,
  Users,
  ClipboardPaste,
  Loader2,
  Trash2,
  ShieldCheck,
  CopyX
} from 'lucide-react';
import { Member, ChurchGroup } from '../types/index.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { api } from '../services/api.ts';

interface BulkImportModalProps {
  isOpen: boolean;
  existingMembers: Member[];
  onClose: () => void;
  onImportComplete: (createdMembers: Member[]) => void;
}

type ParseStatus = 'READY' | 'REJECTED' | 'DUPLICATE';

interface ParsedContactRow {
  rowId: string;
  raw: string;
  status: ParseStatus;
  reason?: string;
  firstName: string;
  lastName: string;
  phone: string; // normalized 10-digit Ghana phone when valid
  isUnnamed: boolean;
  selected: boolean;
}

type PreviewFilter = 'ALL' | 'READY' | 'REJECTED' | 'DUPLICATE';

// Strip invisible WhatsApp LTR/RTL/zero-width formatting characters
const stripInvisible = (str: string): string =>
  str
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();

const GHANA_PHONE_REGEX = /^0(2[0-9]|5[0-9]|3[0-9])\d{7}$/;

// Match individual complete Ghana phone tokens even when separated only by spaces
const STANDALONE_GHANA_PHONE_GLOBAL = /(?:\+?\s*233[\s\-()]*0?|00233[\s\-()]*0?|(?<!\d)0)[\s\-()]*(?:[235]\d)(?:[\s\-()]*\d){7}(?!\d)/g;

const normalizeGhanaPhone = (raw: string): { phone: string | null; reason?: string } => {
  const cleanedInput = stripInvisible(raw);
  if (!cleanedInput) return { phone: null, reason: 'Empty entry' };

  if (cleanedInput.startsWith('@') || !/\d/.test(cleanedInput)) {
    return { phone: null, reason: 'WhatsApp username / name only (no phone number)' };
  }

  let digits = cleanedInput.replace(/[\s\-().]/g, '');
  if (digits.startsWith('00233')) {
    digits = '0' + digits.slice(5);
  } else if (digits.startsWith('+233')) {
    digits = '0' + digits.slice(4);
  } else if (digits.startsWith('233') && digits.length >= 12) {
    digits = '0' + digits.slice(3);
  }

  // Handle "+233 (0) 24..." -> "0024..."
  if (digits.startsWith('00') && digits.length === 11) {
    digits = digits.slice(1);
  }

  if (!/^\d+$/.test(digits)) {
    return { phone: null, reason: 'Invalid format (contains non-numeric characters)' };
  }

  if (digits.length !== 10) {
    return {
      phone: null,
      reason: `Invalid phone length (${digits.length} digits — Ghana numbers must be 10 digits)`
    };
  }

  if (!GHANA_PHONE_REGEX.test(digits)) {
    return {
      phone: null,
      reason: 'Invalid Ghana network prefix (must start with 02, 05, or 03)'
    };
  }

  return { phone: digits };
};

// Ignore obvious WhatsApp UI metadata lines (not actual contacts)
const isWhatsAppNoiseLine = (line: string): boolean => {
  const lower = line.toLowerCase();
  return (
    lower === 'you' ||
    lower === 'group admin' ||
    lower === 'admin' ||
    lower === 'view all' ||
    lower === 'add member' ||
    lower === 'invite to group via link' ||
    lower === 'available' ||
    lower === 'hey there! i am using whatsapp.' ||
    lower === 'urgent calls only' ||
    lower === 'busy' ||
    lower === 'at work' ||
    lower === 'in a meeting' ||
    /^\d+\s+members?$/.test(lower) ||
    /^view\s+all\s*\(\d+\s+more\)$/.test(lower) ||
    /^~?\s*$/.test(line)
  );
};

const isHeaderRow = (line: string): boolean => {
  const lower = line.toLowerCase();
  return (
    (lower.includes('phone') || lower.includes('contact') || lower.includes('number')) &&
    (lower.includes('name') || lower.includes('first'))
  );
};

// Match a phone-like sequence inside a single line (e.g. "Kwame Mensah - +233 24 123 4567")
const PHONE_CANDIDATE_REGEX = /(?:\+?\d[\d\s\-().]{6,}\d)/;

const splitFullName = (rawName: string): { firstName: string; lastName: string } => {
  const cleaned = stripInvisible(rawName)
    .replace(/^[~@]+/, '')
    .replace(/^[,\-–—|;:\t/]+|[,\-–—|;:\t/]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return { firstName: '', lastName: '' };
  const parts = cleaned.split(' ');
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' ')
  };
};

// Split input into individual entries.
// Handles WhatsApp header comma lists, semicolons/pipes/slashes, space-separated phone lists, AND line-by-line lists/CSVs.
const tokenizeRawInput = (rawText: string): string[] => {
  const lines = rawText.split(/\r?\n/);
  const entries: string[] = [];

  for (const rawLine of lines) {
    const line = stripInvisible(rawLine);
    if (!line || isWhatsAppNoiseLine(line) || isHeaderRow(line)) continue;

    // 1. Handle semicolon, pipe, or slash separated entries (e.g. "0241234567; 0541234567" or "Kwame 024... / Ama 054...")
    if (/[;|/]/.test(line)) {
      const parts = line.split(/[;|/]+/).map(stripInvisible).filter(Boolean);
      if (parts.length >= 2 && parts.some((p) => PHONE_CANDIDATE_REGEX.test(p))) {
        for (const part of parts) {
          if (part && !isWhatsAppNoiseLine(part)) {
            entries.push(part);
          }
        }
        continue;
      }
    }

    // 2. Count comma-separated parts to detect WhatsApp Web header strip or multi-phone CSV line
    // e.g. "+233 24 123 4567, +233 54 987 6543, ~Ama Mensah, @john, You"
    const commaParts = line.split(',').map(stripInvisible).filter(Boolean);
    if (commaParts.length >= 2) {
      const hasMultiplePhones =
        commaParts.filter((p) => PHONE_CANDIDATE_REGEX.test(p)).length >= 2;
      const looksLikeWhatsAppStrip =
        commaParts.some((p) => p.startsWith('~') || p.startsWith('@')) ||
        (commaParts.length >= 3 && hasMultiplePhones);

      if (looksLikeWhatsAppStrip || hasMultiplePhones) {
        for (const part of commaParts) {
          if (part && !isWhatsAppNoiseLine(part)) {
            entries.push(part);
          }
        }
        continue;
      }
    }

    // 3. Handle multiple Ghana phone numbers typed on a single line separated only by spaces
    // e.g. "0241234567 0541234567 0551234567"
    const phoneMatches = line.match(STANDALONE_GHANA_PHONE_GLOBAL);
    if (phoneMatches && phoneMatches.length >= 2) {
      const leftover = line.replace(STANDALONE_GHANA_PHONE_GLOBAL, '').replace(/[\s,;&|/-]+/g, '').trim();
      if (!leftover) {
        for (const match of phoneMatches) {
          entries.push(stripInvisible(match));
        }
        continue;
      }
    }

    entries.push(line);
  }

  return entries;
};

export const BulkImportModal: React.FC<BulkImportModalProps> = ({
  isOpen,
  existingMembers,
  onClose,
  onImportComplete
}) => {
  const { user } = useAuth();
  const isCellLeader = user?.role === 'CELL_LEADER';
  const assignedCell = isCellLeader ? user?.cell : null;

  const [rawText, setRawText] = useState('');
  const [defaultCell, setDefaultCell] = useState<ChurchGroup>(assignedCell || 'JOY');
  const [defaultRole, setDefaultRole] = useState<'Member' | 'First-Timer'>('Member');
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('ALL');
  const [nameOverrides, setNameOverrides] = useState<Record<string, { firstName: string; lastName: string }>>({});
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(new Set());
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<{
    createdCount: number;
    rejectedCount: number;
    duplicateCount: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Build normalized lookup of existing DB member phones
  const existingPhoneMap = useMemo(() => {
    const map = new Map<string, { name: string; code: string }>();
    for (const m of existingMembers) {
      if (!m.phone) continue;
      const norm = normalizeGhanaPhone(m.phone).phone;
      if (norm) {
        map.set(norm, {
          name: `${m.firstName} ${m.lastName}`.trim(),
          code: m.memberCode || 'CACI'
        });
      }
    }
    return map;
  }, [existingMembers]);

  // Parse entries live whenever rawText changes
  const parsedRows: ParsedContactRow[] = useMemo(() => {
    if (!rawText.trim()) return [];

    const tokens = tokenizeRawInput(rawText);
    const seenBatchPhones = new Set<string>();
    const results: ParsedContactRow[] = [];

    tokens.forEach((entry, index) => {
      const rowId = `row-${index}-${entry}`;
      const override = nameOverrides[rowId];

      // Check for CSV columns with first, last, phone (e.g. "Kwame, Mensah, 0241234567")
      const csvCols = entry.includes('\t')
        ? entry.split('\t').map(stripInvisible)
        : entry.includes(',')
        ? entry.split(',').map((c) => stripInvisible(c).replace(/^"|"$/g, ''))
        : null;

      let candidatePhoneText = '';
      let candidateNameText = '';

      if (csvCols && csvCols.length >= 2) {
        const phoneColIdx = csvCols.findIndex((c) => PHONE_CANDIDATE_REGEX.test(c));
        if (phoneColIdx !== -1) {
          candidatePhoneText = csvCols[phoneColIdx];
          candidateNameText = csvCols
            .filter((_, i) => i !== phoneColIdx)
            .filter((c) => !['JOY', 'FAITH', 'HOPE', 'LOVE', 'MEMBER', 'FIRST-TIMER', 'MALE', 'FEMALE'].includes(c.toUpperCase()))
            .filter((c) => !c.includes('@')) // skip email columns
            .join(' ');
        } else {
          // No phone column in this CSV row (e.g. username/name only)
          candidatePhoneText = '';
          candidateNameText = csvCols.join(' ');
        }
      } else {
        const phoneMatch = entry.match(PHONE_CANDIDATE_REGEX);
        if (phoneMatch) {
          candidatePhoneText = phoneMatch[0];
          candidateNameText = entry.replace(phoneMatch[0], '').trim();
        } else {
          candidatePhoneText = '';
          candidateNameText = entry;
        }
      }

      // Explicitly detect WhatsApp username handles (@username) or name-only entries
      if (!candidatePhoneText) {
        const isHandle = entry.startsWith('@') || candidateNameText.startsWith('@');
        results.push({
          rowId,
          raw: entry,
          status: 'REJECTED',
          reason: isHandle
            ? 'WhatsApp username (@handle) — no phone number'
            : 'Name only — no phone number (rejected)',
          firstName: candidateNameText.replace(/^[~@]+/, '').trim(),
          lastName: '',
          phone: '',
          isUnnamed: false,
          selected: false
        });
        return;
      }

      const normResult = normalizeGhanaPhone(candidatePhoneText);
      if (!normResult.phone) {
        results.push({
          rowId,
          raw: entry,
          status: 'REJECTED',
          reason: normResult.reason || 'Invalid phone number',
          firstName: candidateNameText.replace(/^[~@]+/, '').trim(),
          lastName: '',
          phone: candidatePhoneText,
          isUnnamed: false,
          selected: false
        });
        return;
      }

      const cleanPhone = normResult.phone;
      const splitName = splitFullName(candidateNameText);
      const isUnnamed = !splitName.firstName;
      const defaultFirst = isUnnamed ? 'Member' : splitName.firstName;
      const defaultLast = isUnnamed ? cleanPhone.slice(-4) : splitName.lastName;

      // Existing DB duplicate check
      const dbMatch = existingPhoneMap.get(cleanPhone);
      if (dbMatch) {
        results.push({
          rowId,
          raw: entry,
          status: 'DUPLICATE',
          reason: `Already in CACI: ${dbMatch.name} (${dbMatch.code})`,
          firstName: override?.firstName ?? defaultFirst,
          lastName: override?.lastName ?? defaultLast,
          phone: cleanPhone,
          isUnnamed,
          selected: false
        });
        return;
      }

      // Within-batch duplicate check
      if (seenBatchPhones.has(cleanPhone)) {
        results.push({
          rowId,
          raw: entry,
          status: 'DUPLICATE',
          reason: 'Duplicate inside pasted list',
          firstName: override?.firstName ?? defaultFirst,
          lastName: override?.lastName ?? defaultLast,
          phone: cleanPhone,
          isUnnamed,
          selected: false
        });
        return;
      }
      seenBatchPhones.add(cleanPhone);

      results.push({
        rowId,
        raw: entry,
        status: 'READY',
        firstName: override?.firstName ?? defaultFirst,
        lastName: override?.lastName ?? defaultLast,
        phone: cleanPhone,
        isUnnamed,
        selected: !deselectedIds.has(rowId)
      });
    });

    return results;
  }, [rawText, existingPhoneMap, nameOverrides, deselectedIds]);

  const counts = useMemo(() => {
    let ready = 0;
    let selected = 0;
    let rejected = 0;
    let duplicate = 0;
    for (const r of parsedRows) {
      if (r.status === 'READY') {
        ready++;
        if (r.selected) selected++;
      } else if (r.status === 'REJECTED') {
        rejected++;
      } else {
        duplicate++;
      }
    }
    return { total: parsedRows.length, ready, selected, rejected, duplicate };
  }, [parsedRows]);

  const filteredRows = useMemo(() => {
    if (previewFilter === 'ALL') return parsedRows;
    return parsedRows.filter((r) => r.status === previewFilter);
  }, [parsedRows, previewFilter]);

  if (!isOpen) return null;

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = String(ev.target?.result || '');
      setRawText(content);
      setImportSummary(null);
      setError(null);
      setNameOverrides({});
      setDeselectedIds(new Set());
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleClear = () => {
    setRawText('');
    setNameOverrides({});
    setDeselectedIds(new Set());
    setImportSummary(null);
    setError(null);
    setPreviewFilter('ALL');
  };

  const toggleRow = (rowId: string) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const updateRowName = (row: ParsedContactRow, field: 'firstName' | 'lastName', val: string) => {
    setNameOverrides((prev) => ({
      ...prev,
      [row.rowId]: {
        firstName: field === 'firstName' ? val : (prev[row.rowId]?.firstName ?? row.firstName),
        lastName: field === 'lastName' ? val : (prev[row.rowId]?.lastName ?? row.lastName)
      }
    }));
  };

  const handleImport = async () => {
    const selectedRows = parsedRows.filter((r) => r.status === 'READY' && r.selected);
    if (selectedRows.length === 0) {
      setError('No valid contacts selected to import.');
      return;
    }

    try {
      setIsImporting(true);
      setError(null);
      const res = await api.bulkCreateMembers({
        members: selectedRows.map((r) => ({
          firstName: r.firstName.trim() || 'Member',
          lastName: r.lastName.trim() || r.phone.slice(-4),
          phone: r.phone,
          churchGroup: isCellLeader && assignedCell ? assignedCell : defaultCell,
          role: defaultRole
        })),
        defaultCell: isCellLeader && assignedCell ? assignedCell : defaultCell,
        defaultRole
      });

      setImportSummary({
        createdCount: res.createdCount,
        rejectedCount: res.rejectedCount + counts.rejected,
        duplicateCount: res.duplicateCount + counts.duplicate
      });

      if (res.created.length > 0) {
        onImportComplete(res.created);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to import contacts.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-emerald-700 to-teal-700 text-white flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-white/15 rounded-2xl">
              <ClipboardPaste className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold">Smart Contact Import (WhatsApp / CSV)</h3>
              <p className="text-[11px] text-emerald-100">
                Paste from a WhatsApp group list or upload a CSV — names/usernames without a phone number are auto-rejected
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-white/15 transition cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Import Complete Banner */}
          {importSummary && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start space-x-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 mt-0.5 flex-shrink-0" />
                <div>
                  <div className="text-sm font-extrabold text-emerald-900">
                    Import Complete! Added {importSummary.createdCount} new member{importSummary.createdCount === 1 ? '' : 's'}
                  </div>
                  <div className="text-xs text-emerald-700 mt-0.5">
                    Auto-rejected (no phone / invalid): <strong>{importSummary.rejectedCount}</strong> • Skipped duplicates:{' '}
                    <strong>{importSummary.duplicateCount}</strong>
                  </div>
                </div>
              </div>
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer self-start sm:self-center"
              >
                Done
              </button>
            </div>
          )}

          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl px-4 py-3 text-xs font-semibold flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Input Area & Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700">
                  Paste WhatsApp Group List or CSV Contacts
                </label>
                <div className="flex items-center space-x-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.txt"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center space-x-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-[11px] font-bold transition cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Upload CSV / TXT</span>
                  </button>
                  {rawText && (
                    <button
                      type="button"
                      onClick={handleClear}
                      className="flex items-center space-x-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 text-slate-500 text-[11px] font-bold transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>
              <textarea
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setImportSummary(null);
                  setError(null);
                }}
                placeholder={`Examples accepted:\n+233 24 123 4567, +233 54 987 6543, ~Kwame, @john_doe\n0241234567 0541234567 (space-separated)\nKwame Mensah - 0241234567\nAma Serwaa, 055 220 0149\n0249806797\n\nAuto-rejected:\n@username (no phone number)\n~Display Name (no phone number)\n053746221 (9 digits — invalid)`}
                rows={6}
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-mono text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white transition"
              />
            </div>

            {/* Defaults Panel */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center space-x-1.5 text-xs font-extrabold text-slate-800">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Import Defaults</span>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Assign Cell Group</label>
                  <select
                    value={isCellLeader && assignedCell ? assignedCell : defaultCell}
                    disabled={isCellLeader}
                    onChange={(e) => setDefaultCell(e.target.value as ChurchGroup)}
                    className={`w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      isCellLeader ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : 'bg-white text-slate-900'
                    }`}
                  >
                    {isCellLeader && assignedCell ? (
                      <option value={assignedCell}>{assignedCell} Cell (Locked)</option>
                    ) : (
                      <>
                        <option value="JOY">Joy Cell</option>
                        <option value="FAITH">Faith Cell</option>
                        <option value="HOPE">Hope Cell</option>
                        <option value="LOVE">Love Cell</option>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Assign Role</label>
                  <select
                    value={defaultRole}
                    onChange={(e) => setDefaultRole(e.target.value as 'Member' | 'First-Timer')}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="Member">Member</option>
                    <option value="First-Timer">First-Timer (Visitor)</option>
                  </select>
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[10.5px] text-amber-800 leading-relaxed">
                <strong>Strict Protection:</strong> Entries with only a <code>@username</code> or display name (no valid 10-digit Ghana phone) are <strong>never</strong> imported.
              </div>
            </div>
          </div>

          {/* Live Summary Pills & Filter Tabs */}
          {parsedRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setPreviewFilter('ALL')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer flex items-center space-x-1.5 ${
                    previewFilter === 'ALL'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>All ({counts.total})</span>
                </button>
                <button
                  onClick={() => setPreviewFilter('READY')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer flex items-center space-x-1.5 ${
                    previewFilter === 'READY'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Ready ({counts.ready})</span>
                </button>
                <button
                  onClick={() => setPreviewFilter('REJECTED')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer flex items-center space-x-1.5 ${
                    previewFilter === 'REJECTED'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                  }`}
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>Auto-Rejected ({counts.rejected})</span>
                </button>
                <button
                  onClick={() => setPreviewFilter('DUPLICATE')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer flex items-center space-x-1.5 ${
                    previewFilter === 'DUPLICATE'
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  <CopyX className="w-3.5 h-3.5" />
                  <span>Duplicates ({counts.duplicate})</span>
                </button>
              </div>

              {/* Preview Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto max-h-72">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-slate-100 text-[10.5px] font-extrabold text-slate-600 uppercase sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2.5 w-10 text-center">Use</th>
                        <th className="px-3 py-2.5 w-28">Status</th>
                        <th className="px-3 py-2.5">First Name</th>
                        <th className="px-3 py-2.5">Last Name</th>
                        <th className="px-3 py-2.5">Phone / Raw Entry</th>
                        <th className="px-3 py-2.5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredRows.map((row) => (
                        <tr
                          key={row.rowId}
                          className={
                            row.status === 'READY'
                              ? 'bg-white hover:bg-emerald-50/30'
                              : row.status === 'REJECTED'
                              ? 'bg-rose-50/40 text-slate-500'
                              : 'bg-amber-50/40 text-slate-600'
                          }
                        >
                          <td className="px-3 py-2 text-center">
                            {row.status === 'READY' ? (
                              <input
                                type="checkbox"
                                checked={row.selected}
                                onChange={() => toggleRow(row.rowId)}
                                className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                              />
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.status === 'READY' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                Ready
                              </span>
                            )}
                            {row.status === 'REJECTED' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                Rejected
                              </span>
                            )}
                            {row.status === 'DUPLICATE' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                Duplicate
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.status === 'READY' ? (
                              <input
                                type="text"
                                value={row.firstName}
                                onChange={(e) => updateRowName(row, 'firstName', e.target.value)}
                                className="w-full min-w-[100px] px-2 py-1 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                            ) : (
                              <span className="truncate max-w-[120px] block">{row.firstName || '—'}</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.status === 'READY' ? (
                              <input
                                type="text"
                                value={row.lastName}
                                onChange={(e) => updateRowName(row, 'lastName', e.target.value)}
                                className="w-full min-w-[90px] px-2 py-1 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                            ) : (
                              <span className="truncate max-w-[120px] block">{row.lastName || '—'}</span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] font-bold text-slate-800 whitespace-nowrap">
                            {row.status === 'READY' || row.status === 'DUPLICATE' ? row.phone : row.raw}
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {row.status === 'READY' ? (
                              row.isUnnamed ? (
                                <span className="text-slate-500 italic">Unnamed (placeholder — editable)</span>
                              ) : (
                                <span className="text-emerald-700 font-semibold">Valid Ghana number</span>
                              )
                            ) : row.status === 'REJECTED' ? (
                              <span className="text-rose-700 font-semibold">{row.reason}</span>
                            ) : (
                              <span className="text-amber-700 font-semibold">{row.reason}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {parsedRows.length === 0 && !importSummary && (
            <div className="bg-slate-50 border border-dashed border-slate-300 rounded-2xl p-6 text-center space-y-1.5">
              <FileSpreadsheet className="w-7 h-7 text-slate-400 mx-auto" />
              <div className="text-xs font-bold text-slate-700">Paste your WhatsApp group contacts above to preview</div>
              <div className="text-[11px] text-slate-500">
                You'll see exactly which numbers are <strong>Ready</strong>, which <strong>@usernames / name-only</strong> entries are automatically rejected, and which are <strong>Duplicates</strong> before anything is saved.
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            {counts.total > 0 ? (
              <>
                <span className="font-extrabold text-emerald-700">{counts.selected}</span> valid contact{counts.selected === 1 ? '' : 's'} selected
                {counts.rejected > 0 && (
                  <> • <span className="font-bold text-rose-600">{counts.rejected} auto-rejected</span></>
                )}
                {counts.duplicate > 0 && (
                  <> • <span className="font-bold text-amber-600">{counts.duplicate} duplicate{counts.duplicate === 1 ? '' : 's'} skipped</span></>
                )}
              </>
            ) : (
              <span>Only valid, unique 10-digit Ghana phone numbers will be imported.</span>
            )}
          </div>

          <div className="flex items-center space-x-2 self-end sm:self-center">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={isImporting || counts.selected === 0}
              className="flex items-center space-x-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-extrabold transition shadow-sm cursor-pointer"
            >
              {isImporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Importing...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Import {counts.selected > 0 ? `${counts.selected} Valid` : 'Contacts'}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
