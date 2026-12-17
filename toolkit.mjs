#!/usr/bin/env node
// ChainTx-ours v1 — NEUS multi-wallet rotation / bulk sender / maker booster / status.
// Ours, not chaintx.tools: keys VM-only (private/wallets.json 0600), 0% fee, own pools.
// Networks: testnet + mainnet registry (networks.json). MAINNET EXECUTION GATED:
// requires CHAINTX_ALLOW_MAINNET=1 AND --i-understand-mainnet (explicit Nee approval
// per standing rule). This build runs testnet only; no mainnet txs/keys/funding.
// Soulbound NEUS: wallet->wallet transfer reverts ("NEUS soulbound"); pair/router
// are whitelisted, so sub-wallets are funded with NATIVE only and buy NEUS from
// the pool (pair->wallet ok), sell back via router (wallet->pair ok).
// Kill switches: ~/workspace/neus/STOP-chaintx , STOP-chaintx-<chain>
import fs from 'fs';
import path from 'path';
import { Wallet, Contract, JsonRpcProvider, formatEther, parseEther, formatUnits, parseUnits, MaxUint256 } from 'ethers';
import { CHAINS, providerFor, loadWallet, artifacts, deployment, BURNER, sleep, logLine } from '../scripts/common.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const NET = JSON.parse(fs.readFileSync(path.join(HERE, 'networks.json'), 'utf8'));
const WALLET_FILE = path.join(HERE, 'private', 'wallets.json');
const LOG = path.join(HERE, 'logs', 'rotation.log');
const N_WALLETS = 5;
const args = process.argv.slice(2);
const cmd = args[0];

