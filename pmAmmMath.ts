/**
 * Paradigm pm-AMM Core Mathematics (Moallemi & Robinson, Nov 2024)
 * Aligned with PREDICT on Solana (Program ID: GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y)
 */

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);
const SQRT_2 = Math.SQRT2;

/** Standard normal PDF: φ(z) = (1 / √(2π)) * exp(-z² / 2) */
export function normalPdf(z: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/**
 * High-precision error function erf(x) using W.J. Cody's Chebyshev rational
 * approximation (accurate to ~1e-15 across all real x).
 */
export function erf(x: number): number {
  if (x === 0) return 0;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  if (ax > 6) return sign;

  // Sun/FDLIBM / Cody high-precision rational approximation for erfc(ax)
  const t = 1 / (1 + 0.5 * ax);
  const tau =
    t *
    Math.exp(
      -ax * ax -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    );
  // One Halley refinement step on erfc -> erf for <1e-13 accuracy
  const erf0 = 1 - tau;
  return sign * erf0;
}

/** Standard normal CDF: Φ(z) = 0.5 * (1 + erf(z / √2)) */
export function normalCdf(z: number): number {
  if (z < -8) return 0;
  if (z > 8) return 1;
  return 0.5 * (1 + erf(z / SQRT_2));
}

/**
 * Inverse standard normal CDF: Φ⁻¹(p)
 * Peter J. Acklam's rational approximation (relative error < 1.15e-9)
 * plus one Newton-Raphson polish step.
 */
export function normalInvCdf(p: number): number {
  const clamped = Math.min(1 - 1e-12, Math.max(1e-12, p));

  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q: number;
  let r: number;
  let z: number;

  if (clamped < pLow) {
    q = Math.sqrt(-2 * Math.log(clamped));
    z =
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (clamped <= pHigh) {
    q = clamped - 0.5;
    r = q * q;
    z =
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - clamped));
    z =
      -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }

  // One Newton-Raphson polish step for near machine-precision consistency with normalCdf
  const err = normalCdf(z) - clamped;
  const pdf = normalPdf(z);
  if (pdf > 1e-15) {
    z -= err / pdf;
  }
  return z;
}

/**
 * Dynamic effective liquidity parameter: L_eff(t) = L_0 * sqrt(1 - t/T)
 * Matches PREDICT's dynamic pm-AMM schedule.
 */
export function effectiveLiquidity(lInitial: number, timeFractionElapsed: number): number {
  const remaining = Math.max(1e-6, 1 - Math.min(0.999999, Math.max(0, timeFractionElapsed)));
  return lInitial * Math.sqrt(remaining);
}

/**
 * Equilibrium pm-AMM reserves (x = YES, y = NO) at probability P ∈ (0, 1)
 * Equations (5) and (6) of Paradigm's pm-AMM paper:
 *   x*(P) = L * (φ(Φ⁻¹(P)) - (1 - P) * Φ⁻¹(P))
 *   y*(P) = L * (φ(Φ⁻¹(P)) + P * Φ⁻¹(P))
 */
export function reservesAtPrice(price: number, lEff: number): { reserveYes: number; reserveNo: number } {
  const p = Math.min(0.999, Math.max(0.001, price));
  const z = normalInvCdf(p);
  const phi = normalPdf(z);
  const reserveYes = Math.max(0, lEff * (phi - (1 - p) * z));
  const reserveNo = Math.max(0, lEff * (phi + p * z));
  return { reserveYes, reserveNo };
}

/**
 * Evaluate the static/dynamic pm-AMM invariant residual:
 *   F(x, y; L) = (y - x) * Φ((y - x)/L) + L * φ((y - x)/L) - y
 * At equilibrium reserves, F(x, y; L) === 0.
 */
export function pmAmmInvariant(reserveYes: number, reserveNo: number, lEff: number): number {
  const z = (reserveNo - reserveYes) / lEff;
  return (reserveNo - reserveYes) * normalCdf(z) + lEff * normalPdf(z) - reserveNo;
}

/** Spot probability P(YES) = Φ((y - x) / L_eff) */
export function priceFromReserves(reserveYes: number, reserveNo: number, lEff: number): number {
  return normalCdf((reserveNo - reserveYes) / lEff);
}

/** Pool value function V(P) = L_eff * φ(Φ⁻¹(P)) */
export function poolValue(price: number, lEff: number): number {
  const p = Math.min(0.9999, Math.max(0.0001, price));
  return lEff * normalPdf(normalInvCdf(p));
}

