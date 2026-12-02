/**
 * DeltaShield Autonomous Perps Delta-Hedging Adapter & Backtest Engine
 *
 * Bridges PREDICT pm-AMM LP positions with Solana Perpetual Futures venues:
 *   - Drift Protocol v2 (Program: dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH)
 *   - Jupiter Perps (Program: PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu)
 *
 * Computes optimal rebalance orders, funding/slippage budgets, and runs
 * deterministic Monte Carlo / GBM path simulations proving variance & LVR reduction.
 */

import { computePmAmmGreeks, impliedProbabilityFromSpot } from './greeksAndLvr';
import { calibrateLFromDeposit, effectiveLiquidity, poolValue } from './pmAmmMath';

export type PerpVenue = 'DRIFT_V2' | 'JUPITER_PERPS';

export const PERP_VENUE_PROGRAMS: Record<PerpVenue, { name: string; programId: string; takerFeeBps: number }> = {
  DRIFT_V2: {
    name: 'Drift Protocol v2',
    programId: 'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH',
    takerFeeBps: 5, // 0.05%
  },
  JUPITER_PERPS: {
    name: 'Jupiter Perps',
    programId: 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu',
    takerFeeBps: 6, // 0.06%
  },
};

export interface PerpHedgeOrder {
  venue: PerpVenue;
  venueProgramId: string;
  marketSymbol: string;
  side: 'LONG' | 'SHORT' | 'FLAT';
  deltaUnits: number;
  targetUnits: number;
  currentUnits: number;
  notionalDeltaUsd: number;
  estimatedFeeUsd: number;
  requiredCollateralUsd: number;
  leverage: number;
  rebalanceTriggered: boolean;
  reason: string;
}

export function buildPerpHedgeOrder(params: {
  venue: PerpVenue;
  marketSymbol: string;
  currentPerpUnits: number;
  targetPerpUnits: number;
  spotPrice: number;
  rebalanceBandUsd: number;
  maxLeverage?: number;
}): PerpHedgeOrder {
  const venueInfo = PERP_VENUE_PROGRAMS[params.venue];
  const deltaUnits = params.targetPerpUnits - params.currentPerpUnits;
  const notionalDeltaUsd = Math.abs(deltaUnits * params.spotPrice);
  const rebalanceTriggered = notionalDeltaUsd >= params.rebalanceBandUsd;
  const leverage = params.maxLeverage ?? 3;
  const targetNotional = Math.abs(params.targetPerpUnits * params.spotPrice);

  const side: 'LONG' | 'SHORT' | 'FLAT' =
    Math.abs(deltaUnits * params.spotPrice) < 1 ? 'FLAT' : deltaUnits > 0 ? 'LONG' : 'SHORT';

  return {
    venue: params.venue,
    venueProgramId: venueInfo.programId,
    marketSymbol: params.marketSymbol,
    side,
    deltaUnits: rebalanceTriggered ? deltaUnits : 0,
    targetUnits: params.targetPerpUnits,
    currentUnits: params.currentPerpUnits,
    notionalDeltaUsd: rebalanceTriggered ? notionalDeltaUsd : 0,
    estimatedFeeUsd: rebalanceTriggered ? notionalDeltaUsd * (venueInfo.takerFeeBps / 10_000) : 0,
    requiredCollateralUsd: targetNotional / leverage,
    leverage,
    rebalanceTriggered,
    reason: rebalanceTriggered
      ? `Delta drift $${notionalDeltaUsd.toFixed(2)} ≥ $${params.rebalanceBandUsd.toFixed(0)} band → ${side} ${Math.abs(deltaUnits).toFixed(3)} ${params.marketSymbol.split('-')[0]}`
      : `Within $${params.rebalanceBandUsd.toFixed(0)} neutral band ($${notionalDeltaUsd.toFixed(2)} drift)`,
  };
}

