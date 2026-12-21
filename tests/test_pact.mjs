import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';

import {
    addressToPublicKey,
    assetIdsToPrice,
    base64ToBytes,
    bytesToBase64,
    changeSinceYesterday,
    dailyEarningsUsd,
    clmmLiquidityBoxName,
    clmmSharesBoxName,
    computePortfolio,
    decodeClmmPosition,
    disguisePortfolio,
    decodeGlobalState,
    decodeLegacyFarmState,
    factoryFarmHolding,
    foldSmallRows,
    formatChange,
    hasLegacyStake,
    formatFarmRewards,
    formatPrice,
    formatTokenAmount,
    formatUsd,
    isValidAlgorandAddress,
    legacyFarmIdsToRead,
    legacyFarmPending,
    legacyFarmStakes,
    matchUserBoxNames,
    parseWalletAddresses,
    recordTotal,
    redactUrl,
    resolvePanelDisplay,
    sha512_256,
    portfolioShares,
    rangeEdgeDistance,
    RANGE_BAR_BAND,
    rangeBarMarker,
    trackClaimable,
    trackRangeChanges,
    trackRangeEdges,
    walletSetId,
} from '../lib/pact.js';
import {
    CLMM_STATE, FLIP, OLD_FARM, OLD_FARM_GLOBAL, algorandAddress, clmmBox, farmState, legacyFarmEntries, oldFarmLocal,
} from './helpers.mjs';

const VALID_ADDR_1 = algorandAddress(new Uint8Array(32));
const VALID_ADDR_2 = algorandAddress(new Uint8Array(32).fill(7));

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

test('sha512_256 matches the reference implementation', () => {
    for (const length of [0, 1, 32, 111, 112, 127, 128, 300]) {
        const bytes = Uint8Array.from({length}, (_unused, i) => (i * 31 + length) % 256);
        assert.deepEqual(Buffer.from(sha512_256(bytes)), createHash('sha512-256').update(bytes).digest());
    }
});

test('an address is valid only with the right checksum', () => {
    // The address of the all-zero key, as every Algorand tool prints it.
    assert.equal(VALID_ADDR_1, `${'A'.repeat(52)}Y5HFKQ`);
    assert.ok(isValidAlgorandAddress(VALID_ADDR_1));
    assert.ok(isValidAlgorandAddress(` ${VALID_ADDR_2} `));
    // One mistyped character, the right shape with no checksum, and non-zero unused bits.
    assert.ok(!isValidAlgorandAddress(`B${VALID_ADDR_1.slice(1)}`));
    assert.ok(!isValidAlgorandAddress('A'.repeat(58)));
    assert.ok(!isValidAlgorandAddress(`${VALID_ADDR_1.slice(0, 57)}R`));
    assert.ok(!isValidAlgorandAddress(null));
    assert.throws(() => addressToPublicKey('A'.repeat(58)), /invalid Algorand address$/);
});

test('addressToPublicKey decodes the 32-byte key from a base32 address', () => {
    assert.deepEqual(addressToPublicKey(VALID_ADDR_1), new Uint8Array(32));
    assert.deepEqual(addressToPublicKey(VALID_ADDR_2), new Uint8Array(32).fill(7));
    assert.deepEqual(Array.from(base64ToBytes('SGVsbG8=')), [72, 101, 108, 108, 111]);
});

// Pool and wallet boxes for one tick group where the wallet's effective liquidity per slot is `effective`.
// The wallet owns half the pool's shares and the pool's liquidity is twice its total shares, so
// userShares * tickLiquidity / tickShares = (T / 2) * (2T) / T = T for each slot (T = tickShares).
function clmmGroup(group, effective) {
    const slots = scale => effective.map(([slot, value]) => [slot, value * scale]);
    return {
        group,
        userShares: clmmBox(effective.map(([slot, value]) => [slot, value / 2])),
        tickShares: clmmBox(slots(1)),
        tickLiquidity: clmmBox(slots(2)),
    };
}

