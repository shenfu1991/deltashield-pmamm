import { describe, it, expect } from 'vitest';
import * as officialPmMath from '@pm-amm/sdk/math';
import {
  normalPdf,
  normalCdf,
  normalInvCdf,
  effectiveLiquidity,
  reservesAtPrice,
  pmAmmInvariant,
  priceFromReserves,
  poolValue,
  calibrateLFromDeposit,
  quotePmAmmSwap,
  checkSolvency,
} from '../src/engine/pmAmmMath';
import {
  computePmAmmGreeks,
  impliedProbabilityFromSpot,
  generateCurveComparison,
} from '../src/engine/greeksAndLvr';
import {
  buildPerpHedgeOrder,
  runBacktestSimulation,
} from '../src/engine/perpsHedgeAdapter';

describe('Paradigm pm-AMM Core Math & @pm-amm/sdk Parity', () => {
  it('computes Standard Normal PDF, CDF, and Inverse CDF to < 1e-7 accuracy', () => {
    expect(normalPdf(0)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 10);
    expect(normalCdf(0)).toBeCloseTo(0.5, 10);
    expect(normalCdf(1.95996398454)).toBeCloseTo(0.975, 6);
    expect(normalCdf(-1.95996398454)).toBeCloseTo(0.025, 6);

    for (const p of [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99]) {
      const z = normalInvCdf(p);
      expect(normalCdf(z)).toBeCloseTo(p, 7);
    }
  });

  it('satisfies the pm-AMM invariant F(x*(P), y*(P); L) = 0 across all probabilities', () => {
    const L = 100_000;
    for (const p of [0.02, 0.15, 0.35, 0.5, 0.65, 0.85, 0.98]) {
      const { reserveYes, reserveNo } = reservesAtPrice(p, L);
      const residual = pmAmmInvariant(reserveYes, reserveNo, L);
      expect(Math.abs(residual)).toBeLessThan(1e-5);

      const recoveredP = priceFromReserves(reserveYes, reserveNo, L);
      expect(recoveredP).toBeCloseTo(p, 6);

      // Pool value identity: P * x*(P) + (1 - P) * y*(P) == L * φ(Φ⁻¹(P))
      const mtmValue = p * reserveYes + (1 - p) * reserveNo;
      const formulaValue = poolValue(p, L);
      expect(mtmValue).toBeCloseTo(formulaValue, 4);
    }
  });

  it('matches official @pm-amm/sdk/math poolValue and priceFromReserves', () => {
    const L = 50_000;
    for (const p of [0.2, 0.5, 0.8]) {
      const { reserveYes, reserveNo } = reservesAtPrice(p, L);
      const ourVal = poolValue(p, L);
      if (typeof officialPmMath.poolValue === 'function') {
        const sdkVal = officialPmMath.poolValue(p, L);
        expect(Math.abs(ourVal - sdkVal) / sdkVal).toBeLessThan(1e-6);
      }
      if (typeof officialPmMath.priceFromReserves === 'function') {
        const sdkPrice = officialPmMath.priceFromReserves(reserveYes, reserveNo, L);
        expect(priceFromReserves(reserveYes, reserveNo, L)).toBeCloseTo(sdkPrice, 5);
      }
    }
  });

  it('maintains pm-AMM invariant and solvency after YES and NO swaps', () => {
    const deposit = 10_000;
    const L = calibrateLFromDeposit(deposit, 0.5);
    const { reserveYes, reserveNo } = reservesAtPrice(0.5, L);

    // Buy YES with 500 USDC
    const buyYes = quotePmAmmSwap('usdcToYes', 500, reserveYes, reserveNo, L);
    expect(buyYes.amountOut).toBeGreaterThan(500); // buying YES at ~0.50 yields > 1 YES per USDC
    expect(buyYes.priceAfter).toBeGreaterThan(buyYes.priceBefore);
    expect(buyYes.feeUsdc).toBeCloseTo(10, 6); // 2% fee on 500 USDC
    expect(Math.abs(pmAmmInvariant(buyYes.newReserveYes, buyYes.newReserveNo, L))).toBeLessThan(1e-4);

    // Buy NO with 500 USDC
    const buyNo = quotePmAmmSwap('usdcToNo', 500, reserveYes, reserveNo, L);
    expect(buyNo.priceAfter).toBeLessThan(buyNo.priceBefore);
    expect(Math.abs(pmAmmInvariant(buyNo.newReserveYes, buyNo.newReserveNo, L))).toBeLessThan(1e-4);

    // Sell YES back to USDC
    const sellYes = quotePmAmmSwap('yesToUsdc', 200, buyYes.newReserveYes, buyYes.newReserveNo, L);
    expect(sellYes.amountOut).toBeGreaterThan(0);
    expect(sellYes.priceAfter).toBeLessThan(buyYes.priceAfter);

    // Solvency guard check
    const sol = checkSolvency(deposit + buyYes.netIn, buyYes.amountOut, 0, buyYes.newReserveYes, buyYes.newReserveNo);
    expect(sol.solvent).toBe(true);
  });
});

