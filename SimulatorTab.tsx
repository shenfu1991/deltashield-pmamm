import React, { useMemo, useState } from 'react';
import { RefreshCw, ShieldCheck, TrendingUp, Activity, Layers } from 'lucide-react';
import { runBacktestSimulation } from '../engine/perpsHedgeAdapter';
import { CryptoThresholdMarket } from '../engine/solanaClient';

interface SimulatorTabProps {
  market: CryptoThresholdMarket;
}

export const SimulatorTab: React.FC<SimulatorTabProps> = ({ market }) => {
  const [depositUsdc, setDepositUsdc] = useState(50_000);
  const [volPct, setVolPct] = useState(Math.round(market.annualizedVol * 100));
  const [durationDays, setDurationDays] = useState(market.durationDays);
  const [volumeMult, setVolumeMult] = useState(2.1);
  const [rebalanceBandPct, setRebalanceBandPct] = useState(1.5);
  const [seed, setSeed] = useState(42);

  const sim = useMemo(
    () =>
      runBacktestSimulation({
        depositUsdc,
        initialSpot: market.spotPrice,
        strikePrice: market.strikePrice,
        annualizedVol: volPct / 100,
        durationDays,
        dailyVolumeMultiple: volumeMult,
        rebalanceBandPct,
        perpFeeBps: 5,
        annualFundingRate: 0.08,
        seed,
        steps: 96,
      }),
    [depositUsdc, market.spotPrice, market.strikePrice, volPct, durationDays, volumeMult, rebalanceBandPct, seed]
  );

  // Chart geometry for PnL comparison
  const W = 820;
  const H = 285;
  const padL = 64;
  const padR = 24;
  const padT = 20;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = sim.steps.flatMap((s) => [s.deltaShieldHedgedPnl, s.pmAmmUnhedgedPnl, s.cpmmUnhedgedPnl, 0]);
  const minVal = Math.min(...allVals) * 1.12;
  const maxVal = Math.max(...allVals, depositUsdc * 0.03) * 1.12;
  const span = Math.max(1, maxVal - minVal);

  const xOf = (idx: number) => padL + (idx / (sim.steps.length - 1)) * plotW;
  const yOf = (val: number) => padT + plotH - ((val - minVal) / span) * plotH;

  const linePath = (getter: (s: (typeof sim.steps)[0]) => number) =>
    sim.steps.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(getter(s)).toFixed(1)}`).join(' ');

  const hedgedPath = linePath((s) => s.deltaShieldHedgedPnl);
  const unhedgedPath = linePath((s) => s.pmAmmUnhedgedPnl);
  const cpmmPath = linePath((s) => s.cpmmUnhedgedPnl);

  // Spot & Probability sparkline
  const H2 = 120;
  const plotH2 = H2 - 28;
  const probPath = sim.steps
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${(10 + plotH2 - s.probability * plotH2).toFixed(1)}`)
    .join(' ');

  return (
    <div>
      {/* KPI Comparison Row */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">DeltaShield Hedged PnL</div>
          <div className={`kpi-value ${sim.deltaShieldFinalPnl >= 0 ? 'text-mint' : 'text-coral'}`}>
            {sim.deltaShieldFinalPnl >= 0 ? '+' : ''}${sim.deltaShieldFinalPnl.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </div>
          <div className="kpi-foot">
            Return: <span className="text-mint">{sim.deltaShieldReturnPct >= 0 ? '+' : ''}{sim.deltaShieldReturnPct.toFixed(2)}%</span>
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Unhedged pm-AMM PnL</div>
          <div className={`kpi-value ${sim.pmAmmUnhedgedFinalPnl >= 0 ? 'text-violet' : 'text-amber'}`}>
            {sim.pmAmmUnhedgedFinalPnl >= 0 ? '+' : ''}${sim.pmAmmUnhedgedFinalPnl.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </div>
          <div className="kpi-foot">Return: {sim.pmAmmReturnPct >= 0 ? '+' : ''}{sim.pmAmmReturnPct.toFixed(2)}%</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Uniswap CPMM LP PnL</div>
          <div className="kpi-value text-coral">
            {sim.cpmmUnhedgedFinalPnl >= 0 ? '+' : ''}${sim.cpmmUnhedgedFinalPnl.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </div>
          <div className="kpi-foot">Return: {sim.cpmmReturnPct.toFixed(2)}% (Tail LVR)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">PnL Variance Reduction</div>
          <div className="kpi-value text-mint">{sim.varianceReductionPct.toFixed(1)}%</div>
          <div className="kpi-foot">Max DD: {sim.maxDrawdownHedgedPct.toFixed(2)}% vs {sim.maxDrawdownUnhedgedPct.toFixed(2)}%</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Fees vs Perp Hedge Cost</div>
          <div className="kpi-value text-cyan">+${sim.totalFeesEarnedUsdc.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
          <div className="kpi-foot">
            {sim.rebalanceCount} rebalances · -${sim.totalHedgeCostUsdc.toFixed(0)} cost
          </div>
        </div>
      </div>

      {/* Main Chart Card */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-header">
          <div>
            <div className="card-title">
              <ShieldCheck size={17} className="text-mint" />
              Cumulative LP Vault PnL: DeltaShield vs Unhedged pm-AMM vs CPMM
            </div>
            <div className="card-sub">
              Market: {market.name} · Final Spot ${sim.finalSpot.toLocaleString()} · Resolution:{' '}
              <strong className={sim.outcome === 'YES' ? 'text-mint' : 'text-coral'}>{sim.outcome}</strong>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="badge badge-violet">Seed #{seed}</span>
            <button className="btn" onClick={() => setSeed((s) => s + 7)}>
              <RefreshCw size={13} /> New GBM Path
            </button>
          </div>
        </div>

        <div className="legend-row" style={{ marginBottom: 8 }}>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#08d58b' }} />
            DeltaShield (pm-AMM + Drift/Jupiter Perps Hedge)
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#9945ff' }} />
            Unhedged PREDICT pm-AMM LP
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#f43f5e' }} />
            Unhedged Uniswap CPMM LP
          </span>
        </div>

        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
          {/* Zero baseline */}
          <line
            x1={padL}
            y1={yOf(0)}
            x2={W - padR}
            y2={yOf(0)}
            stroke="#475569"
            strokeWidth="1.2"
            strokeDasharray="4 4"
          />

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = minVal + span * frac;
            const y = yOf(val);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#1e293b" strokeOpacity="0.65" />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#64748b"
                  fontSize="10.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {val >= 0 ? '+' : ''}${(val / 1000).toFixed(1)}k
                </text>
              </g>
            );
          })}

          <path d={cpmmPath} fill="none" stroke="#f43f5e" strokeWidth="1.8" strokeDasharray="3 4" opacity="0.85" />
          <path d={unhedgedPath} fill="none" stroke="#9945ff" strokeWidth="2.1" strokeDasharray="6 4" opacity="0.92" />
          <path d={hedgedPath} fill="none" stroke="#08d58b" strokeWidth="3" />

          {/* Rebalance markers on DeltaShield curve */}
          {sim.steps.map(
            (s, idx) =>
              s.rebalanced &&
              idx > 0 && (
                <circle
                  key={idx}
                  cx={xOf(idx)}
                  cy={yOf(s.deltaShieldHedgedPnl)}
                  r="2.6"
                  fill="#08d58b"
                  stroke="#07090e"
                  strokeWidth="1"
                />
              )
          )}

          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <text
              key={f}
              x={padL + f * plotW}
              y={H - 10}
              textAnchor="middle"
              fill="#8b9bb4"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
            >
              Day {(f * durationDays).toFixed(1)}
            </text>
          ))}
        </svg>

        {/* Probability Path Sub-chart */}
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
            <span>Simulated Implied YES Probability Path <span className="mono">P(Sₜ &gt; K)</span></span>
            <span className="mono text-cyan">Final P(YES): {(sim.finalProbability * 100).toFixed(1)}%</span>
          </div>
          <svg viewBox={`0 0 ${W} ${H2}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
            <line x1={padL} y1={10 + plotH2 * 0.5} x2={W - padR} y2={10 + plotH2 * 0.5} stroke="#1e293b" strokeDasharray="3 3" />
            <text x={padL - 8} y={14} textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">100%</text>
            <text x={padL - 8} y={14 + plotH2 * 0.5} textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">50%</text>
            <text x={padL - 8} y={10 + plotH2} textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">0%</text>
            <path d={probPath} fill="none" stroke="#38bdf8" strokeWidth="2" />
          </svg>
        </div>

        {/* Interactive Simulation Parameters */}
        <div className="slider-row" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}>
          <div className="control-group">
            <div className="control-label"><span>LP Vault Deposit</span><span>${(depositUsdc / 1000).toFixed(0)}k</span></div>
            <input type="range" min={10000} max={250000} step={5000} value={depositUsdc} onChange={(e) => setDepositUsdc(Number(e.target.value))} />
          </div>
          <div className="control-group">
            <div className="control-label"><span>Asset Volatility (σ)</span><span>{volPct}%</span></div>
            <input type="range" min={25} max={140} step={5} value={volPct} onChange={(e) => setVolPct(Number(e.target.value))} />
          </div>
          <div className="control-group">
            <div className="control-label"><span>Expiry Horizon (T)</span><span>{durationDays}d</span></div>
            <input type="range" min={3} max={30} step={1} value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))} />
          </div>
          <div className="control-group">
            <div className="control-label"><span>Daily Vol / TVL</span><span>{volumeMult.toFixed(1)}x</span></div>
            <input type="range" min={0.5} max={4.5} step={0.1} value={volumeMult} onChange={(e) => setVolumeMult(Number(e.target.value))} />
          </div>
          <div className="control-group">
            <div className="control-label"><span>Hedge Band</span><span>{rebalanceBandPct.toFixed(1)}%</span></div>
            <input type="range" min={0.5} max={5.0} step={0.25} value={rebalanceBandPct} onChange={(e) => setRebalanceBandPct(Number(e.target.value))} />
          </div>
        </div>
      </div>
    </div>
  );
};