test('decodeClmmPosition sums in-range ticks in both domains and reports range', () => {
    // Group 0 holds ticks 5 (slot 5, 6400) and 7 (slot 7, 2560), non-flipped.
    // Group FLIP holds tick FLIP+1 (slot 1, 400), flipped.
    const groups = [
        clmmGroup(0, [[5, 6400], [7, 2560]]),
        clmmGroup(FLIP, [[1, 400]]),
    ];
    const pos = decodeClmmPosition({globalState: CLMM_STATE, groups});
    assert.equal(pos.amountARaw, 110);
    assert.equal(pos.amountBRaw, 100);
    assert.equal(pos.priceRaw, 1);
    assert.equal(pos.inRange, true);
    // With a range ratio of 2 a tick spans a factor 4 in price: tick 5 covers 1024 to 4096 and tick 7
    // 16384 to 65536 of B per A; the flipped tick 1 covers 1/16 to 1/4. The range spans them all.
    assert.equal(pos.priceLowRaw, 1 / 16);
    assert.equal(pos.priceHighRaw, 65536);
    // Ticks 5 and 7 leave tick 6 empty, so those two prices do not bound one range.
    assert.equal(pos.rangeUnbroken, false);
    const neighbours = decodeClmmPosition({globalState: CLMM_STATE, groups: [clmmGroup(0, [[5, 6400], [6, 6400], [7, 2560]])]});
    assert.equal(neighbours.rangeUnbroken, true);
    assert.equal(neighbours.priceLowRaw, 1024);
    assert.equal(neighbours.priceHighRaw, 65536);

    const above = decodeClmmPosition({globalState: CLMM_STATE, groups: [clmmGroup(0, [[7, 2560]])]});
    assert.equal(above.amountARaw, 10);
    assert.equal(above.inRange, false);
    assert.equal(above.priceLowRaw, 16384);
    assert.equal(above.priceHighRaw, 65536);
    assert.equal(above.rangeUnbroken, true);

    // Liquidity on both sides of the active tick but none on it: not earning, so not in range.
    const gap = decodeClmmPosition({globalState: CLMM_STATE, groups: [clmmGroup(0, [[4, 6400], [7, 2560]])]});
    assert.equal(gap.inRange, false);

    assert.equal(decodeClmmPosition({globalState: CLMM_STATE, groups: [clmmGroup(0, [])]}), null);
});

test('decodeClmmPosition values shares by tick liquidity over total shares, fees included', () => {
    // Wallet holds all 6400 shares of slot 5; the tick's liquidity has grown to 7000 with fees.
    // Effective liquidity is then 6400 * 7000 / 6400 = 7000. At tick 5 (range ratio 2) that is 7000 / 64 of token A.
    const group = {
        group: 0,
        userShares: clmmBox([[5, 6400]]),
        tickShares: clmmBox([[5, 6400]]),
        tickLiquidity: clmmBox([[5, 7000]]),
    };
    const pos = decodeClmmPosition({globalState: CLMM_STATE, groups: [group]});
    assert.equal(pos.amountARaw, 7000 / 64);
    assert.equal(pos.amountBRaw, 0);

    assert.throws(
        () => decodeClmmPosition({
            globalState: CLMM_STATE,
            groups: [{group: 0, userShares: clmmBox([[5, 1]]), tickShares: clmmBox([]), tickLiquidity: clmmBox([])}],
        }),
        /user shares but no total shares/
    );
});

test('CLMM pool box names are big-endian group keys with the "l" shares prefix', () => {
    assert.equal(clmmLiquidityBoxName(0), 'AAAAAAAAAAA=');
    assert.equal(clmmSharesBoxName(0), 'bAAAAAAAAAAA');
    const shares = base64ToBytes(clmmSharesBoxName(FLIP));
    assert.deepEqual(Array.from(shares), [0x6c, 0, 0, 0, 0, 0, 0x0f, 0x42, 0x40]);
    assert.equal(bytesToBase64(base64ToBytes('SGVsbG8=')), 'SGVsbG8=');
    assert.equal(bytesToBase64(Uint8Array.from([1, 2])), 'AQI=');
});

test('computePortfolio values a CLMM position as share of pool TVL and skips APR out of range', () => {
    const pool = {
        poolId: '42',
        protocol: 'concentrated_liquidity',
        feeBps: 30,
        tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
        tokenB: {assetId: '31566704', symbol: 'USDC', decimals: 6},
        reserveA: '1100', // raw; with priceRaw 1 the pool holds 1100 + 1000 raw units of value
        reserveB: '1000',
        tvlUsd: 5000,
        aprFraction: 0.2,
        volume24hUsd: 100,
    };
    const groups = [
        clmmGroup(0, [[5, 6400], [7, 2560]]),
        clmmGroup(FLIP, [[1, 400]]),
    ];
    const inRange = decodeClmmPosition({globalState: CLMM_STATE, groups});
    const portfolio = computePortfolio({
        accounts: [],
        pools: [pool],
        clmmPositions: [{poolId: '42', ...inRange}],
    });
    const [position] = portfolio.positions;
    assert.equal(portfolio.poolCount, 1);
    assert.equal(position.inRange, true);
    assert.ok(Math.abs(position.share - 0.1) < 1e-12); // (110 + 100) / (1100 + 1000)
    assert.ok(Math.abs(position.usdValue - 500) < 1e-9);
    assert.ok(Math.abs(portfolio.totalUsd - 500) < 1e-9);
    assert.equal(position.aprFraction, 0.2);
    assert.equal(position.hasStakedLp, false);
    assert.deepEqual([position.priceLow, position.priceNow, position.priceHigh], [1 / 16, 1, 65536]);
    assert.deepEqual(
        [0.08911041, 0.1039905, 1.23456, 123.456, 15230.4, 0.000000123456, 2].map(formatPrice),
        ['0.08911', '0.104', '1.235', '123.5', '15,230', '0.0000001235', '2']
    );

    const outOfRange = decodeClmmPosition({globalState: CLMM_STATE, groups: [clmmGroup(0, [[7, 2560]])]});
    const idle = computePortfolio({accounts: [], pools: [pool], clmmPositions: [{poolId: '42', ...outOfRange}]});
    assert.equal(idle.positions[0].inRange, false);
    assert.equal(idle.positions[0].aprFraction, 0);
    assert.equal(idle.weightedApr, 0);
});

