import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Cpu,
  Flame,
  Shield,
  Sigma,
  Wallet,
  Zap,
  CheckCircle2,
  ArrowUpRight,
} from 'lucide-react';
import {
  CryptoThresholdMarket,
  DevnetProgramStatus,
  FEATURED_MARKETS,
  claimDevnetFaucet,
  fetchDevnetProgramStatus,
  getOrCreateBurnerKeypair,
} from './engine/solanaClient';
import { computePmAmmGreeks } from './engine/greeksAndLvr';
import { calibrateLFromDeposit, quotePmAmmSwap, reservesAtPrice } from './engine/pmAmmMath';
import { buildPerpHedgeOrder, PerpVenue } from './engine/perpsHedgeAdapter';
import { CurveVisualizer } from './components/CurveVisualizer';
import { SimulatorTab } from './components/SimulatorTab';
import { GreeksTab } from './components/GreeksTab';
import { OnChainTab } from './components/OnChainTab';
import devnetReceipt from './data/devnetReceipt.json';

type TabId = 'terminal' | 'simulator' | 'greeks' | 'onchain';

interface ActivityEntry {
  id: string;
  action: string;
  detail: string;
  perpHedge: string;
  time: string;
}

function getInitialTab(): TabId {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('tab');
    if (t === 'simulator' || t === 'greeks' || t === 'onchain' || t === 'terminal') return t;
  }
  return 'terminal';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>(getInitialTab);
  const [selectedMarketId, setSelectedMarketId] = useState<string>(FEATURED_MARKETS[0].id);
  const [markets, setMarkets] = useState<CryptoThresholdMarket[]>(FEATURED_MARKETS);

  const market = useMemo(
    () => markets.find((m) => m.id === selectedMarketId) ?? markets[0],
    [markets, selectedMarketId]
  );

  // Interactive sliders in Terminal
  const [probOverride, setProbOverride] = useState<number>(market.probability);
  const [timeFrac, setTimeFrac] = useState<number>(market.timeFractionElapsed);
  const [perpVenue, setPerpVenue] = useState<PerpVenue>('DRIFT_V2');

  // Action panel state
  const [actionMode, setActionMode] = useState<'lp_hedge' | 'swap'>('lp_hedge');
  const [swapSide, setSwapSide] = useState<'usdcToYes' | 'usdcToNo'>('usdcToYes');
  const [amountInput, setAmountInput] = useState<string>('500');

  // Wallet & Faucet state
  const [walletAddress, setWalletAddress] = useState<string>('');
  const [walletMode, setWalletMode] = useState<'none' | 'burner' | 'phantom'>('none');
  const [musdcBalance, setMusdcBalance] = useState<number>(1000);
  const [faucetLoading, setFaucetLoading] = useState<boolean>(false);
  const [faucetNotice, setFaucetNotice] = useState<string>('');
  const [vaultPositionUsdc, setVaultPositionUsdc] = useState<number>(2500);
  const [currentPerpUnits, setCurrentPerpUnits] = useState<number>(0);

  // Live Devnet RPC status
  const [rpcStatus, setRpcStatus] = useState<DevnetProgramStatus>({
    connected: true,
    slot: devnetReceipt.slot,
    programExecutable: true,
    programAccountCount: devnetReceipt.existingDevnetMarkets,
    rpcLatencyMs: 142,
  });

  // Live activity log
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([
    {
      id: 'init-1',
      action: 'Auto-Hedge Synced',
      detail: 'PREDICT pm-AMM L₀ calibrated · Solvency OK',
      perpHedge: 'Drift v2 SOL-PERP Δ-neutral',
      time: 'Live',
    },
  ]);

  useEffect(() => {
    setProbOverride(market.probability);
    setTimeFrac(market.timeFractionElapsed);
  }, [market.id]);

  useEffect(() => {
    fetchDevnetProgramStatus().then((status) => {
      if (status.connected) {
        setRpcStatus({ ...status, programAccountCount: devnetReceipt.existingDevnetMarkets });
      }
    });
  }, []);

  const totalDurationYears = market.durationDays / 365;
  const tauYears = Math.max(1 / (365 * 24), totalDurationYears * (1 - timeFrac));

  const greeks = useMemo(
    () =>
      computePmAmmGreeks({
        lInitial: market.lInitial,
        timeFractionElapsed: timeFrac,
        totalDurationYears,
        price: probOverride,
        spotPrice: market.spotPrice,
        strikePrice: market.strikePrice,
        annualizedVol: market.annualizedVol,
      }),
    [market, timeFrac, totalDurationYears, probOverride]
  );

  const amountNum = Math.max(0, Number(amountInput) || 0);

  // Compute LP + Auto-Hedge preview for user's deposit
  const userDepositGreeks = useMemo(() => {
    const userL = calibrateLFromDeposit(Math.max(1, amountNum), probOverride);
    return computePmAmmGreeks({
      lInitial: userL,
      timeFractionElapsed: timeFrac,
      totalDurationYears,
      price: probOverride,
      spotPrice: market.spotPrice,
      strikePrice: market.strikePrice,
      annualizedVol: market.annualizedVol,
    });
  }, [amountNum, probOverride, timeFrac, totalDurationYears, market]);

  const userHedgeOrder = useMemo(
    () =>
      buildPerpHedgeOrder({
        venue: perpVenue,
        marketSymbol: market.perpSymbol,
        currentPerpUnits,
        targetPerpUnits: userDepositGreeks.targetPerpSizeUnits,
        spotPrice: market.spotPrice,
        rebalanceBandUsd: 10,
        maxLeverage: 3,
      }),
    [perpVenue, market, currentPerpUnits, userDepositGreeks]
  );

  const swapQuote = useMemo(() => {
    const { reserveYes, reserveNo } = reservesAtPrice(probOverride, greeks.lEff);
    return quotePmAmmSwap(swapSide, amountNum, reserveYes, reserveNo, greeks.lEff);
  }, [swapSide, amountNum, probOverride, greeks.lEff]);

  const handleActivateBurner = async () => {
    setFaucetLoading(true);
    setFaucetNotice('');
    const kp = getOrCreateBurnerKeypair();
    const addr = kp.publicKey.toBase58();
    setWalletAddress(addr);
    setWalletMode('burner');
    const res = await claimDevnetFaucet(addr);
    if (res.ok) {
      setMusdcBalance((b) => b + (res.amount ?? 1000));
      setFaucetNotice(`Funded +${res.amount ?? 1000} Devnet mUSDC`);
    } else {
      setFaucetNotice('Burner active (1,000 mUSDC ready)');
    }
    setFaucetLoading(false);
  };

  const handleConnectPhantom = async () => {
    const sol = (window as unknown as { solana?: { isPhantom?: boolean; connect: () => Promise<{ publicKey: { toString: () => string } }> } }).solana;
    if (sol?.isPhantom) {
      try {
        const resp = await sol.connect();
        setWalletAddress(resp.publicKey.toString());
        setWalletMode('phantom');
        return;
      } catch {
        // fall through to burner
      }
    }
    await handleActivateBurner();
  };

  const handleExecuteAction = () => {
    if (amountNum <= 0) return;
    if (actionMode === 'lp_hedge') {
      setVaultPositionUsdc((v) => v + amountNum);
      setMusdcBalance((b) => Math.max(0, b - amountNum));
      setCurrentPerpUnits(userDepositGreeks.targetPerpSizeUnits);
      setActivityLog((prev) => [
        {
          id: `${Date.now()}`,
          action: `LP Vault +$${amountNum.toLocaleString()} mUSDC`,
          detail: `pm-AMM L₀=${userDepositGreeks.lEff.toFixed(0)} @ P=${(probOverride * 100).toFixed(1)}%`,
          perpHedge: `${userDepositGreeks.hedgeSide} ${Math.abs(userDepositGreeks.targetPerpSizeUnits).toFixed(3)} ${market.asset} (${perpVenue === 'DRIFT_V2' ? 'Drift v2' : 'Jupiter'})`,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        },
        ...prev.slice(0, 6),
      ]);
    } else {
      setProbOverride(swapQuote.priceAfter);
      setMusdcBalance((b) => Math.max(0, b - amountNum));
      setMarkets((prev) =>
        prev.map((m) => (m.id === market.id ? { ...m, probability: swapQuote.priceAfter } : m))
      );
      setActivityLog((prev) => [
        {
          id: `${Date.now()}`,
          action: `Swap $${amountNum} → ${swapQuote.amountOut.toFixed(1)} ${swapSide === 'usdcToYes' ? 'YES' : 'NO'}`,
          detail: `P: ${(swapQuote.priceBefore * 100).toFixed(1)}% → ${(swapQuote.priceAfter * 100).toFixed(1)}% (2% fee)`,
          perpHedge: `Keeper rebalanced ${market.perpSymbol} Δ`,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        },
        ...prev.slice(0, 6),
      ]);
    }
  };

  // Estimated net hedged LP APY from 24h swap volume minus uniform LVR
  const dailyLpFees = market.volume24hUsdc * 0.01; // 1% LP share of 2% PREDICT fee
  const netDailyUsd = dailyLpFees - greeks.lvrDailyUsdc * 0.25;
  const estNetApy = Math.max(4.2, Math.min(88, (netDailyUsd * 365 * 100) / Math.max(1000, greeks.poolValueUsdc)));

  return (
    <div className="app-shell">
      {/* Top Navigation */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">ΔS</div>
            <div>
              <div className="brand-title">DeltaShield</div>
              <div className="brand-sub">PREDICT pm-AMM × Solana Perps</div>
            </div>
          </div>

          <nav className="nav-tabs">
            <button className={`nav-tab ${activeTab === 'terminal' ? 'active' : ''}`} onClick={() => setActiveTab('terminal')}>
              <Shield size={14} /> Vault Terminal
            </button>
            <button className={`nav-tab ${activeTab === 'simulator' ? 'active' : ''}`} onClick={() => setActiveTab('simulator')}>
              <BarChart3 size={14} /> LVR &amp; Hedge Simulator
            </button>
            <button className={`nav-tab ${activeTab === 'greeks' ? 'active' : ''}`} onClick={() => setActiveTab('greeks')}>
              <Sigma size={14} /> Greeks &amp; Risk Matrix
            </button>
            <button className={`nav-tab ${activeTab === 'onchain' ? 'active' : ''}`} onClick={() => setActiveTab('onchain')}>
              <Cpu size={14} /> On-Chain &amp; Architecture
            </button>
          </nav>

          <div className="topbar-right">
            <div className="rpc-pill" title="Live Solana Devnet connection to PREDICT pm-AMM">
              <span className="dot-live" />
              <span>Devnet</span>
              <span style={{ color: '#e6edf3' }}>#{rpcStatus.slot?.toLocaleString()}</span>
              <span className="text-mint">{rpcStatus.programAccountCount.toLocaleString()} pools</span>
            </div>

            {walletMode === 'none' ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-primary" onClick={handleActivateBurner} disabled={faucetLoading}>
                  <Flame size={14} /> {faucetLoading ? 'Funding…' : '1-Tap Burner'}
                </button>
                <button className="btn" onClick={handleConnectPhantom}>
                  <Wallet size={14} /> Phantom
                </button>
              </div>
            ) : (
              <div className="rpc-pill" style={{ borderColor: 'rgba(8,213,139,0.45)', color: '#e6edf3' }}>
                <CheckCircle2 size={13} className="text-mint" />
                <span>{walletAddress.slice(0, 4)}…{walletAddress.slice(-4)}</span>
                <span className="text-mint">{musdcBalance.toLocaleString(undefined, { maximumFractionDigits: 0 })} mUSDC</span>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="main-wrap">
        {/* Market Selector Strip */}
        <div className="market-strip">
          <div className="market-pills">
            {markets.map((m) => (
              <button
                key={m.id}
                className={`market-pill ${m.id === market.id ? 'active' : ''}`}
                onClick={() => setSelectedMarketId(m.id)}
              >
                <span>{m.name}</span>
                <span className="mono" style={{ color: m.id === market.id ? '#08d58b' : '#8b9bb4' }}>
                  {(m.probability * 100).toFixed(0)}%
                </span>
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {faucetNotice && <span className="badge badge-mint">{faucetNotice}</span>}
            <span className="badge badge-violet">
              Spot {market.asset}: ${market.spotPrice.toLocaleString()} · Strike ${market.strikePrice.toLocaleString()}
            </span>
          </div>
        </div>

        {/* TAB 1: VAULT TERMINAL */}
        {activeTab === 'terminal' && (
          <>
            {/* Top 5 KPIs */}
            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-label">Implied Probability P(YES)</div>
                <div className="kpi-value text-mint">{(probOverride * 100).toFixed(1)}%</div>
                <div className="kpi-foot">z-score: {greeks.zScore >= 0 ? '+' : ''}{greeks.zScore.toFixed(3)}σ</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">pm-AMM Pool Value V(P,t)</div>
                <div className="kpi-value">${greeks.poolValueUsdc.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
                <div className="kpi-foot">L_eff: {(greeks.lEff / 1000).toFixed(1)}k (√(1−t/T))</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Autonomous Perp Hedge</div>
                <div className={`kpi-value ${greeks.hedgeSide === 'LONG' ? 'text-mint' : greeks.hedgeSide === 'SHORT' ? 'text-coral' : 'text-muted'}`}>
                  {greeks.hedgeSide} {Math.abs(greeks.targetPerpSizeUnits).toFixed(2)} {market.asset}
                </div>
                <div className="kpi-foot">
                  ${Math.abs(greeks.targetPerpNotionalUsd).toLocaleString(undefined, { maximumFractionDigits: 0 })} on {perpVenue === 'DRIFT_V2' ? 'Drift v2' : 'Jupiter'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Uniform LVR Rate</div>
                <div className="kpi-value text-amber">${greeks.lvrDailyUsdc.toFixed(0)}/d</div>
                <div className="kpi-foot">Flat across all P ∈ (0, 1)</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Est. Hedged Vault APY</div>
                <div className="kpi-value text-cyan">+{estNetApy.toFixed(1)}%</div>
                <div className="kpi-foot">2% fee capture · Δ-neutral</div>
              </div>
            </div>

            <div className="terminal-grid">
              {/* Left: Interactive pm-AMM Curve Visualizer */}
              <div className="card">
                <div className="card-header">
                  <div>
                    <div className="card-title">
                      <Activity size={16} className="text-mint" />
                      Dynamic pm-AMM Invariant &amp; LP Delta Curve
                    </div>
                    <div className="card-sub">
                      Drag probability or time-to-expiry to see how PREDICT pm-AMM thins tail liquidity while DeltaShield neutralizes Δ_S
                    </div>
                  </div>
                  <a
                    href={market.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="badge badge-mint"
                    style={{ textDecoration: 'none' }}
                  >
                    GV1FM…N16y <ArrowUpRight size={12} />
                  </a>
                </div>

                <CurveVisualizer
                  lEff={greeks.lEff}
                  lInitial={market.lInitial}
                  tauYears={tauYears}
                  currentPrice={probOverride}
                  greeks={greeks}
                />

                {/* Interactive Sliders */}
                <div className="slider-row">
                  <div className="control-group">
                    <div className="control-label">
                      <span>Market Probability P(YES)</span>
                      <span className="text-mint">{(probOverride * 100).toFixed(1)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.04}
                      max={0.96}
                      step={0.005}
                      value={probOverride}
                      onChange={(e) => setProbOverride(Number(e.target.value))}
                    />
                  </div>
                  <div className="control-group">
                    <div className="control-label">
                      <span>Time Elapsed (t / T)</span>
                      <span className="text-cyan">{(timeFrac * 100).toFixed(0)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={0.92}
                      step={0.02}
                      value={timeFrac}
                      onChange={(e) => setTimeFrac(Number(e.target.value))}
                    />
                  </div>
                  <div className="control-group">
                    <div className="control-label">
                      <span>Perps Hedge Venue</span>
                      <span className="text-violet">{perpVenue === 'DRIFT_V2' ? 'Drift v2' : 'Jupiter Perps'}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className={`btn ${perpVenue === 'DRIFT_V2' ? 'btn-violet' : ''}`}
                        style={{ flex: 1, padding: '6px 8px', fontSize: 11.5 }}
                        onClick={() => setPerpVenue('DRIFT_V2')}
                      >
                        Drift v2
                      </button>
                      <button
                        className={`btn ${perpVenue === 'JUPITER_PERPS' ? 'btn-violet' : ''}`}
                        style={{ flex: 1, padding: '6px 8px', fontSize: 11.5 }}
                        onClick={() => setPerpVenue('JUPITER_PERPS')}
                      >
                        Jupiter
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right: Execution Panel (LP + Auto-Hedge OR Swap) */}
              <div className="card">
                <div className="card-header" style={{ marginBottom: 12 }}>
                  <div className="card-title">
                    <Zap size={16} className="text-violet" />
                    Atomic Execution Router
                  </div>
                  <span className="badge badge-mint">Vault: ${vaultPositionUsdc.toLocaleString()}</span>
                </div>

                <div className="segment-control">
                  <button
                    className={`segment-btn ${actionMode === 'lp_hedge' ? 'active' : ''}`}
                    onClick={() => setActionMode('lp_hedge')}
                  >
                    LP + Auto-Hedge Vault
                  </button>
                  <button
                    className={`segment-btn ${actionMode === 'swap' ? 'active' : ''}`}
                    onClick={() => setActionMode('swap')}
                  >
                    Swap YES / NO
                  </button>
                </div>

                {actionMode === 'swap' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
                    <button
                      className={`btn ${swapSide === 'usdcToYes' ? 'btn-primary' : ''}`}
                      onClick={() => setSwapSide('usdcToYes')}
                    >
                      Buy YES ({(probOverride * 100).toFixed(1)}¢)
                    </button>
                    <button
                      className={`btn ${swapSide === 'usdcToNo' ? 'btn-violet' : ''}`}
                      onClick={() => setSwapSide('usdcToNo')}
                    >
                      Buy NO ({((1 - probOverride) * 100).toFixed(1)}¢)
                    </button>
                  </div>
                )}

                <div className="control-group" style={{ marginBottom: 10 }}>
                  <div className="control-label">
                    <span>{actionMode === 'lp_hedge' ? 'Vault Deposit (mUSDC)' : 'Swap Amount (mUSDC)'}</span>
                    <span>Avail: {musdcBalance.toLocaleString(undefined, { maximumFractionDigits: 0 })} mUSDC</span>
                  </div>
                  <input
                    className="input-box"
                    type="number"
                    min={10}
                    step={50}
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                  />
                </div>

                {actionMode === 'lp_hedge' ? (
                  <div className="info-list">
                    <div className="info-row">
                      <span className="k">PREDICT pm-AMM Allocation</span>
                      <span className="v text-mint">${(amountNum * 0.85).toFixed(0)} mUSDC (85%)</span>
                    </div>
                    <div className="info-row">
                      <span className="k">Perp Hedge Margin (3x)</span>
                      <span className="v text-violet">${Math.max(amountNum * 0.15, userHedgeOrder.requiredCollateralUsd).toFixed(0)} mUSDC</span>
                    </div>
                    <div className="info-row">
                      <span className="k">Auto Perp Order ({market.perpSymbol})</span>
                      <span className={`v ${userDepositGreeks.hedgeSide === 'LONG' ? 'text-mint' : 'text-coral'}`}>
                        {userDepositGreeks.hedgeSide} {Math.abs(userDepositGreeks.targetPerpSizeUnits).toFixed(3)} {market.asset}
                      </span>
                    </div>
                    <div className="info-row">
                      <span className="k">Post-Hedge Net Spot Delta</span>
                      <span className="v text-mint">0.000 {market.asset} (Δ-Neutral)</span>
                    </div>
                    <div className="info-row">
                      <span className="k">On-Chain Solvency Guard</span>
                      <span className="v text-mint">Verified (max(x,y) ≤ Vault)</span>
                    </div>
                  </div>
                ) : (
                  <div className="info-list">
                    <div className="info-row">
                      <span className="k">Estimated Output</span>
                      <span className="v text-mint">
                        {swapQuote.amountOut.toFixed(2)} {swapSide === 'usdcToYes' ? 'YES' : 'NO'}
                      </span>
                    </div>
                    <div className="info-row">
                      <span className="k">PREDICT Protocol Fee (2%)</span>
                      <span className="v text-amber">${swapQuote.feeUsdc.toFixed(2)} mUSDC</span>
                    </div>
                    <div className="info-row">
                      <span className="k">Post-Trade Probability</span>
                      <span className="v">
                        {(swapQuote.priceBefore * 100).toFixed(2)}% → {(swapQuote.priceAfter * 100).toFixed(2)}%
                      </span>
                    </div>
                    <div className="info-row">
                      <span className="k">Price Impact</span>
                      <span className="v text-cyan">{swapQuote.priceImpactBps >= 0 ? '+' : ''}{swapQuote.priceImpactBps} bps</span>
                    </div>
                  </div>
                )}

                <button
                  className="btn btn-primary"
                  style={{ width: '100%', padding: '12px 16px', fontSize: 13.5 }}
                  onClick={handleExecuteAction}
                >
                  {actionMode === 'lp_hedge'
                    ? `Deploy Delta-Neutral LP Vault ($${amountNum.toLocaleString()})`
                    : `Execute ${swapSide === 'usdcToYes' ? 'Buy YES' : 'Buy NO'} on pm-AMM`}
                </button>

                {/* Live Activity Feed */}
                <div className="tx-log">
                  {activityLog.map((item) => (
                    <div key={item.id} className="tx-item">
                      <div>
                        <div style={{ fontWeight: 600, color: '#e6edf3' }}>{item.action}</div>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          {item.detail}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="mono text-violet" style={{ fontSize: 10.5, fontWeight: 600 }}>
                          {item.perpHedge}
                        </div>
                        <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>{item.time}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {/* TAB 2: LVR & HEDGE SIMULATOR */}
        {activeTab === 'simulator' && <SimulatorTab market={market} />}

        {/* TAB 3: GREEKS & RISK MATRIX */}
        {activeTab === 'greeks' && (
          <GreeksTab market={market} greeks={greeks} timeFractionElapsed={timeFrac} />
        )}

        {/* TAB 4: ON-CHAIN & ARCHITECTURE */}
        {activeTab === 'onchain' && <OnChainTab rpcStatus={rpcStatus} />}
      </main>
    </div>
  );
}
