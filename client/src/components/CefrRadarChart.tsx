import { useId, useState } from 'react';
import {
  CEFR_BANDS,
  buildRadarSegments,
  polarPoint,
  valueToRadius,
  type RadarAxis,
} from '../lib/cefrStats';

interface CefrRadarChartProps {
  axes: RadarAxis[];
  ghostValues?: ReadonlyArray<number | null> | null;
  ghostLabel?: string;
}

const VIEW_W = 360;
const VIEW_H = 320;
const CX = VIEW_W / 2;
const CY = VIEW_H / 2 + 2;
const MAX_R = 104;

export function CefrRadarChart({ axes, ghostValues, ghostLabel }: CefrRadarChartProps) {
  const filterId = useId();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const count = axes.length;
  const activeKey = selectedKey ?? hoveredKey;
  const activeAxis = activeKey ? axes.find((a) => a.key === activeKey) ?? null : null;

  const mainSeg = buildRadarSegments(
    axes.map((a) => a.value),
    CX,
    CY,
    MAX_R
  );
  const ghostSeg =
    ghostValues && ghostValues.length === count
      ? buildRadarSegments(ghostValues, CX, CY, MAX_R)
      : null;

  const validPoints = mainSeg.points.filter((p): p is NonNullable<typeof p> => p !== null);
  const fillPath =
    validPoints.length >= 3
      ? `${validPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} Z`
      : '';

  const ghostValid = ghostSeg
    ? ghostSeg.points.filter((p): p is NonNullable<typeof p> => p !== null)
    : [];
  const ghostFillPath =
    ghostValid.length >= 3
      ? `${ghostValid.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} Z`
      : '';

  const toggleSelect = (key: string) => {
    setSelectedKey((prev) => (prev === key ? null : key));
  };

  return (
    <div className="relative flex flex-col items-center">
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="w-full max-w-[360px] h-auto select-none overflow-visible"
        role="img"
        aria-label="Biểu đồ radar năng lực CEFR"
      >
        <defs>
          <filter id={filterId} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* 6 concentric CEFR rings (A1–C2) */}
        {CEFR_BANDS.map((band) => {
          const r = valueToRadius(band.upper, MAX_R);
          const pts = axes
            .map((_, i) => {
              const p = polarPoint(CX, CY, r, i, count);
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <polygon
              key={band.level}
              points={pts}
              fill="none"
              stroke="rgba(148, 163, 184, 0.22)"
              strokeWidth={band.level === 'C2' ? 1.1 : 0.75}
            />
          );
        })}

        {/* Axis spokes */}
        {axes.map((axis, i) => {
          const outer = polarPoint(CX, CY, MAX_R, i, count);
          const isStatus = axis.group === 'status';
          return (
            <line
              key={`spoke-${axis.key}`}
              x1={CX}
              y1={CY}
              x2={outer.x}
              y2={outer.y}
              stroke={isStatus ? 'rgba(34, 211, 238, 0.28)' : 'rgba(129, 140, 248, 0.26)'}
              strokeWidth={0.9}
              strokeDasharray={isStatus ? '3 3' : undefined}
            />
          );
        })}

        {/* Ring labels (A1–C2) placed along top-right spoke edge */}
        {CEFR_BANDS.map((band) => {
          const r = valueToRadius(band.upper, MAX_R);
          return (
            <text
              key={`ring-lbl-${band.level}`}
              x={CX + 5}
              y={CY - r + 3}
              fontSize="8.5"
              fill="rgba(196, 181, 253, 0.65)"
              className="font-mono pointer-events-none"
            >
              {band.level}
            </text>
          );
        })}

        {/* Ghost comparison layer */}
        {ghostSeg && (
          <g aria-label={ghostLabel || 'Phiên so sánh'}>
            {ghostFillPath && (
              <path d={ghostFillPath} fill="rgba(148, 163, 184, 0.08)" stroke="none" />
            )}
            {ghostSeg.solidEdges.map(([a, b], idx) => (
              <line
                key={`gs-${idx}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(203, 213, 225, 0.55)"
                strokeWidth={1.3}
                strokeDasharray="4 4"
              />
            ))}
            {ghostSeg.dashedBridges.map(([a, b], idx) => (
              <line
                key={`gb-${idx}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(203, 213, 225, 0.35)"
                strokeWidth={1.1}
                strokeDasharray="2 4"
              />
            ))}
            {ghostSeg.points.map((p, idx) =>
              p ? (
                <circle
                  key={`gp-${idx}`}
                  cx={p.x}
                  cy={p.y}
                  r={2.5}
                  fill="rgba(203, 213, 225, 0.65)"
                />
              ) : null
            )}
          </g>
        )}

        {/* Primary polygon (single light glow filter) */}
        <g filter={`url(#${filterId})`}>
          {fillPath && (
            <path d={fillPath} fill="rgba(99, 102, 241, 0.24)" stroke="none" />
          )}
          {mainSeg.solidEdges.map(([a, b], idx) => (
            <line
              key={`ms-${idx}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="#818cf8"
              strokeWidth={2}
              strokeLinecap="round"
            />
          ))}
        </g>

        {/* Dashed bridge across unmeasured (null) vertices */}
        {mainSeg.dashedBridges.map(([a, b], idx) => (
          <line
            key={`mb-${idx}`}
            x1={a.x}
            y1={a.y}
            x2={b.x}
            y2={b.y}
            stroke="rgba(165, 180, 252, 0.65)"
            strokeWidth={1.4}
            strokeDasharray="5 4"
          />
        ))}

        {/* Interactive vertices & labels */}
        {axes.map((axis, i) => {
          const isStatus = axis.group === 'status';
          const isActive = activeKey === axis.key;
          const pt = mainSeg.points[i];
          const labelPt = polarPoint(CX, CY, MAX_R + 28, i, count);
          const missingPt = polarPoint(CX, CY, MAX_R * 0.56, i, count);
          const anchor =
            Math.abs(labelPt.x - CX) < 12
              ? 'middle'
              : labelPt.x > CX
                ? 'start'
                : 'end';
          const dotColor = isStatus ? '#22d3ee' : '#a5b4fc';
          const labelColor = isStatus ? '#67e8f9' : '#e2e8f0';

          return (
            <g
              key={axis.key}
              className="cursor-pointer focus:outline-none"
              tabIndex={0}
              role="button"
              aria-label={`${axis.label}: ${axis.rawText}`}
              onMouseEnter={() => setHoveredKey(axis.key)}
              onMouseLeave={() => setHoveredKey((prev) => (prev === axis.key ? null : prev))}
              onClick={() => toggleSelect(axis.key)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleSelect(axis.key);
                }
              }}
            >
              {/* Larger invisible hit area for mobile taps */}
              <circle
                cx={pt ? pt.x : missingPt.x}
                cy={pt ? pt.y : missingPt.y}
                r={18}
                fill="transparent"
              />

              {pt ? (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isActive ? 5.5 : 4}
                  fill={dotColor}
                  stroke="#0f0b1e"
                  strokeWidth={1.6}
                />
              ) : (
                <g>
                  <circle
                    cx={missingPt.x}
                    cy={missingPt.y}
                    r={4.2}
                    fill="#0f0b1e"
                    stroke="rgba(165, 180, 252, 0.85)"
                    strokeWidth={1.5}
                    strokeDasharray="2 2"
                  />
                  <text
                    x={missingPt.x}
                    y={missingPt.y + 13}
                    textAnchor="middle"
                    fontSize="8.5"
                    fill="rgba(196, 181, 253, 0.78)"
                    className="pointer-events-none"
                  >
                    Chưa đo
                  </text>
                </g>
              )}

              <text
                x={labelPt.x}
                y={labelPt.y}
                textAnchor={anchor}
                dominantBaseline="middle"
                fontSize="11.5"
                fontWeight={isActive ? 700 : 600}
                fill={isActive ? '#ffffff' : labelColor}
                className="transition-colors"
              >
                {axis.label}
              </text>
              {isStatus && (
                <text
                  x={labelPt.x}
                  y={labelPt.y + 12}
                  textAnchor={anchor}
                  dominantBaseline="middle"
                  fontSize="8.5"
                  fill="rgba(103, 232, 249, 0.7)"
                  className="font-mono"
                >
                  trạng thái
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Tap / hover detail readout */}
      <div className="min-h-[2.25rem] w-full flex items-center justify-center mt-1 px-2">
        {activeAxis ? (
          <div
            className={`inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-xl border px-3 py-1.5 text-xs ${
              activeAxis.group === 'status'
                ? 'border-cyan-400/35 bg-cyan-950/50 text-cyan-100'
                : 'border-indigo-400/35 bg-indigo-950/60 text-indigo-100'
            }`}
          >
            <span className="font-semibold">{activeAxis.label}:</span>
            <span className="font-mono tabular-nums">{activeAxis.rawText}</span>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">
            Chạm hoặc rê chuột vào từng đỉnh để xem chỉ số gốc
          </p>
        )}
      </div>
    </div>
  );
}
