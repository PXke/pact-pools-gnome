import assert from 'node:assert/strict';
import test from 'node:test';

import {
    computePortfolio,
    formatTokenAmount,
    formatUsd,
    parseWalletAddresses,
    resolvePanelDisplay,
} from '../lib/pact.js';

const VALID_ADDR_1 = 'A'.repeat(58);
const VALID_ADDR_2 = 'B'.repeat(58);

test('parseWalletAddresses validates, deduplicates, and separates invalid entries', () => {
    const res = parseWalletAddresses(`
        ${VALID_ADDR_1.toLowerCase()}
        not-an-address
        ${VALID_ADDR_1}, ${VALID_ADDR_2}
    `);
    assert.deepEqual(res.valid, [VALID_ADDR_1, VALID_ADDR_2]);
    assert.deepEqual(res.invalid, ['NOT-AN-ADDRESS']);
});

test('computePortfolio sums wallet LP + farm staked LP across multiple wallets', () => {
    const pools = [
        {
            poolId: '3662410374',
            protocol: 'managed_weighted',
            feeBps: 36,
            tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
            tokenB: {assetId: '31566704', symbol: 'USDC', decimals: 6},
            lpToken: {assetId: '3662410377', symbol: 'MWPT', decimals: 6},
            reserveA: '100000000000', // 100,000 ALGO
            reserveB: '10000000000', // 10,000 USDC
            totalLpSupply: '1000000000',
            tvlUsd: 20000,
            aprFraction: 0.25,
            volume24hUsd: 5000,
        },
        {
            poolId: '1073557308',
            protocol: 'constant_product',
            feeBps: 30,
            tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
            tokenB: {assetId: '2994233666', symbol: 'POW', decimals: 6},
            lpToken: {assetId: '1073557313', symbol: 'PLP', decimals: 6},
            reserveA: '50000000000', // 50,000 ALGO
            reserveB: '200000000000', // 200,000 POW
            totalLpSupply: '1000000000',
            tvlUsd: 10000,
            aprFraction: 0.1,
            volume24hUsd: 1200,
        },
    ];
    const farms = [
        {
            farmId: '1078150949',
            legacy: {stakedAssetId: '1073557313'},
        },
    ];
    const accounts = [
        {
            address: VALID_ADDR_1,
            assets: [{'asset-id': 3662410377, amount: 50000000}], // 5% of pool 1 = $1,000
            'apps-local-state': [
                {
                    id: 1078150949,
                    'key-value': [{key: 'U3Rha2Vk', value: {type: 2, uint: 200000000}}], // 20% of pool 2 = $2,000
                },
            ],
        },
        {
            address: VALID_ADDR_2,
            assets: [{'asset-id': 3662410377, amount: 50000000}], // +5% of pool 1 = $1,000 -> total 10% = $2,000
            'apps-local-state': [],
        },
    ];

    const portfolio = computePortfolio({accounts, pools, farms});
    assert.equal(portfolio.poolCount, 2);
    assert.equal(portfolio.totalUsd, 4000);
    assert.ok(Math.abs(portfolio.weightedApr - 0.175) < 1e-9);

    const algoUsdc = portfolio.positions.find(p => p.poolId === '3662410374');
    assert.equal(algoUsdc.pairLabel, 'ALGO/USDC');
    assert.equal(algoUsdc.amountA, 10000);
    assert.equal(algoUsdc.amountB, 1000);
    assert.equal(algoUsdc.usdValue, 2000);
    assert.equal(algoUsdc.hasStakedLp, false);

    const algoPow = portfolio.positions.find(p => p.poolId === '1073557308');
    assert.equal(algoPow.amountA, 10000);
    assert.equal(algoPow.amountB, 40000);
    assert.equal(algoPow.usdValue, 2000);
    assert.equal(algoPow.hasStakedLp, true);
    assert.equal(algoPow.stakedFraction, 1);

    // Pinning a specific pool replaces top-bar title & value; unknown pin falls back to total
    const pinnedPool = resolvePanelDisplay(portfolio, '3662410374', {compactUsd: true, showApr: true});
    assert.equal(pinnedPool.resolvedTarget, '3662410374');
    assert.equal(pinnedPool.title, 'ALGO/USDC');
    assert.equal(pinnedPool.valueText, '$2.00k');
    assert.equal(pinnedPool.aprText, '25.0%');

    const fallbackTotal = resolvePanelDisplay(portfolio, '999999', {compactUsd: false, showApr: true});
    assert.equal(fallbackTotal.resolvedTarget, 'total');
    assert.equal(fallbackTotal.title, 'Pact');
    assert.equal(fallbackTotal.valueText, '$4,000.00');
    assert.equal(fallbackTotal.aprText, '17.5%');

    // Privacy mode hides values & APR, showing only pact.fi while preserving the resolved pin
    const privatePanel = resolvePanelDisplay(portfolio, '3662410374', {
        compactUsd: false,
        showApr: true,
        privacyMode: true,
    });
    assert.equal(privatePanel.resolvedTarget, '3662410374');
    assert.equal(privatePanel.title, 'pact.fi');
    assert.equal(privatePanel.valueText, '');
    assert.equal(privatePanel.aprText, '');
});

test('formatters produce clean readable numbers', () => {
    assert.equal(formatUsd(4280.12), '$4,280.12');
    assert.equal(formatUsd(4280.12, {compact: true}), '$4.28k');
    assert.equal(formatUsd(12500, {compact: true}), '$12.5k');
    assert.equal(formatTokenAmount(12450.7), '12,451');
    assert.equal(formatTokenAmount(924.85), '924.85');
    assert.equal(formatTokenAmount(0.00425), '0.00425');
});