// Pool with LP token 700: 2 LP supply worth 1000 USD, so one LP token is worth 500 USD.
const LP_POOL = {
    poolId: '500',
    protocol: 'constant_product',
    feeBps: 30,
    tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
    tokenB: {assetId: '31566704', symbol: 'USDC', decimals: 6},
    lpToken: {assetId: '700', symbol: 'LP', decimals: 6},
    reserveA: '0',
    reserveB: '0',
    totalLpSupply: '2000000',
    tvlUsd: 1000,
    aprFraction: 0.05,
};
const REWARD_ASSET = {assetId: '950', symbol: 'RWD', decimals: 6};
const FACTORY_FARMS = [
    {
        farmId: '801',
        name: 'ALGO / USDC',
        aprFraction: 0.3,
        inputs: [{assetId: '700', symbol: 'LP', decimals: 6}],
        outputs: [REWARD_ASSET],
        state: farmState(),
    },
    {
        farmId: '802',
        name: 'TOK farm',
        aprFraction: 0.1,
        inputs: [{assetId: '900', symbol: 'TOK', decimals: 6}],
        outputs: [REWARD_ASSET],
        state: farmState({inputAssets: ['900']}),
    },
];
// After every lastUpdate and paidUntil of farmState.
const NOW = 5000;

// Local state of one account in a factory farm. rewards: units already credited; paid: the farm's index at that moment.
function factoryStake(appId, uint, {rewards = 0, paid = 0} = {}) {
    const entry = (name, value) => ({key: Buffer.from(name).toString('base64'), value: {type: 2, uint: value}});
    return {
        id: appId,
        'key-value': [entry('staked', uint), entry('rewards', rewards), entry('rewards_per_stake_paid', paid)],
    };
}

test('a factory farm releases its rewards over time, within its rate limit, and splits them by output weight', () => {
    // 500,000 reward units left for the 1,000 seconds up to the end; 1,000 units staked in total.
    const state = farmState({
        outputAssets: ['950', '951'],
        outputWeights: ['100', '3'],
        totalRewards: '500000',
        endTime: '3000',
        paidUntil: '3000',
    });
    const account = {staked: 100n, rewards: 7n, rewardsPerStakePaid: 0n};
    const pending = (farmStateAtTest, now, accountState = account) =>
        factoryFarmHolding({state: farmStateAtTest}, accountState, now).pendingRaw.map(p => p.raw);

    // Nothing new at the last update: only what was already credited.
    assert.deepEqual(pending(state, 2000), [700n, 21n]);
    // Half-way: 250,000 units released, a tenth of them for this account.
    assert.deepEqual(pending(state, 2500), [2500700n, 75021n]);
    // After the end nothing more is released.
    assert.deepEqual(pending(state, 9999), [5000700n, 150021n]);
    // A maximum rate per staked unit slows the release: 100,000 units in the same 500 seconds.
    assert.deepEqual(pending({...state, maxRate: '2000000000000000'}, 2500), [1000700n, 30021n]);
    // An account that already took its share of the index gets only the difference.
    assert.deepEqual(
        pending(state, 2500, {...account, rewardsPerStakePaid: 1500000000000n}),
        [1000700n, 30021n]
    );
    // A farm state older than the account state never produces a negative amount.
    assert.deepEqual(pending(state, 2000, {...account, rewardsPerStakePaid: 99n}), [700n, 21n]);
});

test('a farm that decays its stakes reports the stake that is left', () => {
    // Half of the stake is lost each second; two seconds have passed.
    const state = farmState({
        totalRewards: '500000',
        endTime: '3000',
        paidUntil: '3000',
        inputLossRate: '500000000000',
    });
    const holding = factoryFarmHolding({state}, {staked: 100n, rewards: 0n, rewardsPerStakePaid: 0n}, 2002);
    assert.equal(holding.stakedRaw, 25n);
});