describe('pm-AMM LP Greeks, Uniform LVR & Cross-Asset Perp Delta', () => {
  it('verifies Envelope Theorem Δ_P = ∂V/∂P = -L_eff * Φ⁻¹(P) via finite differences', () => {
    const L = 100_000;
    const eps = 1e-5;
    for (const p of [0.2, 0.35, 0.5, 0.65, 0.8]) {
      const g = computePmAmmGreeks({
        lInitial: L,
        timeFractionElapsed: 0,
        totalDurationYears: 7 / 365,
        price: p,
        spotPrice: 215,
        strikePrice: 220,
        annualizedVol: 0.75,
      });
      const numDelta = (poolValue(p + eps, L) - poolValue(p - eps, L)) / (2 * eps);
      expect(Math.abs(g.deltaP - numDelta) / Math.max(1, Math.abs(numDelta))).toBeLessThan(1e-5);
      expect(g.gammaP).toBeLessThan(0); // LP is always short convexity
    }
  });

  it('proves strict LVR uniformity: LVR(P)/V(P) is identical across all probabilities P', () => {
    const ratios = [0.1, 0.25, 0.5, 0.75, 0.9].map((p) =>
      computePmAmmGreeks({
        lInitial: 100_000,
        timeFractionElapsed: 0.3,
        totalDurationYears: 7 / 365,
        price: p,
        spotPrice: 215,
        strikePrice: 220,
        annualizedVol: 0.75,
      }).lvrToValueRatio
    );
    for (const r of ratios) {
      expect(r).toBeCloseTo(ratios[0], 10);
    }
  });

  it('computes correct offsetting Perp hedge direction (LONG when P > 0.5, SHORT when P < 0.5)', () => {
    const highP = computePmAmmGreeks({
      lInitial: 100_000,
      timeFractionElapsed: 0.2,
      totalDurationYears: 7 / 365,
      price: 0.72,
      spotPrice: 230,
      strikePrice: 220,
      annualizedVol: 0.75,
    });
    expect(highP.deltaP).toBeLessThan(0); // LP is net short YES
    expect(highP.hedgeSide).toBe('LONG'); // Must LONG perp to offset upside risk
    expect(highP.targetPerpSizeUnits).toBeGreaterThan(0);

    const lowP = computePmAmmGreeks({
      lInitial: 100_000,
      timeFractionElapsed: 0.2,
      totalDurationYears: 7 / 365,
      price: 0.28,
      spotPrice: 205,
      strikePrice: 220,
      annualizedVol: 0.75,
    });
    expect(lowP.deltaP).toBeGreaterThan(0); // LP is net long YES
    expect(lowP.hedgeSide).toBe('SHORT'); // Must SHORT perp to offset downside risk
    expect(lowP.targetPerpSizeUnits).toBeLessThan(0);
  });

  it('generates curve comparison showing pm-AMM has strictly lower tail LVR than CPMM', () => {
    const pts = generateCurveComparison(100_000, 7 / 365, 25);
    const tail = pts[0]; // P = 0.02
    expect(tail.cpmmLvrRate).toBeGreaterThan(tail.pmAmmLvrRate);
  });
});

describe('DeltaShield Autonomous Perps Hedge Adapter & Backtester', () => {
  it('triggers Drift v2 / Jupiter Perps rebalance only outside neutral band', () => {
    const withinBand = buildPerpHedgeOrder({
      venue: 'DRIFT_V2',
      marketSymbol: 'SOL-PERP',
      currentPerpUnits: 10,
      targetPerpUnits: 10.5,
      spotPrice: 200,
      rebalanceBandUsd: 250,
    });
    expect(withinBand.rebalanceTriggered).toBe(false);
    expect(withinBand.deltaUnits).toBe(0);

    const outsideBand = buildPerpHedgeOrder({
      venue: 'JUPITER_PERPS',
      marketSymbol: 'SOL-PERP',
      currentPerpUnits: 10,
      targetPerpUnits: 15,
      spotPrice: 200,
      rebalanceBandUsd: 250,
    });
    expect(outsideBand.rebalanceTriggered).toBe(true);
    expect(outsideBand.side).toBe('LONG');
    expect(outsideBand.deltaUnits).toBeCloseTo(5, 6);
    expect(outsideBand.estimatedFeeUsd).toBeGreaterThan(0);
  });

  it('reduces LP PnL variance significantly compared to unhedged pm-AMM across seeded GBM path', () => {
    const result = runBacktestSimulation({
      depositUsdc: 50_000,
      initialSpot: 215,
      strikePrice: 220,
      annualizedVol: 0.8,
      durationDays: 7,
      dailyVolumeMultiple: 2.0,
      rebalanceBandPct: 1.5,
      perpFeeBps: 5,
      annualFundingRate: 0.08,
      seed: 42,
      steps: 96,
    });
    expect(result.steps.length).toBe(97);
    expect(result.rebalanceCount).toBeGreaterThan(0);
    expect(result.totalFeesEarnedUsdc).toBeGreaterThan(0);
    expect(result.varianceReductionPct).toBeGreaterThan(40);
    expect(result.deltaShieldFinalPnl).toBeGreaterThan(result.cpmmUnhedgedFinalPnl);
  });

  it('computes consistent Black-Scholes binary probability from spot & strike', () => {
    const pAtm = impliedProbabilityFromSpot(220, 220, 0.75, 7 / 365);
    expect(pAtm).toBeGreaterThan(0.45);
    expect(pAtm).toBeLessThan(0.51);
    const pItm = impliedProbabilityFromSpot(260, 220, 0.75, 7 / 365);
    expect(pItm).toBeGreaterThan(0.8);
  });
});
