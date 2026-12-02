import React, { useMemo } from 'react';
import { generateCurveComparison, PmAmmGreeks } from '../engine/greeksAndLvr';
import { poolValue } from '../engine/pmAmmMath';

interface CurveVisualizerProps {
  lEff: number;
  lInitial: number;
  tauYears: number;
  currentPrice: number;
  greeks: PmAmmGreeks;
}

export const CurveVisualizer: React.FC<CurveVisualizerProps> = ({
  lEff,
  lInitial,
  tauYears,
  currentPrice,
  greeks,
}) => {
  const points = useMemo(() => generateCurveComparison(lEff, tauYears, 65), [lEff, tauYears]);

  const W = 680;
  const H = 290;
  const padL = 58;
  const padR = 22;
  const padT = 22;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxY = Math.max(1, poolValue(0.5, lInitial) * 1.08);
  const xOf = (p: number) => padL + p * plotW;
  const yOf = (v: number) => padT + plotH - (Math.max(0, v) / maxY) * plotH;

  const toPath = (getter: (pt: (typeof points)[0]) => number) =>
    points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(pt.price).toFixed(1)},${yOf(getter(pt)).toFixed(1)}`)
      .join(' ');

  const pmPath = toPath((pt) => pt.pmAmmValue);
  const cpmmPath = toPath((pt) => pt.cpmmValue);
  const lmsrPath = toPath((pt) => pt.lmsrValue);

  // Area under pm-AMM curve
  const pmArea = `${pmPath} L${xOf(points[points.length - 1].price).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(points[0].price).toFixed(1)},${yOf(0).toFixed(1)} Z`;

  // Tangent line at currentPrice showing exact LP Delta: V(p) ≈ V(P0) + Δ_P * (p - P0)
  const p0 = currentPrice;
  const v0 = greeks.poolValueUsdc;
  const dp = 0.14;
  const tP1 = Math.max(0.02, p0 - dp);
  const tP2 = Math.min(0.98, p0 + dp);
  const tV1 = v0 + greeks.deltaP * (tP1 - p0);
  const tV2 = v0 + greeks.deltaP * (tP2 - p0);

  return (
    <div>
      <div className="legend-row" style={{ marginBottom: 10 }}>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#08d58b' }} />
          PREDICT pm-AMM <span className="mono">V(P) = Lₜ·φ(Φ⁻¹(P))</span>
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#f43f5e' }} />
          Uniswap CPMM (Tail LVR Bleed)
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#64748b' }} />
          LMSR Baseline
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#9945ff' }} />
          LP Delta Tangent (<span className="mono">Δ_P</span>)
        </span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        <defs>
          <linearGradient id="pmFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#08d58b" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#08d58b" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const val = maxY * frac;
          const y = yOf(val);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#1e293b" strokeDasharray="3 4" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="#64748b"
                fontSize="10.5"
                fontFamily="JetBrains Mono, monospace"
              >
                ${(val / 1000).toFixed(0)}k
              </text>
            </g>
          );
        })}

        {/* Vertical probability ticks */}
        {[0, 0.25, 0.5, 0.75, 1].map((p) => {
          const x = xOf(p);
          return (
            <g key={p}>
              <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="#1e293b" strokeOpacity="0.6" />
              <text
                x={x}
                y={H - 14}
                textAnchor="middle"
                fill="#8b9bb4"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
              >
                {(p * 100).toFixed(0)}%
              </text>
            </g>
          );
        })}

        {/* Curves */}
        <path d={pmArea} fill="url(#pmFill)" />
        <path d={lmsrPath} fill="none" stroke="#64748b" strokeWidth="1.5" strokeDasharray="2 4" opacity="0.7" />
        <path d={cpmmPath} fill="none" stroke="#f43f5e" strokeWidth="1.8" strokeDasharray="5 4" opacity="0.85" />
        <path d={pmPath} fill="none" stroke="#08d58b" strokeWidth="3" />

        {/* LP Delta Tangent Line */}
        <line
          x1={xOf(tP1)}
          y1={yOf(tV1)}
          x2={xOf(tP2)}
          y2={yOf(tV2)}
          stroke="#9945ff"
          strokeWidth="2.2"
          strokeLinecap="round"
        />

        {/* Active probability vertical guide + glowing marker */}
        <line
          x1={xOf(p0)}
          y1={yOf(v0)}
          x2={xOf(p0)}
          y2={yOf(0)}
          stroke="#08d58b"
          strokeWidth="1"
          strokeDasharray="3 3"
          opacity="0.7"
        />
        <circle cx={xOf(p0)} cy={yOf(v0)} r="9" fill="#08d58b" opacity="0.2" />
        <circle cx={xOf(p0)} cy={yOf(v0)} r="4.8" fill="#08d58b" stroke="#07090e" strokeWidth="2" />

        {/* Callout label */}
        <g transform={`translate(${Math.min(W - 190, Math.max(padL + 10, xOf(p0) + 12))}, ${Math.max(padT + 12, yOf(v0) - 34)})`}>
          <rect width="170" height="44" rx="7" fill="#0e131d" stroke="#2e3d56" />
          <text x="10" y="17" fill="#e6edf3" fontSize="11" fontWeight="600" fontFamily="JetBrains Mono, monospace">
            P={(p0 * 100).toFixed(1)}% · V=${(v0 / 1000).toFixed(1)}k
          </text>
          <text x="10" y="34" fill="#c084fc" fontSize="10.5" fontFamily="JetBrains Mono, monospace">
            Δ_P={greeks.deltaP >= 0 ? '+' : ''}{(greeks.deltaP / 1000).toFixed(1)}k · {greeks.hedgeSide}
          </text>
        </g>

        <text
          x={padL + plotW / 2}
          y={H - 1}
          textAnchor="middle"
          fill="#64748b"
          fontSize="10.5"
          fontFamily="Inter, sans-serif"
        >
          YES Outcome Probability P(YES)
        </text>
      </svg>
    </div>
  );
};