test('farm rewards are computed per account, valued at the reward price and added to the total', () => {
    // The index stands at 3 reward units per staked unit (scaled by 1e10).
    const farm = {
        ...FACTORY_FARMS[0],
        outputs: [REWARD_ASSET, {assetId: '951', symbol: 'NOPRICE', decimals: 0}],
        state: farmState({outputAssets: ['950', '951'], outputWeights: ['2', '1'], rewardsPerStake: '30000000000'}),
    };
    const accounts = [
        // 1 LP since index 0: 3,000,000 units, plus 500,000 credited earlier.
        {amount: 0, assets: [], 'apps-local-state': [factoryStake(801, 1000000, {rewards: 500000})]},
        // 1 LP since index 2: 1,000,000 units.
        {amount: 0, assets: [], 'apps-local-state': [factoryStake(801, 1000000, {paid: 20000000000})]},
    ];
    assert.ok(assetIdsToPrice({accounts, pools: [LP_POOL], factoryFarms: [farm]}).includes('950'));

    const portfolio = computePortfolio({
        accounts,
        pools: [LP_POOL],
        factoryFarms: [farm],
        assetRows: [{assetId: '950', decimals: 6, symbol: 'RWD', usdPrice: 0.5}],
        now: NOW,
    });
    const position = portfolio.positions.find(p => p.poolId === '801');
    // 4,500,000 units: 9 RWD (weight 2, 6 decimals) worth 4.5 USD, and 4,500,000 NOPRICE without a price.
    assert.deepEqual(position.rewards, [
        {symbol: 'RWD', amount: 9, usdValue: 4.5},
        {symbol: 'NOPRICE', amount: 4500000, usdValue: null},
    ]);
    assert.equal(formatFarmRewards(position.rewards), 'To claim: 9 RWD + 4,500,000 NOPRICE');
    assert.equal(formatFarmRewards(position.rewards.slice(0, 1)), 'To claim: 9 RWD ($4.50)');
    assert.equal(portfolio.totals.rewards, 4.5);
    assert.equal(portfolio.totals.farms, 1000);
    // Written like a pool, with the logos of the pool behind the staked token.
    assert.equal(position.pairLabel, 'ALGO/USDC');
    assert.deepEqual(position.logoAssetIds, ['0', '31566704']);
    assert.equal(portfolio.totals.all, 1004.5);
    assert.equal(portfolio.unpricedCount, 1);
    // Rewards do not earn: the APR is the farm's own.
    assert.ok(Math.abs(portfolio.weightedApr - 0.3) < 1e-9);
});

test('factory farm stakes are valued by LP token price or by token price and summed across wallets', () => {
    const accounts = [
        {amount: 0, assets: [], 'apps-local-state': [factoryStake(801, 1000000), factoryStake(802, 4000000)]},
        {amount: 0, assets: [], 'apps-local-state': [factoryStake(801, 1000000)]},
    ];
    const portfolio = computePortfolio({
        accounts,
        pools: [LP_POOL],
        factoryFarms: FACTORY_FARMS,
        assetRows: [{assetId: '900', decimals: 6, symbol: 'TOK', usdPrice: 2.5}],
        now: NOW,
    });
    const lpFarm = portfolio.positions.find(p => p.poolId === '801');
    const tokFarm = portfolio.positions.find(p => p.poolId === '802');
    assert.equal(lpFarm.kind, 'farm');
    assert.equal(lpFarm.usdValue, 1000); // 2 LP across both wallets at 500 USD each
    assert.equal(lpFarm.amountA, 2);
    assert.equal(lpFarm.aprFraction, 0.3);
    assert.equal(lpFarm.url, 'https://app.pact.fi/farm/801');
    assert.equal(tokFarm.usdValue, 10); // 4 TOK at 2.5 USD
    assert.equal(portfolio.totals.farms, 1010);
    assert.equal(portfolio.poolCount, 0);
});

test('factory farm rows with no price are counted as unpriced, not valued at zero', () => {
    const portfolio = computePortfolio({
        accounts: [{amount: 0, assets: [], 'apps-local-state': [factoryStake(802, 4000000)]}],
        pools: [],
        factoryFarms: [FACTORY_FARMS[1]],
        assetRows: [],
        now: NOW,
    });
    assert.equal(portfolio.positions.length, 0);
    assert.equal(portfolio.unpricedCount, 1);
    assert.equal(portfolio.totals.farms, 0);
});

test('wallet holdings exclude pool LP tokens and unpriced assets, fold dust, and count unpriced ones', () => {
    const accounts = [{
        amount: 2000000, // 2 ALGO at 0.5 USD
        assets: [
            {'asset-id': 700, amount: 1000000}, // pool LP token, counted under liquidity instead
            {'asset-id': 900, amount: 1500000}, // TOK, 1.5 at 2 USD
            {'asset-id': 555, amount: 3}, // no price row
            {'asset-id': 666, amount: 400000}, // DUST, 0.4 at 1.25 USD = 0.5 USD, folded
        ],
        'apps-local-state': [],
    }];
    const assetRows = [
        {assetId: '0', decimals: 6, symbol: 'ALGO', usdPrice: 0.5},
        {assetId: '900', decimals: 6, symbol: 'TOK', usdPrice: 2},
        {assetId: '666', decimals: 6, symbol: 'DUST', usdPrice: 1.25},
    ];
    assert.deepEqual(
        assetIdsToPrice({accounts, pools: [LP_POOL], factoryFarms: FACTORY_FARMS}).sort(),
        ['0', '555', '666', '900', '950']
    );

    const portfolio = computePortfolio({accounts, pools: [LP_POOL], factoryFarms: [], assetRows});
    const wallet = portfolio.positions.filter(p => p.kind === 'wallet');
    assert.deepEqual(wallet.map(p => p.pairLabel), ['TOK', 'ALGO', 'DUST']); // sorted by USD value
    assert.deepEqual(wallet.map(p => p.usdValue), [3, 1, 0.5]);
    // The menu lists holdings from 1 USD and gives the rest one line; a limit of 0 lists everything.
    const folded = foldSmallRows(wallet, 1);
    assert.deepEqual(folded.rows.map(p => p.pairLabel), ['TOK', 'ALGO']);
    assert.deepEqual([folded.foldedCount, folded.foldedUsd], [1, 0.5]);
    assert.equal(foldSmallRows(wallet, 0).foldedCount, 0);
    assert.deepEqual(wallet.map(p => p.logoAssetIds), [['900'], ['0'], ['666']]);
    // Liquidity and farm rows are never folded.
    assert.equal(foldSmallRows([{kind: 'liquidity', usdValue: 0.2}], 1).rows.length, 1);
    assert.equal(portfolio.unpricedCount, 1);
    assert.equal(portfolio.totals.wallet, 4.5);
    assert.equal(portfolio.totals.liquidity, 500); // the LP token is valued once, as liquidity
    assert.equal(portfolio.totalUsd, 504.5);
    assert.equal(portfolio.poolCount, 1);
    assert.ok(Math.abs(portfolio.weightedApr - 0.05) < 1e-9);
});