function gate(chain) {
  const n = NET.networks[chain];
  if (!n) throw new Error('unknown network ' + chain + ' (see networks.json)');
  if (n.kind === 'mainnet') {
    if (process.env.CHAINTX_ALLOW_MAINNET !== '1' || !args.includes('--i-understand-mainnet'))
      throw new Error(`MAINNET GATED: ${chain} execution needs explicit Nee approval + CHAINTX_ALLOW_MAINNET=1 + --i-understand-mainnet. Config only in this build.`);
    throw new Error('mainnet execution not implemented in v1 (config/registry only)');
  }
  return n;
}
function loadSubWallets() {
  if (!fs.existsSync(WALLET_FILE)) throw new Error('no wallets yet: run init-wallets');
  return JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8')).wallets;
}
function initWallets() {
  if (fs.existsSync(WALLET_FILE)) { console.log('wallets exist, not regenerating:', loadSubWallets().map(w => w.address).join(' ')); return; }
  const wallets = Array.from({ length: N_WALLETS }, (_, i) => { const w = Wallet.createRandom(); return { i, address: w.address, privateKey: w.privateKey }; });
  fs.mkdirSync(path.dirname(WALLET_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(WALLET_FILE, JSON.stringify({ createdAt: new Date().toISOString(), note: 'TESTNET sub-wallets. Keys VM-only, never chat/browser.', wallets }, null, 1), { mode: 0o600 });
  fs.chmodSync(WALLET_FILE, 0o600);
  console.log('created', N_WALLETS, 'sub-wallets (keys in private/wallets.json 0600):');
  wallets.forEach(w => console.log(' ', w.i, w.address));
}
const isQuote = chain => !!CHAINS[chain]?.quoteToken;
const qDec = chain => CHAINS[chain]?.quoteDecimals ?? 18;
const parseQ = (chain, s) => isQuote(chain) ? parseUnits(String(s), qDec(chain)) : parseEther(String(s));
const fmtQ = (chain, v) => isQuote(chain) ? formatUnits(v, qDec(chain)) : formatEther(v);

async function ctx(chain) {
  gate(chain);
  const cfg = CHAINS[chain], dep = deployment(chain), provider = providerFor(chain);
  const burner = loadWallet(provider), arts = artifacts();
  const routerAbi = isQuote(chain) ? JSON.parse(fs.readFileSync(new URL('../artifacts-tempo-router.json', import.meta.url), 'utf8')).abi : arts.NeusRouter.abi;
  return { cfg, dep, provider, burner, arts, routerAbi };
}
async function nativeBal(chain, c, addr) {
  return isQuote(chain) ? await new Contract(c.cfg.quoteToken, ['function balanceOf(address) view returns(uint256)'], c.provider).balanceOf(addr)
    : await c.provider.getBalance(addr);
}
async function sendRetry(fn, label) { // burner nonce races with snipers
  for (let a = 1; ; a++) {
    try { const tx = await fn(); return await tx.wait(); }
    catch (e) {
      const m = String(e.message || e);
      if (a < 5 && /nonce|already known|replacement|missing revert|CALL_EXCEPTION|timeout/i.test(m)) { console.log(label, 'retry', a, m.slice(0, 100)); await sleep(4000); continue; }
      throw e;
    }
  }
}
// Bulk sender: batch-fund all sub-wallets on a chain up to fundPerWallet (top-up only).
async function bulkFund(chain) {
  const c = await ctx(chain), rot = NET.rotation[chain];
  if (!rot) throw new Error(chain + ' not in rotation config (scarce fuel chains skipped v1)');
  const target = parseQ(chain, rot.fundPerWallet);
  for (const sw of loadSubWallets()) {
    const bal = await nativeBal(chain, c, sw.address);
    if (bal >= target) { console.log(chain, sw.i, sw.address, 'already', fmtQ(chain, bal), c.cfg.native); continue; }
    const amt = target - bal;
    const rc = await sendRetry(() => isQuote(chain)
      ? new Contract(c.cfg.quoteToken, ['function transfer(address,uint256) returns(bool)'], c.burner).transfer(sw.address, amt)
      : c.burner.sendTransaction({ to: sw.address, value: amt, gasLimit: 21000 }), 'fund');
    logLine(LOG, { ev: 'bulk-fund', chain, wallet: sw.i, address: sw.address, amount: fmtQ(chain, amt), tx: rc.hash, link: `${c.cfg.explorer}/tx/${rc.hash}` });
    console.log(chain, sw.i, sw.address, 'funded +' + fmtQ(chain, amt), c.cfg.native, `${c.cfg.explorer}/tx/${rc.hash}`);
  }
}
async function ensureApprovals(chain, c, w) {
  const neus = new Contract(c.dep.contracts.NEUS, c.arts.NEUS.abi, w);
  if ((await neus.allowance(w.address, c.dep.contracts.NeusRouter)) === 0n)
    await (await neus.approve(c.dep.contracts.NeusRouter, MaxUint256)).wait();
  if (isQuote(chain)) {
    const q = new Contract(c.cfg.quoteToken, ['function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)'], w);
    if ((await q.allowance(w.address, c.dep.contracts.NeusRouter)) === 0n)
      await (await q.approve(c.dep.contracts.NeusRouter, MaxUint256)).wait();
  }
  return neus;
}
// One randomized rotation trade for one wallet: buy (70%) or sell half NEUS (30%, if held).
async function rotateOnce(chain, sw) {
  const c = await ctx(chain), rot = NET.rotation[chain];
  const w = new Wallet(sw.privateKey, c.provider);
  const router = new Contract(c.dep.contracts.NeusRouter, c.routerAbi, w);
  const neus = await ensureApprovals(chain, c, w);
  const bal = await nativeBal(chain, c, w.address), neusBal = await neus.balanceOf(w.address);
  const floor = parseQ(chain, rot.floor);
  const doSell = neusBal > 0n && (bal <= floor || Math.random() < 0.3);
  if (doSell) {
    const amt = neusBal / 2n;
    const rc = await (await router.sellNEUS(amt, 0)).wait();
    logLine(LOG, { ev: 'sell', chain, wallet: sw.i, address: w.address, neusIn: formatEther(amt), tx: rc.hash, link: `${c.cfg.explorer}/tx/${rc.hash}` });
    console.log(chain, 'w' + sw.i, 'SELL', formatEther(amt), 'NEUS', `${c.cfg.explorer}/tx/${rc.hash}`);
    return rc.hash;
  }
  const lo = Number(rot.sliceMin), hi = Number(rot.sliceMax);
  let slice = parseQ(chain, (lo + Math.random() * (hi - lo)).toFixed(6));
  if (bal - slice < floor) slice = bal > floor ? bal - floor : 0n;
  if (slice <= 0n) { console.log(chain, 'w' + sw.i, 'at floor, skip (needs bulk-fund)'); return null; }
  const before = await neus.balanceOf(w.address);
  const rc = await (await (isQuote(chain) ? router.buyNEUS(slice, 0) : router.buyNEUS(0, { value: slice }))).wait();
  const after = await neus.balanceOf(w.address);
  logLine(LOG, { ev: 'buy', chain, wallet: sw.i, address: w.address, nativeIn: fmtQ(chain, slice), neusOut: formatEther(after - before), tx: rc.hash, link: `${c.cfg.explorer}/tx/${rc.hash}` });
  console.log(chain, 'w' + sw.i, 'BUY', fmtQ(chain, slice), c.cfg.native, '->', formatEther(after - before), 'NEUS', `${c.cfg.explorer}/tx/${rc.hash}`);
  return rc.hash;
}
async function rotate(chain, loop) {
  gate(chain);
  const stopAll = path.join(HERE, '..', 'STOP-chaintx'), stopChain = path.join(HERE, '..', 'STOP-chaintx-' + chain);
  const subs = loadSubWallets();
  let idx = Math.floor(Math.random() * subs.length);
  do {
    if (fs.existsSync(stopAll) || fs.existsSync(stopChain)) { console.log('kill switch, exiting', chain); break; }
    const sw = subs[idx++ % subs.length]; // round-robin = maker booster (unique makers)
    try { await rotateOnce(chain, sw); } catch (e) { logLine(LOG, { ev: 'error', chain, wallet: sw.i, msg: String(e.message || e).slice(0, 250) }); console.log(chain, 'w' + sw.i, 'err', String(e.message || e).slice(0, 160)); }
    if (loop) await sleep(45000 + Math.random() * 45000); // modest pace 45-90s
  } while (loop);
}
async function status() {
  const subs = loadSubWallets();
  const trades = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  console.log('ChainTx-ours status | burner', BURNER, '| sub-wallets', subs.length);
  subs.forEach(w => console.log('  w' + w.i, w.address));
  for (const chain of Object.keys(NET.rotation)) {
    const c = await ctx(chain);
    const ct = trades.filter(t => t.chain === chain && (t.ev === 'buy' || t.ev === 'sell'));
    const makers = new Set(ct.map(t => t.address)).size;
    console.log(`\n${chain} (${CHAINS[chain].native}) trades=${ct.length} buys=${ct.filter(t => t.ev === 'buy').length} sells=${ct.filter(t => t.ev === 'sell').length} uniqueMakers=${makers} burnerBal=${fmtQ(chain, await nativeBal(chain, c, BURNER))}`);
    for (const sw of subs) {
      const neus = new Contract(c.dep.contracts.NEUS, c.arts.NEUS.abi, c.provider);
      console.log('  w' + sw.i, 'native', fmtQ(chain, await nativeBal(chain, c, sw.address)), 'NEUS', formatEther(await neus.balanceOf(sw.address)));
    }
  }
  console.log('\nmainnet registry (config only, gated):', Object.entries(NET.networks).filter(([, n]) => n.kind === 'mainnet').map(([k, n]) => `${k}(${n.chainId},${n.dexRouters[0].name})`).join(' '));
}
// Mainnet READ-ONLY dry-run: block, public burner balance, router sanity, price quote. NO tx/funding/keys.
async function dryRunMainnet() {
  const abi = ['function WETH() view returns(address)', 'function factory() view returns(address)', 'function getAmountsOut(uint256,address[]) view returns(uint256[])'];
  for (const [name, n] of Object.entries(NET.networks).filter(([, x]) => x.kind === 'mainnet')) {
    try {
      if (name === 'solana') { console.log('solana: config only (non-EVM adapter needed), rpc', n.rpc); continue; }
      const p = new JsonRpcProvider(n.rpc, n.chainId, { staticNetwork: true });
      const [block, bal] = await Promise.all([p.getBlockNumber(), p.getBalance(BURNER)]);
      const r = n.dexRouters[0], router = new Contract(r.address, abi, p);
      let extra = '';
      try { extra += ' routerWETH=' + await router.WETH(); } catch { extra += ' routerWETH=?'; }
      if (n.quote && r.weth) {
        try { const out = await router.getAmountsOut(parseEther('0.01'), [r.weth, n.quote.address]); extra += ` quote 0.01 ${n.native} = ${formatUnits(out[1], n.quote.decimals)} ${n.quote.symbol} via ${r.name}`; }
        catch (e) { extra += ' quoteErr=' + String(e.message).slice(0, 60); }
      }
      console.log(`${name} chainId=${n.chainId} block=${block} burnerBal=${formatEther(bal)} ${n.native} router=${r.name} ${r.address}${extra}`);
    } catch (e) { console.log(name, 'ERR', String(e.message || e).slice(0, 140)); }
  }
}
const run = async () => {
  if (cmd === 'init-wallets') return initWallets();
  if (cmd === 'bulk-fund') return bulkFund(args[1]);
  if (cmd === 'rotate') return rotate(args[1], args.includes('--loop'));
  if (cmd === 'rotate-all-once') { for (const sw of loadSubWallets()) await rotateOnce(args[1], sw); return; }
  if (cmd === 'status') return status();
  if (cmd === 'dry-run-mainnet') return dryRunMainnet();
  console.log('usage: toolkit.mjs init-wallets | bulk-fund <chain> | rotate <chain> [--loop] | rotate-all-once <chain> | status');
};
run().catch(e => { console.error('ERR', String(e.message || e).slice(0, 400)); process.exit(1); });
