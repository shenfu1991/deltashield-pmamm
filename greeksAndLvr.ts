/**
 * pm-AMM LP Greeks, LVR Uniformity Analytics & Cross-Asset Perp Delta
 *
 * Under Paradigm's Gaussian Score Dynamics:
 *   P_t = Φ(Z_t / (σ√(T - t)))
 *   V(P, t) = L_eff(t) * φ(Φ⁻¹(P))
 *
 * Key analytical derivatives (exact by Envelope Theorem):
 *   Δ_P = ∂V/∂P = x*(P) - y*(P) = -L_eff * Φ⁻¹(P)
 *   Γ_P = ∂²V/∂P² = -L_eff / φ(Φ⁻¹(P))
 *   lvr(P, t) = -(1/2) * Γ_P * (φ(z)² / (T - t)) = V(P, t) / (2 * (T - t))
 *
 * For crypto-threshold prediction markets (S_T > K, where Z_t = ln(S_t / K)):
 *   ∂P/∂S = φ(z) / (S * σ * √(T - t))
 *   Δ_S = ∂V/∂S = Δ_P * (∂P/∂S) = -(z * V(P, t)) / (S * σ * √(T - t))
 *
 * Offsetting Perpetual Futures hedge size (in base asset units, e.g. SOL, BTC, ETH):
 *   Q_perp = -Δ_S = +(z * V(P, t)) / (S * σ * √(T - t))
 */

import { effectiveLiquidity, normalCdf, normalInvCdf, normalPdf, poolValue, reservesAtPrice } from './pmAmmMath';

export interface MarketDynamicsParams {
  /** Initial liquidity parameter L_0 */
  lInitial: number;
  /** Fraction of market lifetime elapsed t/T ∈ [0, 0.99] */
  timeFractionElapsed: number;
  /** Total market lifetime T in years (e.g., 7/365 for 1-week market) */
  totalDurationYears: number;
  /** Current YES probability P ∈ (0.005, 0.995) */
  price: number;
  /** Current underlying asset spot/perp price S (e.g. SOL = $215) */
  spotPrice: number;
  /** Binary market strike K (e.g. $220) */
  strikePrice: number;
  /** Annualized implied volatility σ of the underlying asset (e.g. 0.75 = 75%) */
  annualizedVol: number;
}

export interface PmAmmGreeks {
  price: number;
  zScore: number;
  lEff: number;
  poolValueUsdc: number;
  reserveYes: number;
  reserveNo: number;
  /** Probability Delta ∂V/∂P (in USDC per +1.00 move in P) */
  deltaP: number;
  /** Probability Gamma ∂²V/∂P² (always negative = short convexity) */
  gammaP: number;
  /** Underlying spot/perp delta ∂V/∂S (in base asset units, e.g. SOL) */
  deltaSpot: number;
  /** Required Perp position Q_perp = -Δ_S to achieve delta-neutrality (in base asset units) */
  targetPerpSizeUnits: number;
  /** Target Perp notional USD = Q_perp * S */
  targetPerpNotionalUsd: number;
  /** Direction of the offsetting perp hedge */
  hedgeSide: 'LONG' | 'SHORT' | 'NEUTRAL';
  /** Instantaneous LVR rate (USDC per day) */
  lvrDailyUsdc: number;
  /** Instantaneous LVR as annualized % of current pool value (uniform across all P!) */
  lvrAnnualizedPct: number;
  /** Instantaneous LVR ratio lvr / V(P) = 1 / (2 * (T - t)) — strictly independent of P */
  lvrToValueRatio: number;
  /** Time decay Theta (USDC per day) */
  thetaDailyUsdc: number;
  /** Implied break-even daily trading volume (USDC) at 2% fee to offset LVR */
  breakevenDailyVolumeUsdc: number;
}

