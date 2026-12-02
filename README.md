# DeltaShield — Autonomous Perps-Hedged pm-AMM LP Vault & Terminal on Solana

> **Solana Foundation "Perps and Prediction Markets" Online Hackathon Submission**  
> Built for **both** the **$50,000 Main Track** (Perps × Prediction Markets) and the **$1,000 "Best use of the pm-AMM by PREDICT" Sponsor Bounty**.

---

## The Problem

Liquidity providers in binary prediction markets face two compounding risks:
1. **Exploding Tail LVR (Loss-Versus-Rebalancing)**: Generic AMMs (Uniswap CPMM, LMSR) bleed value unevenly as outcome probabilities move toward `0%` or `100%` near expiry.
2. **Unhedged Directional Inventory Risk**: Even with **Paradigm's pm-AMM** (which makes LVR uniform across all probabilities), an LP's net YES/NO inventory creates directional exposure $\Delta_P = x^*(P) - y^*(P) = -L_{\text{eff}}\Phi^{-1}(P)$ whenever market probability drifts away from `50%`.

## The Solution: DeltaShield

**DeltaShield** pairs **PREDICT's live Solana pm-AMM** (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) with an **Autonomous Perpetual Futures Delta-Hedging Engine** (Drift Protocol v2 & Jupiter Perps compatible) for crypto-threshold binary prediction markets (e.g., *"SOL > $220 by Weekly Close?"*, *"BTC > $115,000 before Expiry?"*).

- **Uniform LVR Foundation**: Uses Paradigm's dynamic pm-AMM invariant via `@pm-amm/sdk` so liquidity naturally thins at extreme probabilities and scales down as $L_{\text{eff}}(t) = L_0 \sqrt{1 - t/T}$.
- **Real-Time Cross-Asset Delta Neutralization**: Computes the exact Gaussian-score spot delta $\Delta_S$ of the pm-AMM LP position and opens an offsetting perpetual futures position $Q_{\text{perp}} = -\Delta_S$ on Drift v2 / Jupiter Perps whenever drift breaches the neutral rebalance band.
- **Zero-Friction Devnet UX**: Includes a **1-Tap Devnet Burner Wallet** powered by PREDICT's official Devnet mUSDC faucet (`POST https://pm-amm-devnet.vercel.app/api/faucet`) alongside Phantom wallet support.

---

## Architecture

```mermaid
flowchart LR
    U[LP / Trader<br/>1-Tap Burner or Phantom] -->|Deposit mUSDC / Swap| R[DeltaShield Router]
    R -->|"@pm-amm/sdk (85% TVL)"| PM[PREDICT pm-AMM Program<br/>GV1FM...N16y on Solana]
    PM -->|Live Reserves x, y & L_eff| G[Gaussian-Score Greeks Engine<br/>Δ_P, Γ_P, Δ_S, Uniform LVR]
    G -->|Target Q_perp = -Δ_S| H[Perps Hedge Keeper<br/>Rebalance Band Guard]
    H -->|"15% Margin (3x)"| P[Drift v2 / Jupiter Perps<br/>SOL-PERP · BTC-PERP · ETH-PERP]
    P -->|Offsetting Directional PnL| U
    PM -->|2% Swap Fee Yield| U
```

---

## Core Mathematical Proofs

Under Paradigm's **Gaussian Score Dynamics** (Moallemi & Robinson, Nov 2024), the dynamic pm-AMM invariant with effective liquidity $L_{\text{eff}}(t) = L_0\sqrt{1 - t/T}$ is:

$$(y - x)\,\Phi\!\left(\frac{y - x}{L_{\text{eff}}}\right) + L_{\text{eff}}\,\phi\!\left(\frac{y - x}{L_{\text{eff}}}\right) - y = 0$$

1. **Pool Value & Equilibrium Reserves**:
   $$V(P, t) = L_{\text{eff}} \cdot \phi\!\left(\Phi^{-1}(P)\right)$$
   $$x^*(P) = L_{\text{eff}}\big(\phi(z) - (1-P)z\big), \quad y^*(P) = L_{\text{eff}}\big(\phi(z) + P z\big), \quad z = \Phi^{-1}(P)$$