test('totals add wallet, liquidity and farm values and APR weights only earning positions', () => {
    const accounts = [{
        amount: 1000000, // 1 ALGO at 0.5 USD, folded as dust
        assets: [{'asset-id': 700, amount: 1000000}], // half of the pool's LP supply
        'apps-local-state': [factoryStake(801, 1000000)], // 1 LP staked in a factory farm
    }];
    const portfolio = computePortfolio({
        accounts,
        pools: [LP_POOL],
        factoryFarms: [FACTORY_FARMS[0]],
        assetRows: [{assetId: '0', decimals: 6, symbol: 'ALGO', usdPrice: 0.5}],
        partial: true,
        now: NOW,
    });
    assert.equal(portfolio.totals.liquidity, 500);
    assert.equal(portfolio.totals.farms, 500);
    assert.equal(portfolio.totals.wallet, 0.5);
    assert.equal(portfolio.totals.all, 1000.5);
    assert.equal(portfolio.totalUsd, portfolio.totals.all);
    assert.ok(Math.abs(portfolio.weightedApr - 0.175) < 1e-9);
    assert.equal(portfolio.poolCount, 1);
    assert.equal(portfolio.partial, true);
});

test('a position is reported once when it leaves its range, and not when it could not be read', () => {
    const portfolio = (...clmm) => ({
        positions: [{poolId: '500', pairLabel: 'ALGO/USDC'}, ...clmm.map(([poolId, inRange]) => (
            {poolId, pairLabel: `POOL${poolId}`, inRange}
        ))],
    });
    const rangeByPool = new Map();
    // First sight of an out-of-range position is not a change.
    assert.deepEqual(trackRangeChanges(rangeByPool, portfolio(['1', true], ['2', false])), []);
    assert.deepEqual(trackRangeChanges(rangeByPool, portfolio(['1', false], ['2', false])), ['POOL1']);
    assert.deepEqual(trackRangeChanges(rangeByPool, portfolio(['1', false], ['2', true])), []);
    // Pool 2 is missing from a partial refresh, then comes back out of range.
    assert.deepEqual(trackRangeChanges(rangeByPool, portfolio(['1', true])), []);
    assert.deepEqual(trackRangeChanges(rangeByPool, portfolio(['1', true], ['2', false])), ['POOL2']);
});

test('the change of the total is measured against a sample at least a day old, for the same wallets', () => {
    const HOUR = 3600;
    const id = walletSetId([VALID_ADDR_1, VALID_ADDR_2]);
    assert.equal(id, walletSetId([VALID_ADDR_2, VALID_ADDR_1]));
    assert.notEqual(id, walletSetId([VALID_ADDR_1]));
    assert.match(id, /^[0-9a-f]{16}$/);

    let history = {walletsId: '', samples: []};
    const at = (hour, totalUsd) => ({walletsId: id, now: 1_000_000 + hour * HOUR, totalUsd});
    history = recordTotal(history, at(0, 1000));
    history = recordTotal(history, at(0.5, 1500)); // within the hour: not kept
    history = recordTotal(history, at(1, 1100));
    assert.deepEqual(history.samples.map(([, total]) => total), [1000, 1100]);

    // No sample is a day old yet.
    assert.equal(changeSinceYesterday(history, at(23, 1200)), null);
    // At hour 25.5 the samples of hour 0 and hour 1 are both a day old: the more recent one counts.
    const change = changeSinceYesterday(history, at(25.5, 1210));
    assert.ok(Math.abs(change.usd - 110) < 1e-9);
    assert.ok(Math.abs(change.fraction - 0.1) < 1e-9);
    assert.equal(change.hours, 25);
    assert.equal(formatChange(change), '+$110.00 (+10.0%) in 25 h');
    assert.equal(formatChange({usd: -42.5, fraction: -0.034, hours: 24}), '-$42.50 (-3.4%) in 24 h');
    // Under half a cent there is nothing to call a gain.
    assert.equal(formatChange({usd: 0.0004, fraction: 0.0000001, hours: 44}), '$0.00 (0.0%) in 44 h');
    assert.equal(formatChange({usd: 0.42, fraction: 0.0001, hours: 24}), '+$0.42 (+0.0%) in 24 h');

    // Samples older than two days are dropped; other wallets start a new history.
    history = recordTotal(history, at(48.5, 900));
    assert.deepEqual(history.samples.map(([, total]) => total), [1100, 900]);
    assert.equal(changeSinceYesterday(history, {...at(49, 900), walletsId: 'other'}), null);
    assert.deepEqual(recordTotal(history, {...at(49, 5), walletsId: 'other'}).samples, [[1_000_000 + 49 * HOUR, 5]]);
});

