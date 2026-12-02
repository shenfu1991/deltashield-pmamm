#!/usr/bin/env node
/**
 * DeltaShield Live Solana Devnet Demo & Verification Script
 *
 * Uses the official @pm-amm/sdk against PREDICT's deployed Solana Devnet program:
 *   Program ID: GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y
 *   Mock USDC:  3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
 */

const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { PmAmmClient } = require('@pm-amm/sdk');
const pmMath = require('@pm-amm/sdk/math');

const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const FAUCET_URL = 'https://pm-amm-devnet.vercel.app/api/faucet';
const WALLET_PATH = path.join(__dirname, '..', '.devnet-wallet.json');
const RECEIPT_PATH = path.join(__dirname, '..', 'src', 'data', 'devnetReceipt.json');

function loadOrCreateWallet() {
  if (fs.existsSync(WALLET_PATH)) {
    const raw = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
    return Keypair.fromSecretKey(Uint8Array.from(raw));
  }
  const kp = Keypair.generate();
  fs.writeFileSync(WALLET_PATH, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

async function main() {
  console.log('=== DeltaShield × PREDICT pm-AMM Live Solana Devnet Verification ===\n');
  const keypair = loadOrCreateWallet();
  const pubkeyStr = keypair.publicKey.toBase58();
  console.log('Builder Devnet Wallet:', pubkeyStr);

  // 1. Fund via official PREDICT Devnet Faucet
  let faucetRes = null;
  try {
    const resp = await fetch(FAUCET_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet: pubkeyStr }),
    });
    faucetRes = await resp.json();
    console.log('Faucet response:', JSON.stringify(faucetRes));
  } catch (err) {
    console.log('Faucet note:', err.message);
  }

  const connection = new Connection(RPC_URL, 'confirmed');
  const slot = await connection.getSlot('confirmed');
  const solBal = (await connection.getBalance(keypair.publicKey, 'confirmed')) / 1e9;
  console.log(`Connected to Solana Devnet | Slot: ${slot} | Balance: ${solBal.toFixed(4)} SOL`);

  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: 'confirmed' });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  // 2. Fetch existing live Devnet pm-AMM markets (443-byte current layout)
  let existingCount = 0;
  try {
    const markets = await client.fetchAllMarkets(443);
    existingCount = markets.length;
    console.log(`Fetched ${existingCount} live on-chain PREDICT pm-AMM markets on Devnet.`);
  } catch (err) {
    console.log('fetchAllMarkets note:', err.message);
  }

  const receipt = {
    network: 'solana-devnet',
    programId: PROGRAM_ID.toBase58(),
    usdcMint: USDC_MINT.toBase58(),
    builderWallet: pubkeyStr,
    slot,
    existingDevnetMarkets: existingCount,
    faucetSignature: faucetRes && faucetRes.signature ? faucetRes.signature : null,
    marketPubkey: null,
    createMarketSignature: null,
    swapSignature: null,
    postTradePrice: null,
    timestamp: new Date().toISOString(),
  };

  // 3. Create a live DeltaShield crypto-threshold pm-AMM market if we have SOL
  if (solBal >= 0.04) {
    try {
      const marketName = `DeltaShield: SOL > $220 (${new Date().toISOString().slice(5, 10)})`;
      console.log(`\nCreating live pm-AMM market: "${marketName}" with 50 mUSDC liquidity...`);
      const created = await client.send.createMarket({
        name: marketName,
        durationSecs: 86400, // 24 hours
        initialPriceBps: 4500, // 45% initial probability
        depositUsdc: 50,
      });
      const marketPk = created.market ? created.market.toBase58() : created.marketAddress || null;
      const sig = created.signature || created.tx || (typeof created === 'string' ? created : null);
      console.log('Created Market:', marketPk, 'Tx:', sig);
      receipt.marketPubkey = marketPk;
      receipt.createMarketSignature = sig;

      // 4. Execute a real on-chain swap (buy 5 mUSDC of YES)
      if (created.market) {
        console.log('\nExecuting live on-chain swap: 5 mUSDC → YES on PREDICT pm-AMM...');
        const swapRes = await client.send.swap(created.market, 'usdcToYes', 5_000_000, 1);
        const swapSig = swapRes.signature || swapRes.tx || (typeof swapRes === 'string' ? swapRes : null);
        console.log('Swap confirmed! Tx:', swapSig);
        receipt.swapSignature = swapSig;

        // Verify post-trade reserves via official @pm-amm/sdk/math
        const fetched = await client.fetchMarket(created.market);
        if (fetched && pmMath.priceFromReserves && pmMath.i80f48ToNumber) {
          const now = Math.floor(Date.now() / 1000);
          const rem = Math.max(1, Number(fetched.endTs) - now);
          const lEff = pmMath.i80f48ToNumber(fetched.lZero) * Math.sqrt(rem);
          const rYes = pmMath.i80f48ToNumber(fetched.reserveYes);
          const rNo = pmMath.i80f48ToNumber(fetched.reserveNo);
          const postP = pmMath.priceFromReserves(rYes, rNo, lEff);
          receipt.postTradePrice = Number(postP.toFixed(4));
          console.log(`Post-trade on-chain YES probability: ${(postP * 100).toFixed(2)}%`);
        }
      }
    } catch (err) {
      console.log('On-chain tx note:', err.message || err);
    }
  } else {
    console.log('Skipping market creation (SOL balance < 0.04).');
  }

  fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
  fs.writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2));
  console.log('\nSaved receipt to', RECEIPT_PATH);
}

main().catch((err) => {
  console.error('Demo error:', err);
  process.exit(1);
});