2. **Exact LP Probability Delta (Envelope Theorem) & Short Gamma**:
   $$\Delta_P = \frac{\partial V}{\partial P} = x^*(P) - y^*(P) = -L_{\text{eff}}\,\Phi^{-1}(P)$$
   $$\Gamma_P = \frac{\partial^2 V}{\partial P^2} = -\frac{L_{\text{eff}}}{\phi(\Phi^{-1}(P))} < 0$$

3. **Uniform LVR Identity**:
   $$\text{LVR}(P, t) = -\frac{1}{2}\Gamma_P \frac{\phi(z)^2}{T - t} = \frac{V(P, t)}{2(T - t)} \implies \frac{\text{LVR}(P, t)}{V(P, t)} = \frac{1}{2(T - t)} \quad (\text{independent of } P!)$$

4. **Cross-Asset Perpetual Futures Hedge Ratio**:
   For a crypto-threshold market ($S_T > K$ with score $Z_t = \ln(S_t / K)$ and volatility $\sigma$), the chain rule yields the exact offsetting perp position in base asset units:
   $$Q_{\text{perp}} = -\Delta_S = -\Delta_P \cdot \frac{\partial P}{\partial S} = +\frac{z \cdot V(P, t)}{S \cdot \sigma \sqrt{T - t}}$$
   - When $P > 50\%$ ($z > 0$): LP is net short YES ($\Delta_S < 0$) $\implies$ DeltaShield opens a **LONG Perp**.
   - When $P < 50\%$ ($z < 0$): LP is net long YES ($\Delta_S > 0$) $\implies$ DeltaShield opens a **SHORT Perp**.

---

## Verified Solana Devnet Integration

DeltaShield integrates directly with the official **`@pm-amm/sdk`** and PREDICT's live Solana Devnet deployment:

| Component | Address / Value |
|---|---|
| **PREDICT pm-AMM Program ID** | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| **Devnet Mock USDC (`mUSDC`)** | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| **Drift Protocol v2 Program** | `dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH` |
| **Jupiter Perps Program** | `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` |
| **Verified Devnet Slot** | `528,512,839` (`2,607` live Devnet pm-AMM markets indexed via `client.fetchAllMarkets(443)`) |
| **Verified Devnet Faucet Tx** | [`3HGJa8LaNjsb…r9b3HRZ`](https://solscan.io/tx/3HGJa8LaNjsbVYERzPLR3myRCtUbnTs3YDNrN5Py5z3PASqY3Xtxfn95gKXYJZHty8hFoeRV7dCoNAUFLr9b3HRZ?cluster=devnet) (`1,000 mUSDC`) |

---

## Screenshots & Demo

| Vault Terminal (Live pm-AMM + Auto-Hedge) | LVR & Perps Hedge Backtest Simulator |
|---|---|
| ![Vault Terminal](assets/screenshot-1-terminal.png) | ![LVR Simulator](assets/screenshot-2-simulator.png) |

| Greeks & Uniform LVR Proof Matrix | Demo Video |
|---|---|
| ![Greeks Matrix](assets/screenshot-3-greeks.png) | [`assets/demo.mp4`](assets/demo.mp4) |

---

## Quickstart & Verification

```bash
# 1. Install dependencies
npm install

# 2. Run the full automated test suite (11/11 tests incl. @pm-amm/sdk/math parity)
npm test

# 3. Run the live Solana Devnet verification script
npm run devnet:demo

# 4. Launch the interactive web terminal locally
npm run dev
```

## Project Structure

```
solana-perps-pmamm/
├── src/
│   ├── engine/
│   │   ├── pmAmmMath.ts         # Dynamic pm-AMM invariant, reserves, swap quoter, solvency guard
│   │   ├── greeksAndLvr.ts      # Exact Δ_P, Γ_P, Δ_S, Uniform LVR & CPMM/LMSR comparison
│   │   ├── perpsHedgeAdapter.ts # Drift v2 / Jupiter Perps order router & GBM backtester
│   │   └── solanaClient.ts      # Live Solana Devnet RPC, Burner Wallet & mUSDC Faucet
│   ├── components/              # Interactive SVG charts & 4-tab DeFi Terminal UI
│   ├── data/devnetReceipt.json  # Live verified Solana Devnet receipt
│   └── App.tsx
├── scripts/devnet-demo.cjs      # Live @pm-amm/sdk Solana Devnet CLI demo
├── tests/engine.test.ts         # 11 unit & property tests (Vitest + @pm-amm/sdk parity)
└── assets/                      # 1280×720 screenshots + demo.mp4
```

## License

MIT