export function computePmAmmGreeks(params: MarketDynamicsParams): PmAmmGreeks {
  const p = Math.min(0.995, Math.max(0.005, params.price));
  const z = normalInvCdf(p);
  const phi = normalPdf(z);
  const lEff = effectiveLiquidity(params.lInitial, params.timeFractionElapsed);
  const v = poolValue(p, lEff);
  const { reserveYes, reserveNo } = reservesAtPrice(p, lEff);

  const tauYears = Math.max(1 / (365 * 24), params.totalDurationYears * (1 - params.timeFractionElapsed));
  const sqrtTau = Math.sqrt(tauYears);

  // Probability Greeks
  const deltaP = -lEff * z; // = reserveYes - reserveNo
  const gammaP = -lEff / Math.max(1e-9, phi);

  // Chain rule to underlying asset S: ∂P/∂S = φ(z) / (S * σ * √τ)
  const dPdS = phi / Math.max(1e-9, params.spotPrice * params.annualizedVol * sqrtTau);
  const deltaSpot = deltaP * dPdS; // = -(z * V) / (S * σ * √τ)

  // Offsetting perp position Q_perp = -Δ_S
  const targetPerpSizeUnits = -deltaSpot;
  const targetPerpNotionalUsd = targetPerpSizeUnits * params.spotPrice;
  const hedgeSide: 'LONG' | 'SHORT' | 'NEUTRAL' =
    Math.abs(targetPerpNotionalUsd) < 1 ? 'NEUTRAL' : targetPerpSizeUnits > 0 ? 'LONG' : 'SHORT';

  // Uniform LVR: lvr(P, t) = V(P, t) / (2 * τ)
  const lvrAnnualizedUsdc = v / (2 * tauYears);
  const lvrDailyUsdc = lvrAnnualizedUsdc / 365;
  const lvrToValueRatio = 1 / (2 * tauYears);
  const lvrAnnualizedPct = lvrToValueRatio * 100;

  // Dynamic pm-AMM time decay ∂V/∂t = -V / (2 * τ)
  const thetaDailyUsdc = -lvrDailyUsdc;

  // At 2% swap fee (50% to LP or protocol share — assume 1% net LP fee accrual or 2% total fee)
  const breakevenDailyVolumeUsdc = lvrDailyUsdc / 0.01;

  return {
    price: p,
    zScore: z,
    lEff,
    poolValueUsdc: v,
    reserveYes,
    reserveNo,
    deltaP,
    gammaP,
    deltaSpot,
    targetPerpSizeUnits,
    targetPerpNotionalUsd,
    hedgeSide,
    lvrDailyUsdc,
    lvrAnnualizedPct,
    lvrToValueRatio,
    thetaDailyUsdc,
    breakevenDailyVolumeUsdc,
  };
}

/**
 * Implied binary probability from Black-Scholes / Gaussian score dynamics:
 *   P(S_T > K) = Φ( (ln(S / K) - 0.5 * σ² * τ) / (σ * √τ) )
 */
export function impliedProbabilityFromSpot(
  spotPrice: number,
  strikePrice: number,
  annualizedVol: number,
  tauYears: number
): number {
  const safeTau = Math.max(1e-6, tauYears);
  const denom = Math.max(1e-9, annualizedVol * Math.sqrt(safeTau));
  const d2 = (Math.log(Math.max(1e-9, spotPrice) / Math.max(1e-9, strikePrice)) - 0.5 * annualizedVol * annualizedVol * safeTau) / denom;
  return Math.min(0.995, Math.max(0.005, normalCdf(d2)));
}

/**
 * Compare normalized pool value curves across P ∈ (0.02, 0.98):
 *   1. pm-AMM: V(P) = φ(Φ⁻¹(P)) / φ(0)   (normalized to 1 at P=0.5)
 *   2. Constant-Product (Uniswap CPMM): V(P) = 2 * √(P * (1 - P))
 *   3. LMSR: V(P) = 1 - H_2(P)  (binary entropy-derived cost profile; liquidity depth P(1-P))
 */
export interface CurveComparisonPoint {
  price: number;
  pmAmmValue: number;
  cpmmValue: number;
  lmsrValue: number;
  pmAmmLvrRate: number;
  cpmmLvrRate: number;
  deltaP: number;
}

export function generateCurveComparison(lEff: number, tauYears: number, steps = 49): CurveComparisonPoint[] {
  const points: CurveComparisonPoint[] = [];
  const vMax = poolValue(0.5, lEff);
  const cpmmScale = vMax; // Matched initial capital at P = 0.5

  for (let i = 0; i < steps; i++) {
    const p = 0.02 + (0.96 * i) / (steps - 1);
    const z = normalInvCdf(p);
    const phi = normalPdf(z);

    // 1. pm-AMM pool value & uniform LVR rate (per unit value)
    const pmAmmVal = lEff * phi;
    const pmAmmLvrRate = 1 / (2 * tauYears); // CONSTANT across all P!

    // 2. CPMM (Uniswap x*y=k) value for binary tokens: V_cpmm(P) = 2 * sqrt(k * P * (1-P))
    // Normalized to match V(0.5) = vMax => V_cpmm(P) = 2 * vMax * sqrt(P*(1-P))
    const cpmmVal = 2 * cpmmScale * Math.sqrt(p * (1 - p));
    // CPMM gamma = -V_cpmm / (4 * P² * (1-P)²), instantaneous var of P = φ(z)² / τ
    // So LVR_cpmm / V_cpmm = φ(z)² / (8 * τ * P² * (1-P)²) — EXPLODES near 0 and 1!
    const cpmmLvrRate = (phi * phi) / (8 * tauYears * Math.pow(p * (1 - p), 2));

    // 3. LMSR effective liquidity value proxy (concave around 0.5)
    const h = -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
    const lmsrVal = vMax * h;

    points.push({
      price: Number(p.toFixed(4)),
      pmAmmValue: pmAmmVal,
      cpmmValue: cpmmVal,
      lmsrValue: lmsrVal,
      pmAmmLvrRate,
      cpmmLvrRate: Math.min(cpmmLvrRate, pmAmmLvrRate * 12), // cap for chart readability
      deltaP: -lEff * z,
    });
  }
  return points;
}