test('old farm rewards add what is credited, the index gain on the stake and the share released since', () => {
    const farmState = decodeLegacyFarmState(OLD_FARM_GLOBAL);
    const accounts = [{'apps-local-state': [{id: 800, 'key-value': oldFarmLocal()}]}];
    const [accountState] = legacyFarmStakes(accounts, [OLD_FARM]);
    assert.deepEqual(legacyFarmIdsToRead(accounts, [OLD_FARM]), ['800']);
    assert.equal(hasLegacyStake(accounts), true);
    const pending = now => legacyFarmPending(farmState, accountState, now).map(reward => [reward.assetId, reward.raw]);

    // Index gain (3.5 - 1) * 1000 = 2500 RWD units. Half the period has run and the stake is a quarter
    // of the farm: 0.25 * 8000 * 0.5 = 1000 RWD units and 0.25 * 400 * 0.5 = 50 microALGO.
    assert.deepEqual(pending(5050), [['950', 10n + 2500n + 1000n], ['0', 7n + 50n]]);
    // After the period nothing more is released while no next period is set.
    assert.deepEqual(pending(9000), [['950', 10n + 2500n + 2000n], ['0', 7n + 100n]]);
    // With a next period of 400 s releasing 1600 RWD units, 200 s into it: 0.25 * 1600 * 0.5 = 200 more.
    const withNext = decodeLegacyFarmState([...OLD_FARM_GLOBAL, ...legacyFarmEntries({NextDuration: 400})]);
    assert.deepEqual(
        legacyFarmPending(withNext, accountState, 5300).map(reward => reward.raw),
        [10n + 2500n + 2000n + 200n, 107n]
    );
    assert.throws(() => decodeLegacyFarmState([]), /missing RewardAssetIDs/);

    // In the portfolio: 35.10 RWD at 2 USD and 0.000057 ALGO at 0.5 USD count as rewards, on a row
    // that is itself worth nothing because the staked LP tokens are valued with their pool.
    const assetRows = [
        {assetId: '0', decimals: 6, symbol: 'ALGO', usdPrice: 0.5},
        {assetId: '950', decimals: 2, symbol: 'RWD', usdPrice: 2},
    ];
    assert.ok(assetIdsToPrice({accounts, pools: [], farms: [OLD_FARM]}).includes('950'));
    const portfolio = computePortfolio({
        accounts, pools: [], farms: [OLD_FARM], legacyFarmStates: new Map([['800', farmState]]), assetRows, now: 5050,
    });
    const [row] = portfolio.positions;
    assert.equal(row.protocolShort, 'Old farm');
    assert.equal(row.usdValue, 0);
    assert.deepEqual(row.rewards.map(reward => [reward.symbol, reward.amount]), [['RWD', 35.1], ['ALGO', 0.000057]]);
    assert.ok(Math.abs(portfolio.totals.rewards - (70.2 + 0.0000285)) < 1e-9);
    assert.equal(portfolio.totals.farms, 0);

    // Stake withdrawn: only what was credited remains, and no farm state is needed for it.
    const left = [{'apps-local-state': [{id: 800, 'key-value': oldFarmLocal({Staked: 0})}]}];
    assert.deepEqual(legacyFarmIdsToRead(left, [OLD_FARM]), []);
    assert.equal(hasLegacyStake(left), true);
    const leftover = computePortfolio({accounts: left, pools: [], farms: [OLD_FARM], assetRows, now: 5050});
    assert.deepEqual(leftover.positions[0].rewards.map(reward => reward.amount), [0.1, 0.000007]);
    // A stake whose farm state could not be read shows no reward row, not a wrong one.
    assert.equal(computePortfolio({accounts, pools: [], farms: [OLD_FARM], assetRows, now: 5050}).positions.length, 0);
});

test('redactUrl never exposes an account address or a box name', () => {
    assert.equal(
        redactUrl(`https://node.example/v2/accounts/${VALID_ADDR_1}`),
        'https://node.example/v2/accounts/<address>'
    );
    assert.equal(
        redactUrl('https://node.example/v2/applications/7/box?name=b64%3AdQAA'),
        'https://node.example/v2/applications/7/box'
    );
});