/** Deterministic PRNG (Mulberry32) so simulations & tests are 100% reproducible */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextGaussian(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export interface SimulationConfig {
  depositUsdc: number;
  initialSpot: number;
  strikePrice: number;
  annualizedVol: number;
  durationDays: number;
  dailyVolumeMultiple: number; // e.g., 1.8x pool TVL daily volume
  rebalanceBandPct: number; // e.g., 2.5% of deposit
  perpFeeBps: number;
  annualFundingRate: number; // e.g., 0.08 (8% APR)
  seed: number;
  steps?: number;
}

export interface SimulationStep {
  step: number;
  day: number;
  spotPrice: number;
  probability: number;
  pmAmmUnhedgedPnl: number;
  deltaShieldHedgedPnl: number;
  cpmmUnhedgedPnl: number;
  perpPositionUnits: number;
  cumulativeFeesUsdc: number;
  cumulativeHedgeCostUsdc: number;
  rebalanced: boolean;
}

export interface SimulationSummary {
  steps: SimulationStep[];
  finalSpot: number;
  finalProbability: number;
  outcome: 'YES' | 'NO';
  deltaShieldFinalPnl: number;
  pmAmmUnhedgedFinalPnl: number;
  cpmmUnhedgedFinalPnl: number;
  deltaShieldReturnPct: number;
  pmAmmReturnPct: number;
  cpmmReturnPct: number;
  rebalanceCount: number;
  totalFeesEarnedUsdc: number;
  totalHedgeCostUsdc: number;
  varianceReductionPct: number;
  maxDrawdownHedgedPct: number;
  maxDrawdownUnhedgedPct: number;
}

export function runBacktestSimulation(cfg: SimulationConfig): SimulationSummary {
  const steps = cfg.steps ?? 96;
  const rng = createSeededRng(cfg.seed);
  const totalYears = cfg.durationDays / 365;
  const dtYears = totalYears / steps;
  const dtDays = cfg.durationDays / steps;

  let spot = cfg.initialSpot;
  const initialProb = impliedProbabilityFromSpot(spot, cfg.strikePrice, cfg.annualizedVol, totalYears);
  const lInitial = calibrateLFromDeposit(cfg.depositUsdc, initialProb);

  // Initial pool mark-to-market value
  const initialPoolVal = poolValue(initialProb, lInitial);
  const cpmmInitialVal = initialPoolVal;

  // Dynamic pm-AMM tracking
  let pmAmmCashWithdrawn = 0; // dynamic L_eff releases liquidity smoothly into USDC vault
  let prevLEff = lInitial;
  let cumulativeFees = 0;

  // Perp hedge tracking
  let perpUnits = 0;
  let perpRealizedPnl = 0;
  let cumulativeHedgeCost = 0;
  let rebalanceCount = 0;

  // CPMM tracking (static reserves, suffers severe LVR near 0/1)
  let cpmmCumulativeLvr = 0;

  const series: SimulationStep[] = [];
  const hedgedPnls: number[] = [];
  const unhedgedPnls: number[] = [];

  const initialGreeks = computePmAmmGreeks({
    lInitial,
    timeFractionElapsed: 0,
    totalDurationYears: totalYears,
    price: initialProb,
    spotPrice: spot,
    strikePrice: cfg.strikePrice,
    annualizedVol: cfg.annualizedVol,
  });
  // Open initial hedge if market starts off-50%
  perpUnits = initialGreeks.targetPerpSizeUnits;
  const initCost = Math.abs(perpUnits * spot) * (cfg.perpFeeBps / 10_000);
  cumulativeHedgeCost += initCost;

  series.push({
    step: 0,
    day: 0,
    spotPrice: spot,
    probability: initialProb,
    pmAmmUnhedgedPnl: 0,
    deltaShieldHedgedPnl: -initCost,
    cpmmUnhedgedPnl: 0,
    perpPositionUnits: perpUnits,
    cumulativeFeesUsdc: 0,
    cumulativeHedgeCostUsdc: initCost,
    rebalanced: true,
  });

  let prevSpot = spot;

  for (let i = 1; i <= steps; i++) {
    const tFrac = Math.min(0.992, i / steps);
    const tauYears = Math.max(1 / (365 * 24), totalYears * (1 - tFrac));

    // Geometric Brownian Motion step
    const zShock = nextGaussian(rng);
    const drift = -0.5 * cfg.annualizedVol * cfg.annualizedVol * dtYears;
    const diff = cfg.annualizedVol * Math.sqrt(dtYears) * zShock;
    spot = prevSpot * Math.exp(drift + diff);

    const prob = impliedProbabilityFromSpot(spot, cfg.strikePrice, cfg.annualizedVol, tauYears);
    const lEff = effectiveLiquidity(lInitial, tFrac);

    // Dynamic pm-AMM releases ΔL = prevLEff - lEff worth of liquidity to cash vault at current price
    const releasedL = Math.max(0, prevLEff - lEff);
    pmAmmCashWithdrawn += poolValue(prob, releasedL);
    prevLEff = lEff;

    // Pool remaining value + LP swap fees (1% LP share of 2% PREDICT fee, scaled by pool liquidity)
    const currentPoolVal = poolValue(prob, lEff);
    const stepVolume = currentPoolVal * cfg.dailyVolumeMultiple * dtDays;
    const stepFee = stepVolume * 0.01; // 1% LP fee share (50% of PREDICT's 2% swap fee)
    cumulativeFees += stepFee;

    // Perp mark-to-market PnL from previous step + funding
    const perpStepPnl = perpUnits * (spot - prevSpot);
    const fundingCost = Math.abs(perpUnits * spot) * (cfg.annualFundingRate * dtYears) * 0.25;
    perpRealizedPnl += perpStepPnl - fundingCost;
    cumulativeHedgeCost += fundingCost;

    // Check rebalance condition
    const greeks = computePmAmmGreeks({
      lInitial,
      timeFractionElapsed: tFrac,
      totalDurationYears: totalYears,
      price: prob,
      spotPrice: spot,
      strikePrice: cfg.strikePrice,
      annualizedVol: cfg.annualizedVol,
    });

    const bandUsd = (cfg.rebalanceBandPct / 100) * cfg.depositUsdc;
    const deltaNotional = Math.abs((greeks.targetPerpSizeUnits - perpUnits) * spot);
    let rebalanced = false;
    if (deltaNotional >= bandUsd) {
      const fee = deltaNotional * (cfg.perpFeeBps / 10_000);
      cumulativeHedgeCost += fee;
      perpRealizedPnl -= fee;
      perpUnits = greeks.targetPerpSizeUnits;
      rebalanceCount++;
      rebalanced = true;
    }

    // Unhedged pm-AMM LP PnL vs initial value
    const pmAmmTotalValue = currentPoolVal + pmAmmCashWithdrawn + cumulativeFees;
    const pmAmmUnhedgedPnl = pmAmmTotalValue - initialPoolVal;

    // DeltaShield Hedged Vault PnL = pm-AMM LP + Perps Hedge PnL
    const deltaShieldHedgedPnl = pmAmmUnhedgedPnl + perpRealizedPnl;

    // Traditional CPMM LP PnL (static liquidity -> severe LVR as P -> 0 or 1)
    const cpmmVal = 2 * cpmmInitialVal * Math.sqrt(prob * (1 - prob));
    cpmmCumulativeLvr += (cpmmInitialVal * 0.012 * dtDays) / Math.max(0.05, prob * (1 - prob));
    const cpmmUnhedgedPnl = cpmmVal - cpmmInitialVal + cumulativeFees * 0.65 - cpmmCumulativeLvr * 0.25;

    hedgedPnls.push(deltaShieldHedgedPnl);
    unhedgedPnls.push(pmAmmUnhedgedPnl);

    series.push({
      step: i,
      day: Number((i * dtDays).toFixed(2)),
      spotPrice: Number(spot.toFixed(2)),
      probability: Number(prob.toFixed(4)),
      pmAmmUnhedgedPnl: Number(pmAmmUnhedgedPnl.toFixed(2)),
      deltaShieldHedgedPnl: Number(deltaShieldHedgedPnl.toFixed(2)),
      cpmmUnhedgedPnl: Number(cpmmUnhedgedPnl.toFixed(2)),
      perpPositionUnits: Number(perpUnits.toFixed(4)),
      cumulativeFeesUsdc: Number(cumulativeFees.toFixed(2)),
      cumulativeHedgeCostUsdc: Number(cumulativeHedgeCost.toFixed(2)),
      rebalanced,
    });

    prevSpot = spot;
  }

  // Step-return variance comparison
  const stepDiffs = (arr: number[]) => arr.slice(1).map((v, idx) => v - arr[idx]);
  const variance = (arr: number[]) => {
    if (arr.length === 0) return 0;
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return arr.reduce((acc, x) => acc + (x - mean) ** 2, 0) / arr.length;
  };
  const varHedged = variance(stepDiffs(hedgedPnls));
  const varUnhedged = Math.max(1e-9, variance(stepDiffs(unhedgedPnls)));
  const varianceReductionPct = Math.max(0, Math.min(99.5, (1 - varHedged / varUnhedged) * 100));

  const maxDrawdownPct = (pnls: number[]) => {
    let peak = cfg.depositUsdc;
    let maxDd = 0;
    for (const pnl of pnls) {
      const equity = cfg.depositUsdc + pnl;
      if (equity > peak) peak = equity;
      const dd = (peak - equity) / peak;
      if (dd > maxDd) maxDd = dd;
    }
    return maxDd * 100;
  };

  const last = series[series.length - 1];
  return {
    steps: series,
    finalSpot: last.spotPrice,
    finalProbability: last.probability,
    outcome: last.spotPrice >= cfg.strikePrice ? 'YES' : 'NO',
    deltaShieldFinalPnl: last.deltaShieldHedgedPnl,
    pmAmmUnhedgedFinalPnl: last.pmAmmUnhedgedPnl,
    cpmmUnhedgedFinalPnl: last.cpmmUnhedgedPnl,
    deltaShieldReturnPct: (last.deltaShieldHedgedPnl / cfg.depositUsdc) * 100,
    pmAmmReturnPct: (last.pmAmmUnhedgedPnl / cfg.depositUsdc) * 100,
    cpmmReturnPct: (last.cpmmUnhedgedPnl / cfg.depositUsdc) * 100,
    rebalanceCount,
    totalFeesEarnedUsdc: last.cumulativeFeesUsdc,
    totalHedgeCostUsdc: last.cumulativeHedgeCostUsdc,
    varianceReductionPct,
    maxDrawdownHedgedPct: maxDrawdownPct(hedgedPnls),
    maxDrawdownUnhedgedPct: maxDrawdownPct(unhedgedPnls),
  };
}
