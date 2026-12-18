// Prints the portfolio of one or more addresses, through the same code the extension runs.
// Usage: node tools/portfolio.mjs <address> [<address> ...]
// Use it to compare numbers with Pact's portfolio page. Do not paste its output anywhere public.

import {loadPortfolio} from '../lib/loader.js';
import {formatPct, formatTokenAmount, formatUsd} from '../lib/pact.js';

const wallets = process.argv.slice(2);
if (wallets.length === 0) {
    console.error('usage: node tools/portfolio.mjs <address> [<address> ...]');
    process.exit(2);
}

let requests = 0;
let bytes = 0;
const fetchJson = async url => {
    const response = await fetch(url);
    if (!response.ok)
        throw new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
    const text = await response.text();
    requests++;
    bytes += text.length;
    return JSON.parse(text);
};

const started = Date.now();
const portfolio = await loadPortfolio({
    fetchJson,
    wallets,
    pactBase: 'https://app.pact.fi/api/v1',
    algodBase: 'https://mainnet-api.algonode.cloud',
    now: Math.floor(started / 1000),
});

for (const pos of portfolio.positions) {
    const amounts = pos.kind === 'liquidity'
        ? `${formatTokenAmount(pos.amountA)} ${pos.symbolA} + ${formatTokenAmount(pos.amountB)} ${pos.symbolB}`
        : `${formatTokenAmount(pos.amountA)} ${pos.symbolA}`;
    const range = pos.inRange === undefined ? '' : pos.inRange ? ' in range' : ' out of range';
    console.log(`${pos.kind.padEnd(9)} ${pos.pairLabel.padEnd(16)} ${formatUsd(pos.usdValue).padStart(12)}  ${formatPct(pos.aprFraction).padStart(6)}  ${amounts}${range}`);
    for (const reward of pos.rewards ?? [])
        console.log(`${''.padEnd(9)} to claim: ${reward.amount} ${reward.symbol} = ${reward.usdValue === null ? 'no price' : `$${reward.usdValue.toFixed(4)}`}`);
}
const {totals} = portfolio;
console.log(`wallet ${formatUsd(totals.wallet)} · liquidity ${formatUsd(totals.liquidity)} · farms ${formatUsd(totals.farms)} · rewards $${totals.rewards.toFixed(4)} · total ${formatUsd(totals.all)}`);
console.log(`weighted APR ${formatPct(portfolio.weightedApr)} · ${portfolio.unpricedCount} unpriced${portfolio.partial ? ' · PARTIAL' : ''}`);
console.log(`${requests} requests, ${(bytes / 1024).toFixed(0)} KB, ${((Date.now() - started) / 1000).toFixed(1)} s`);