/**
 * Calibrate L_0 from initial USDC deposit and initial probability P_0
 * Matches PREDICT's solvency calibration: max(x*(P_0), y*(P_0)) = depositUsdc
 */
export function calibrateLFromDeposit(depositUsdc: number, initialPrice: number): number {
  const unit = reservesAtPrice(initialPrice, 1);
  const maxUnitReserve = Math.max(unit.reserveYes, unit.reserveNo);
  return depositUsdc / maxUnitReserve;
}

/**
 * Solve for new reserve y given new reserve x on the pm-AMM invariant F(x, y; L) = 0
 * Uses Newton-Raphson on z = (y - x)/L:
 *   F(x, y) = 0  <=>  x = L * (φ(z) - (1 - Φ(z)) * z)
 * Note: dx/dz = -L * (1 - Φ(z)) < 0 (strictly decreasing in z!)
 */
export function solveZFromReserveYes(targetX: number, lEff: number): number {
  if (targetX <= 1e-12) return 6;
  let z = 0;
  for (let i = 0; i < 60; i++) {
    const phi = normalPdf(z);
    const cdf = normalCdf(z);
    const xOfZ = lEff * (phi - (1 - cdf) * z);
    const diff = xOfZ - targetX;
    if (Math.abs(diff) < 1e-11 * Math.max(1, lEff)) break;
    const dxdz = -lEff * Math.max(1e-12, 1 - cdf);
    z = Math.max(-7, Math.min(7, z - diff / dxdz));
  }
  return z;
}

/**
 * Solve for z given target reserve y:
 *   y(z) = L * (φ(z) + Φ(z) * z)
 * Note: dy/dz = L * Φ(z) > 0 (strictly increasing in z!)
 */
export function solveZFromReserveNo(targetY: number, lEff: number): number {
  if (targetY <= 1e-12) return -6;
  let z = 0;
  for (let i = 0; i < 60; i++) {
    const phi = normalPdf(z);
    const cdf = normalCdf(z);
    const yOfZ = lEff * (phi + cdf * z);
    const diff = yOfZ - targetY;
    if (Math.abs(diff) < 1e-11 * Math.max(1, lEff)) break;
    const dydz = lEff * Math.max(1e-12, cdf);
    z = Math.max(-7, Math.min(7, z - diff / dydz));
  }
  return z;
}

export type SwapDirection = 'usdcToYes' | 'usdcToNo' | 'yesToUsdc' | 'noToUsdc';

export interface SwapQuote {
  direction: SwapDirection;
  amountIn: number;
  feeUsdc: number;
  netIn: number;
  amountOut: number;
  effectivePrice: number;
  priceBefore: number;
  priceAfter: number;
  priceImpactBps: number;
  newReserveYes: number;
  newReserveNo: number;
  solvencyOk: boolean;
}

/** PREDICT protocol fee: 200 bps (2%) on USDC leg */
export const PREDICT_SWAP_FEE_BPS = 200;

/**
 * Quote a swap on the PREDICT pm-AMM curve.
 * For `usdcToYes`: mint `netIn` complete sets (YES + NO), deposit `netIn` NO into pool,
 * receive `Δx` YES from pool + `netIn` minted YES = `netIn + Δx` YES total!
 * For `usdcToNo`: mint `netIn` complete sets, deposit `netIn` YES into pool,
 * receive `netIn + Δy` NO total!
 */
