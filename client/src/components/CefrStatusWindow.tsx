import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ArrowRight, Eye, EyeOff, Layers, ShieldCheck } from 'lucide-react';
import {
  EFFORT_THRESHOLDS,
  calcLevelProgress,
  detectWeakestSkill,
  effortToMomentum,
  formatSkillRaw,
  sigmaToStability,
  thetaToCefr,
  type RadarAxis,
  type RadarMode,
} from '../lib/cefrStats';
import {
  placementApi,
  type PlacementHistoryItem,
  type PlacementStatus,
} from '../lib/placementApi';
import { CefrRadarChart } from './CefrRadarChart';

interface CefrStatusWindowProps {
  sessions: PlacementHistoryItem[];
}

export function CefrStatusWindow({ sessions }: CefrStatusWindowProps) {
  const [status, setStatus] = useState<PlacementStatus | null>(null);
  const [mode, setMode] = useState<RadarMode>('rpg6');
  const [showGhost, setShowGhost] = useState(true);
  const [compareId, setCompareId] = useState<number | null>(null);

  useEffect(() => {
    placementApi
      .getStatus()
      .then(setStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (sessions.length >= 2) {
      setCompareId((prev) =>
        prev !== null && sessions.some((s) => s.id === prev) ? prev : sessions[1].id
      );
    } else {
      setCompareId(null);
    }
  }, [sessions]);

  const latest = sessions[0] ?? null;
  const anchorTheta = status?.anchor_theta ?? latest?.current_theta ?? null;
  const anchorCefr =
    status?.anchor_cefr ?? latest?.estimated_cefr ?? (anchorTheta !== null ? thetaToCefr(anchorTheta) : null);
  const sigma = status?.effective_sigma ?? null;
  const isStale = Boolean(status?.is_stale);
  const effort = status?.effort_progress ?? null;
  const momentum = useMemo(() => effortToMomentum(effort), [effort]);
  const stabilityValue = sigma !== null ? sigmaToStability(sigma) : null;
  const progress = anchorTheta !== null ? calcLevelProgress(anchorTheta) : null;

  const scores = latest?.skill_scores ?? null;
  const weakest = useMemo(() => detectWeakestSkill(scores), [scores]);

  const axes = useMemo<RadarAxis[]>(() => {
    const core: RadarAxis[] = [
      {
        key: 'listening',
        label: 'Nghe',
        value: scores?.listening ?? null,
        rawText: formatSkillRaw(scores?.listening),
        group: 'cefr',
      },
      {
        key: 'reading',
        label: 'Đọc',
        value: scores?.reading ?? null,
        rawText: formatSkillRaw(scores?.reading),
        group: 'cefr',
      },
      {
        key: 'grammar',
        label: 'Ngữ pháp',
        value: scores?.grammar ?? null,
        rawText: formatSkillRaw(scores?.grammar),
        group: 'cefr',
      },
      {
        key: 'vocab',
        label: 'Từ vựng',
        value: scores?.vocab ?? null,
        rawText: formatSkillRaw(scores?.vocab),
        group: 'cefr',
      },
    ];
    if (mode === 'cat4') return core;

    const vocabCount = Math.max(0, effort?.new_vocab_7d ?? 0);
    const segCount = Math.max(0, effort?.new_segments ?? 0);
    const readCount = Math.max(0, effort?.new_readings ?? 0);

    return [
      core[0],
      core[1],
      {
        key: 'stability',
        label: 'Độ vững',
        value: stabilityValue,
        rawText:
          sigma !== null
            ? `σ = ${sigma.toFixed(2)} / 0.55 (${stabilityValue!.toFixed(2)}/6.5)`
            : 'Chưa đo',
        group: 'status',
      },
      core[2],
      core[3],
      {
        key: 'momentum',
        label: 'Đà học',
        value: effort ? momentum.value : null,
        rawText: effort
          ? `${vocabCount} từ · ${segCount} câu · ${readCount} bài (${Math.round(momentum.ratio * 100)}%)`
          : 'Chưa có dữ liệu',
        group: 'status',
      },
    ];
  }, [effort, mode, momentum.ratio, momentum.value, scores, sigma, stabilityValue]);

  const compareSession = useMemo(
    () => (compareId !== null ? sessions.find((s) => s.id === compareId) ?? null : null),
    [compareId, sessions]
  );

  const ghostValues = useMemo(() => {
    if (!showGhost || !compareSession || sessions.length < 2) return null;
    const gs = compareSession.skill_scores ?? null;
    const core = [
      gs?.listening ?? null,
      gs?.reading ?? null,
      gs?.grammar ?? null,
      gs?.vocab ?? null,
    ];
    if (mode === 'cat4') return core;
    return [core[0], core[1], null, core[2], core[3], null];
  }, [compareSession, mode, sessions.length, showGhost]);

  if (!status && !latest) return null;

  const effortBars = [
    {
      key: 'vocab',
      label: 'Từ 7 ngày',
      value: Math.max(0, effort?.new_vocab_7d ?? 0),
      target: EFFORT_THRESHOLDS.new_vocab_7d,
      ratio: momentum.vocabRatio,
    },
    {
      key: 'segments',
      label: 'Câu nghe',
      value: Math.max(0, effort?.new_segments ?? 0),
      target: EFFORT_THRESHOLDS.new_segments,
      ratio: momentum.segmentRatio,
    },
    {
      key: 'readings',
      label: 'Bài đọc',
      value: Math.max(0, effort?.new_readings ?? 0),
      target: EFFORT_THRESHOLDS.new_readings,
      ratio: momentum.readingRatio,
    },
  ];

  return (
    <section className="rounded-3xl border border-indigo-400/25 bg-[#0f0b1e]/95 text-slate-100 shadow-[0_0_40px_-12px_rgba(99,102,241,0.35)] backdrop-blur-md p-4 sm:p-6 space-y-5">
      {/* Header: Rank + EXP + sigma + passive */}
      <div className="space-y-3 border-b border-indigo-300/15 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-[10px] font-mono uppercase tracking-[0.2em] text-cyan-300/80">
              System Window · Status
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl sm:text-2xl font-bold font-mono tracking-tight text-white tabular-nums">
                {anchorCefr && anchorTheta !== null
                  ? `RANK ${anchorCefr} · ${anchorTheta.toFixed(2)}`
                  : 'RANK CHƯA ĐO'}
              </h2>
              {sigma !== null && (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold border tabular-nums ${
                    isStale
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                      : 'border-cyan-400/35 bg-cyan-500/10 text-cyan-200'
                  }`}
                >
                  {isStale ? (
                    <AlertTriangle className="w-3 h-3" />
                  ) : (
                    <ShieldCheck className="w-3 h-3" />
                  )}
                  σ = {sigma.toFixed(2)}
                </span>
              )}
            </div>
          </div>

          {status && (
            <p className="text-xs font-mono text-slate-300/85 tabular-nums">
              Passive: <span className="text-cyan-300">{status.passive_theta.toFixed(2)}</span>{' '}
              <span className="text-slate-400">(độ tin {status.passive_confidence.toFixed(2)})</span>
            </p>
          )}
        </div>

        {progress && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-300 tabular-nums">
              <span>
                EXP {progress.nextLevel ? `→ ${progress.nextLevel}` : 'MAX'}
              </span>
              <span className="text-indigo-200">{progress.percent}%</span>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-400 to-cyan-300 transition-all duration-500"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left column: Radar chart & controls */}
        <div className="lg:col-span-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-indigo-300/20 bg-white/5 p-0.5">
              {(
                [
                  ['rpg6', '6 trục RPG'],
                  ['cat4', '4 trục CEFR'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setMode(value)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                    mode === value
                      ? 'bg-indigo-500/80 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {value === 'rpg6' && <Layers className="w-3 h-3" />}
                  {label}
                </button>
              ))}
            </div>

            {sessions.length >= 2 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowGhost((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                    showGhost
                      ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                      : 'border-white/15 bg-white/5 text-slate-400'
                  }`}
                >
                  {showGhost ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  So sánh
                </button>
                <select
                  aria-label="Chọn phiên so sánh"
                  value={compareId ?? ''}
                  onChange={(e) => setCompareId(e.target.value ? Number(e.target.value) : null)}
                  className="rounded-lg border border-white/15 bg-[#16112b] px-2 py-1 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-cyan-400/50"
                >
                  {sessions.slice(1).map((s) => {
                    const d = s.completed_at
                      ? new Date(s.completed_at * 1000).toLocaleDateString('vi-VN', {
                          day: '2-digit',
                          month: '2-digit',
                        })
                      : `#${s.id}`;
                    return (
                      <option key={s.id} value={s.id}>
                        {s.mode} · {d} ({s.current_theta.toFixed(1)})
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-indigo-300/15 bg-white/[0.02] p-2 sm:p-3">
            <CefrRadarChart
              axes={axes}
              ghostValues={ghostValues}
              ghostLabel={compareSession ? `So sánh phiên #${compareSession.id}` : undefined}
            />
          </div>
        </div>

        {/* Right column: Stats + Effort Gate + System notice */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-2xl border border-indigo-300/15 bg-white/[0.03] p-3.5 space-y-2.5">
            <p className="text-[11px] font-mono uppercase tracking-wider text-indigo-200/80">
              Chỉ số chi tiết
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {axes.map((axis) => (
                <div
                  key={axis.key}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2"
                >
                  <span
                    className={`text-xs font-medium ${
                      axis.group === 'status' ? 'text-cyan-300' : 'text-slate-200'
                    }`}
                  >
                    {axis.label}
                  </span>
                  <span className="text-[11px] font-mono text-slate-300 tabular-nums text-right">
                    {axis.value === null
                      ? 'Chưa đo'
                      : axis.group === 'cefr'
                        ? `${thetaToCefr(axis.value)} · ${axis.value.toFixed(2)}`
                        : axis.key === 'stability' && sigma !== null
                          ? `σ ${sigma.toFixed(2)}`
                          : `${Math.round(momentum.ratio * 100)}%`}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Effort Gate progress bars */}
          <div className="rounded-2xl border border-cyan-400/20 bg-cyan-950/15 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-cyan-300">
                <Activity className="w-3.5 h-3.5" />
                Effort Gate
              </p>
              <span className="text-[10px] font-mono text-slate-400">mốc mở kiểm tra nhanh</span>
            </div>
            <div className="space-y-2">
              {effortBars.map((bar) => (
                <div key={bar.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-slate-300">{bar.label}</span>
                    <span className="text-cyan-200">
                      {bar.value} / {bar.target}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-500"
                      style={{ width: `${Math.round(bar.ratio * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* System notice for weakest skill */}
          {weakest && (
            <div className="rounded-2xl border border-indigo-400/30 bg-indigo-950/40 px-3.5 py-3 flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0">
                <p className="text-[10px] font-mono uppercase tracking-wider text-indigo-300/85">
                  Thông báo hệ thống
                </p>
                <p className="text-xs text-slate-100 mt-0.5">{weakest.hint}</p>
              </div>
              <Link
                to={weakest.to}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold transition-colors shrink-0"
              >
                <span>{weakest.cta}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