test('matchUserBoxNames keeps only the position boxes of the given account', () => {
    const keys = [VALID_ADDR_1, VALID_ADDR_2].map(addressToPublicKey);
    const boxName = (prefix, key, group) => bytesToBase64(
        Uint8Array.from([prefix.charCodeAt(0), ...key, ...base64ToBytes(clmmLiquidityBoxName(group))])
    );
    const mine = boxName('u', keys[1], FLIP + 3);
    const names = [
        mine,
        boxName('u', new Uint8Array(32).fill(9), 0), // another account
        boxName('x', keys[0], 0), // right length, wrong prefix
        clmmLiquidityBoxName(0),
        clmmSharesBoxName(0),
    ];
    assert.deepEqual(matchUserBoxNames(names, keys[1]), [{name: mine, group: FLIP + 3}]);
    assert.deepEqual(matchUserBoxNames(names, keys[0]), []);
});

test('decodeGlobalState reads uints, treats an omitted uint as zero and skips bytes', () => {
    const key = text => bytesToBase64(new TextEncoder().encode(text));
    assert.deepEqual(decodeGlobalState([
        {key: key('current_tick'), value: {type: 2, uint: 42}},
        {key: key('d'), value: {type: 2}},
        {key: key('vault'), value: {type: 1, bytes: 'AAAA'}},
    ]), {current_tick: 42, d: 0});
});

test('positions in pools without a TVL or LP supply are counted as unpriced, not valued at zero', () => {
    const pool = {
        tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
        tokenB: {assetId: '5', symbol: 'TOK', decimals: 6},
        reserveA: '1000000',
        reserveB: '1000000',
    };
    const portfolio = computePortfolio({
        accounts: [{assets: [{'asset-id': 11, amount: 10}, {'asset-id': 12, amount: 10}]}],
        pools: [
            {...pool, poolId: '1', lpToken: {assetId: '11', decimals: 6}, totalLpSupply: '100', tvlUsd: 0},
            {...pool, poolId: '2', lpToken: {assetId: '12', decimals: 6}, totalLpSupply: '0', tvlUsd: 50},
            {...pool, poolId: '3', protocol: 'concentrated_liquidity', tvlUsd: 0},
        ],
        clmmPositions: [{
            poolId: '3', amountARaw: 10, amountBRaw: 10, priceRaw: 1, priceLowRaw: 0.5, priceHighRaw: 2, inRange: true,
        }],
    });
    assert.deepEqual(portfolio.positions, []);
    assert.equal(portfolio.unpricedCount, 3);
});

test('portfolioShares gives each non-empty part its share of the total', () => {
    const shares = portfolioShares({wallet: 50, liquidity: 30, farms: 20, rewards: 0});
    assert.deepEqual(shares.map(part => part.key), ['wallet', 'liquidity', 'farms']);
    assert.deepEqual(shares.map(part => part.share), [0.5, 0.3, 0.2]);
    assert.deepEqual(portfolioShares({wallet: 0, liquidity: 0, farms: 0, rewards: 0}), []);
});

test('rangeBarMarker places the price against the range on a log scale', () => {
    const {start, end} = RANGE_BAR_BAND;
    assert.equal(rangeBarMarker({low: 1, high: 4, now: 1}), start);
    assert.equal(rangeBarMarker({low: 1, high: 4, now: 4}), end);
    assert.equal(rangeBarMarker({low: 1, high: 4, now: 2}), 0.5);
    // Outside the range the marker leaves the band, and far outside it stops near the edge.
    assert.ok(rangeBarMarker({low: 1, high: 4, now: 0.8}) < start);
    assert.ok(rangeBarMarker({low: 1, high: 4, now: 5}) > end);
    assert.equal(rangeBarMarker({low: 1, high: 4, now: 1e9}), 0.97);
    assert.equal(rangeBarMarker({low: 1, high: 4, now: 1e-9}), 0.03);
    // A very wide range keeps the marker inside the band.
    const wide = rangeBarMarker({low: 1e-6, high: 1e6, now: 3});
    assert.ok(wide > start && wide < end);
    for (const bad of [{low: 0, high: 4, now: 1}, {low: 4, high: 4, now: 4}, {low: 1, high: Infinity, now: 2}, {low: 1, high: 4, now: 0}])
        assert.equal(rangeBarMarker(bad), null);
});

test('dailyEarningsUsd is a day of the weighted APR on pools and farms', () => {
    assert.equal(dailyEarningsUsd({weightedApr: 0.365, totals: {wallet: 5000, liquidity: 600, farms: 400, rewards: 9}}), 1);
    assert.equal(formatUsd(0.8796, {cents: true}), '$0.88');
    assert.equal(formatUsd(0.8796), '$0.8796');
});