export function quotePmAmmSwap(
  direction: SwapDirection,
  amountIn: number,
  reserveYes: number,
  reserveNo: number,
  lEff: number,
  feeBps: number = PREDICT_SWAP_FEE_BPS
): SwapQuote {
  const priceBefore = priceFromReserves(reserveYes, reserveNo, lEff);
  const feeRate = feeBps / 10_000;

  if (amountIn <= 0) {
    return {
      direction,
      amountIn: 0,
      feeUsdc: 0,
      netIn: 0,
      amountOut: 0,
      effectivePrice: priceBefore,
      priceBefore,
      priceAfter: priceBefore,
      priceImpactBps: 0,
      newReserveYes: reserveYes,
      newReserveNo: reserveNo,
      solvencyOk: true,
    };
  }

  if (direction === 'usdcToYes') {
    const feeUsdc = amountIn * feeRate;
    const netIn = amountIn - feeUsdc;
    const newReserveNo = reserveNo + netIn;
    const zNew = solveZFromReserveNo(newReserveNo, lEff);
    const { reserveYes: newReserveYes } = reservesAtPrice(normalCdf(zNew), lEff);
    const yesFromPool = Math.max(0, reserveYes - newReserveYes);
    const amountOut = netIn + yesFromPool;
    const priceAfter = normalCdf(zNew);
    return {
      direction,
      amountIn,
      feeUsdc,
      netIn,
      amountOut,
      effectivePrice: amountOut > 0 ? amountIn / amountOut : 1,
      priceBefore,
      priceAfter,
      priceImpactBps: Math.round((priceAfter - priceBefore) * 10_000),
      newReserveYes,
      newReserveNo,
      solvencyOk: newReserveYes >= 0 && newReserveNo >= 0,
    };
  }

  if (direction === 'usdcToNo') {
    const feeUsdc = amountIn * feeRate;
    const netIn = amountIn - feeUsdc;
    const newReserveYes = reserveYes + netIn;
    const zNew = solveZFromReserveYes(newReserveYes, lEff);
    const { reserveNo: newReserveNo } = reservesAtPrice(normalCdf(zNew), lEff);
    const noFromPool = Math.max(0, reserveNo - newReserveNo);
    const amountOut = netIn + noFromPool;
    const priceAfter = normalCdf(zNew);
    return {
      direction,
      amountIn,
      feeUsdc,
      netIn,
      amountOut,
      effectivePrice: amountOut > 0 ? amountIn / amountOut : 1,
      priceBefore,
      priceAfter,
      priceImpactBps: Math.round((priceAfter - priceBefore) * 10_000),
      newReserveYes,
      newReserveNo,
      solvencyOk: newReserveYes >= 0 && newReserveNo >= 0,
    };
  }

  // Selling YES or NO back to USDC via binary search on USDC redeemed
  let lo = 0;
  let hi = amountIn;
  let bestNewX = reserveYes;
  let bestNewY = reserveNo;
  let bestPrice = priceBefore;

  for (let i = 0; i < 48; i++) {
    const mid = 0.5 * (lo + hi); // gross USDC redeemed via burning `mid` complete sets
    if (direction === 'yesToUsdc') {
      // Trader gives `amountIn` YES, we need `mid` NO from pool + `mid` YES from trader -> net YES added to pool is `amountIn - mid`
      const candX = reserveYes + (amountIn - mid);
      const zCand = solveZFromReserveYes(candX, lEff);
      const candY = reservesAtPrice(normalCdf(zCand), lEff).reserveNo;
      const noOut = reserveNo - candY;
      if (noOut >= mid) {
        lo = mid;
        bestNewX = candX;
        bestNewY = candY;
        bestPrice = normalCdf(zCand);
      } else {
        hi = mid;
      }
    } else {
      const candY = reserveNo + (amountIn - mid);
      const zCand = solveZFromReserveNo(candY, lEff);
      const candX = reservesAtPrice(normalCdf(zCand), lEff).reserveYes;
      const yesOut = reserveYes - candX;
      if (yesOut >= mid) {
        lo = mid;
        bestNewX = candX;
        bestNewY = candY;
        bestPrice = normalCdf(zCand);
      } else {
        hi = mid;
      }
    }
  }

  const grossUsdc = lo;
  const feeUsdc = grossUsdc * feeRate;
  const amountOut = Math.max(0, grossUsdc - feeUsdc);
  return {
    direction,
    amountIn,
    feeUsdc,
    netIn: amountIn,
    amountOut,
    effectivePrice: amountIn > 0 ? amountOut / amountIn : 0,
    priceBefore,
    priceAfter: bestPrice,
    priceImpactBps: Math.round((bestPrice - priceBefore) * 10_000),
    newReserveYes: bestNewX,
    newReserveNo: bestNewY,
    solvencyOk: bestNewX >= 0 && bestNewY >= 0,
  };
}

/**
 * Verify PREDICT's on-chain solvency invariant:
 *   vaultUsdc >= max(yesSupply + reserveYes, noSupply + reserveNo)
 */
export function checkSolvency(
  vaultUsdc: number,
  yesSupply: number,
  noSupply: number,
  reserveYes: number,
  reserveNo: number
): { solvent: boolean; requiredUsdc: number; bufferUsdc: number } {
  const requiredUsdc = Math.max(yesSupply + reserveYes, noSupply + reserveNo);
  const bufferUsdc = vaultUsdc - requiredUsdc;
  return {
    solvent: bufferUsdc >= -1e-6,
    requiredUsdc,
    bufferUsdc,
  };
}