test('rangeEdgeDistance measures the price move to the nearest bound, or back to the range', () => {
    assert.deepEqual(rangeEdgeDistance({low: 90, high: 120, now: 100}), {side: 'lower', fraction: 0.1});
    assert.deepEqual(rangeEdgeDistance({low: 50, high: 110, now: 100}), {side: 'upper', fraction: 0.1});
    assert.deepEqual(rangeEdgeDistance({low: 110, high: 120, now: 100}), {side: 'below', fraction: 0.1});
    assert.deepEqual(rangeEdgeDistance({low: 50, high: 80, now: 100}), {side: 'above', fraction: 0.2});
    assert.equal(rangeEdgeDistance({low: 0, high: 80, now: 100}), null);
    assert.equal(rangeEdgeDistance({low: 80, high: 80, now: 80}), null);
    assert.equal(rangeEdgeDistance({low: 80, high: Infinity, now: 90}), null);
    assert.equal(rangeEdgeDistance({low: 80, high: 90, now: Infinity}), null);
});

test('trackRangeEdges alerts once per approach, never on first sight and never for a broken or left range', () => {
    const at = (priceNow, more = {}) => ({
        positions: [{poolId: '1', pairLabel: 'A/B', inRange: true, rangeUnbroken: true, priceLow: 80, priceHigh: 120, priceNow, ...more}],
    });
    const near = new Map();
    // First sight close to the edge: recorded, not announced.
    assert.deepEqual(trackRangeEdges(near, at(81), 0.02), []);
    // Back between the alert distance (2%) and the re-arm distance (3%): still quiet, and not re-armed.
    assert.deepEqual(trackRangeEdges(near, at(82.2), 0.02), []);
    assert.deepEqual(trackRangeEdges(near, at(81), 0.02), []);
    // Well back inside, then close again: one alert, and none while it stays close.
    assert.deepEqual(trackRangeEdges(near, at(100), 0.02), []);
    const [alert] = trackRangeEdges(near, at(81), 0.02);
    assert.deepEqual([alert.pairLabel, alert.side], ['A/B', 'lower']);
    assert.deepEqual(trackRangeEdges(near, at(80.5), 0.02), []);
    // Leaving the range is the other alert; coming back in close to the edge is not announced either.
    assert.deepEqual(trackRangeEdges(near, at(79, {inRange: false}), 0.02), []);
    assert.deepEqual(trackRangeEdges(near, at(80.5), 0.02), []);
    // The upper edge, on a position seen far from it first.
    const other = new Map();
    trackRangeEdges(other, at(100), 0.02);
    assert.equal(trackRangeEdges(other, at(119), 0.02)[0].side, 'upper');
    // A gap in the liquidity: the two prices bound no range, so nothing is said. Off at 0.
    const broken = new Map();
    trackRangeEdges(broken, at(100, {rangeUnbroken: false}), 0.02);
    assert.deepEqual(trackRangeEdges(broken, at(81, {rangeUnbroken: false}), 0.02), []);
    assert.deepEqual(trackRangeEdges(new Map([['1', false]]), at(81), 0), []);
});

test('trackClaimable says once that the rewards reached the amount, and again only after a claim', () => {
    const rewards = usd => ({totals: {rewards: usd}});
    const state = {};
    assert.equal(trackClaimable(state, rewards(25), 20), false);
    assert.equal(trackClaimable(state, rewards(30), 20), false);
    assert.equal(trackClaimable(state, rewards(1), 20), false);
    assert.equal(trackClaimable(state, rewards(20), 20), true);
    assert.equal(trackClaimable(state, rewards(22), 20), false);
    assert.equal(trackClaimable({above: false}, rewards(50), 0), false);
});

test('disguisePortfolio scales what depends on the holdings and drops the pool share', () => {
    const portfolio = {
        positions: [
            {kind: 'liquidity', amountA: 10, amountB: 4, usdValue: 100, feesA: 1, feesB: 0.5, feesUsd: 3, share: 0.02, tvlUsd: 5000, aprFraction: 0.1, priceNow: 2},
            {kind: 'farm', amountA: 5, amountB: 0, usdValue: 50, rewards: [{symbol: 'X', amount: 2, usdValue: 6}, {symbol: 'Y', amount: 1, usdValue: null}]},
            {kind: 'wallet', amountA: 7, amountB: 0, usdValue: 70},
        ],
        totals: {wallet: 70, liquidity: 100, farms: 50, rewards: 6, all: 226},
        totalUsd: 226,
        weightedApr: 0.1,
    };
    const shown = disguisePortfolio(portfolio, 0.5);
    assert.deepEqual(shown.positions[0], {kind: 'liquidity', amountA: 5, amountB: 2, usdValue: 50, feesA: 0.5, feesB: 0.25, feesUsd: 1.5, share: null, tvlUsd: 5000, aprFraction: 0.1, priceNow: 2});
    assert.deepEqual(shown.positions[1].rewards, [{symbol: 'X', amount: 1, usdValue: 3}, {symbol: 'Y', amount: 0.5, usdValue: null}]);
    assert.deepEqual(shown.positions[2], {kind: 'wallet', amountA: 3.5, amountB: 0, usdValue: 35});
    assert.deepEqual(shown.totals, {wallet: 35, liquidity: 50, farms: 25, rewards: 3, all: 113});
    assert.deepEqual([shown.totalUsd, shown.weightedApr], [113, 0.1]);
    assert.equal(portfolio.positions[0].share, 0.02);
});
