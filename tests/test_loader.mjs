import assert from 'node:assert/strict';
import test from 'node:test';

import {CancelledError, fetchAllPages, limitConcurrency, loadPortfolio} from '../lib/loader.js';
import {
    addressToPublicKey,
    base64ToBytes,
    bytesToBase64,
    clmmLiquidityBoxName,
    clmmSharesBoxName,
    clmmUserBoxPrefix,
} from '../lib/pact.js';
import {CLMM_STATE, OLD_FARM, OLD_FARM_GLOBAL, algorandAddress, clmmBox, farmState, oldFarmLocal} from './helpers.mjs';

const WALLET = algorandAddress(new Uint8Array(32).fill(1));
const PACT = 'https://pact.test/api/v1';
const ALGOD = 'https://algod.test';
const CLMM_POOL_ID = '42';

const b64 = text => bytesToBase64(new TextEncoder().encode(text));
const uintEntry = (name, uint) => ({key: b64(name), value: {type: 2, uint}});
const positionBoxName = (publicKey, group) => bytesToBase64(Uint8Array.from([
    ...base64ToBytes(clmmUserBoxPrefix(publicKey)),
    ...base64ToBytes(clmmLiquidityBoxName(group)),
]));

// One wallet holding 2 ALGO, 3 TOK (priced 2 USD), 1 NOPRICE, half the LP supply of pool 500,
// a stake of 1 LP in factory farm 801, and a CLMM position in pool 42.
function chainAndApi() {
    const lpPool = {
        poolId: '500',
        protocol: 'constant_product',
        feeBps: 30,
        tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
        tokenB: {assetId: '31566704', symbol: 'USDC', decimals: 6},
        lpToken: {assetId: '700', symbol: 'LP', decimals: 6},
        reserveA: '4000000',
        reserveB: '6000000',
        totalLpSupply: '2000000',
        tvlUsd: 1000,
        aprFraction: 0.05,
    };
    const clmmPool = {
        poolId: CLMM_POOL_ID,
        protocol: 'concentrated_liquidity',
        feeBps: 30,
        tokenA: {assetId: '0', symbol: 'ALGO', decimals: 6},
        tokenB: {assetId: '31566704', symbol: 'USDC', decimals: 6},
        reserveA: '1100',
        reserveB: '1000',
        tvlUsd: 5000,
        aprFraction: 0.2,
    };
    const userBox = positionBoxName(addressToPublicKey(WALLET), 0);
    const boxes = new Map([
        // Effective liquidity: 3200 * 12800 / 6400 = 6400 on tick 5, 1280 * 5120 / 2560 = 2560 on tick 7.
        [userBox, clmmBox([[5, 3200], [7, 1280]])],
        [clmmSharesBoxName(0), clmmBox([[5, 6400], [7, 2560]])],
        [clmmLiquidityBoxName(0), clmmBox([[5, 12800], [7, 5120]])],
    ]);
    return {
        account: {
            amount: 2_000_000,
            assets: [
                {'asset-id': 900, amount: 3_000_000},
                {'asset-id': 901, amount: 5},
                {'asset-id': 700, amount: 1_000_000},
            ],
            // 1 LP staked, with 5,000,000 reward units credited and not yet claimed.
            'apps-local-state': [{
                id: 801,
                'key-value': [uintEntry('staked', 1_000_000), uintEntry('rewards', 5_000_000)],
            }],
        },
        factoryFarms: [
            {
                farmId: '801',
                name: 'ALGO / USDC',
                aprFraction: 0.3,
                inputs: [{assetId: '700', symbol: 'LP', decimals: 6}],
                outputs: [{assetId: '950', symbol: 'RWD', decimals: 6}],
                state: farmState(),
            },
            {
                farmId: '802',
                name: 'Other',
                aprFraction: 0.1,
                inputs: [{assetId: '900', symbol: 'TOK', decimals: 6}],
                outputs: [{assetId: '950', symbol: 'RWD', decimals: 6}],
                state: farmState({inputAssets: ['900']}),
            },
        ],
        lpPool,
        clmmPool,
        morePools: [],
        clmmListExtra: [],
        assets: [
            {assetId: '0', symbol: 'ALGO', decimals: 6, usdPrice: 0.5},
            {assetId: '900', symbol: 'TOK', decimals: 6, usdPrice: 2},
            {assetId: '901', symbol: 'NOPRICE', decimals: 0},
            {assetId: '950', symbol: 'RWD', decimals: 6, usdPrice: 0.1},
        ],
        userBox,
        boxes,
        // Pact's deposit records: 5760 of the 6400 units of liquidity held on tick 5 were deposited, so the
        // other tenth is fees; tick 7 holds what was deposited.
        basis: [{
            poolId: CLMM_POOL_ID,
            firstAt: 1_700_000_000_500,
            principal: [{tickLower: 5, tickUpper: 6, liquidity: '5760'}, {tickLower: 7, tickUpper: 8, liquidity: '2560'}],
        }],
        // A second account's position box in the same pool.
        foreignBox: positionBoxName(new Uint8Array(32).fill(7), 0),
    };
}

// A fetchJson over the fixture. `fail(url)` returning true makes that request reject.
function fakeFetch(world, {fail = () => false, ignorePrefix = false} = {}) {
    const requests = [];
    const fetchJson = async rawUrl => {
        requests.push(rawUrl);
        const url = new URL(rawUrl);
        if (fail(url))
            throw new Error(`HTTP 500 from ${url.pathname}`);
        const ids = (url.searchParams.get('ids') || '').split(',');
        const path = url.pathname;
        // The id limits of the real API, which answers HTTP 400 beyond them.
        if (ids.length > (path === '/api/v1/pools' ? 100 : 200))
            throw new Error(`HTTP 400 from ${path}: too many ids`);
        if (path === `/v2/accounts/${WALLET}`)
            return world.account;
        if (path === '/api/v1/factory-farms')
            return {data: world.factoryFarms};
        if (path === '/api/v1/farms')
            return {data: [OLD_FARM], meta: {page: {hasMore: false}}};
        if (path === `/v2/applications/${OLD_FARM.farmId}`)
            return {params: {'global-state': OLD_FARM_GLOBAL}};
        if (path === '/api/v1/pools/by-lp') {
            const rows = [world.lpPool, ...world.morePools].filter(pool => ids.includes(pool.lpToken.assetId));
            return {data: rows.map(({poolId, lpToken}) => ({poolId, lpToken}))};
        }
        if (path === '/api/v1/pools' && url.searchParams.get('protocol') === 'concentrated_liquidity')
            return {data: [world.clmmPool, ...world.clmmListExtra], meta: {page: {hasMore: false}}};
        if (path === '/api/v1/pools') {
            const rows = [world.lpPool, ...world.morePools].filter(pool => ids.includes(pool.poolId));
            return {data: rows, meta: {page: {hasMore: false}}};
        }
        if (path === '/api/v1/assets')
            return {data: world.assets.filter(row => ids.includes(row.assetId))};
        if (path === '/api/v1/clamm-pools/basis' && url.searchParams.get('sender') === WALLET)
            return {data: {basis: world.basis}};
        if (path === `/v2/applications/${CLMM_POOL_ID}/boxes`) {
            const prefix = url.searchParams.get('prefix').replace('b64:', '');
            const names = [world.userBox, world.foreignBox];
            return {boxes: names.filter(name => ignorePrefix || name.startsWith(prefix.slice(0, 40))).map(name => ({name}))};
        }
        if (path === `/v2/applications/${CLMM_POOL_ID}/box`)
            return {value: bytesToBase64(world.boxes.get(url.searchParams.get('name').replace('b64:', '')))};
        if (path === `/v2/applications/${CLMM_POOL_ID}`)
            return {params: {'global-state': Object.entries(CLMM_STATE).map(([name, uint]) => uintEntry(name, uint))}};
        throw new Error(`unexpected request ${rawUrl}`);
    };
    return {fetchJson, requests};
}

const NOW = 5000;
const load = fetchJson => loadPortfolio({fetchJson, wallets: [WALLET], pactBase: PACT, algodBase: ALGOD, now: NOW});
const byId = portfolio => Object.fromEntries(portfolio.positions.map(pos => [pos.poolId ?? pos.pairLabel, pos]));
// The wallet's CLMM share: 110 raw units of token A at price 1, in a pool holding 1100 + 1000.
const CLMM_SHARE = 110 / 2100;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('loadPortfolio values wallet, LP, farm and CLMM positions from the two APIs', async () => {
    const {fetchJson, requests} = fakeFetch(chainAndApi());
    const portfolio = await load(fetchJson);
    const positions = byId(portfolio);

    near(positions['500'].usdValue, 500); // half the LP supply of a 1000 USD pool
    near(positions['801'].usdValue, 500); // 1 LP staked, 500 USD each
    near(positions.TOK.usdValue, 6);
    near(positions.ALGO.usdValue, 1);
    near(positions[CLMM_POOL_ID].share, CLMM_SHARE);
    near(positions[CLMM_POOL_ID].usdValue, 5000 * CLMM_SHARE);
    assert.equal(positions[CLMM_POOL_ID].inRange, true);

    near(portfolio.totals.liquidity, 500 + 5000 * CLMM_SHARE);
    near(portfolio.totals.farms, 500);
    near(portfolio.totals.rewards, 0.5); // 5 RWD at 0.1 USD
    near(portfolio.totals.wallet, 7);
    assert.equal(portfolio.unpricedCount, 1);
    assert.equal(portfolio.partial, false);

    // The LP token is not priced as a wallet asset, and no list is downloaded that the wallet does not need.
    assert.ok(!requests.some(url => url.includes('/farms?')), 'legacy farm list fetched without a legacy stake');
    assert.ok(!requests.some(url => url.includes('/assets?') && /[=,]700(,|$)/.test(url)));
});

test('rewards in an old farm are read from its state on chain, and only with a stake still in it', async () => {
    const world = chainAndApi();
    world.account['apps-local-state'].push({id: Number(OLD_FARM.farmId), 'key-value': oldFarmLocal()});
    const staked = fakeFetch(world);
    const portfolio = await load(staked.fetchJson);
    // 10 credited + (3.5 - 1) * 1000 index gain = 2,510 units = 25.10 RWD at 0.1 USD, and 7 microALGO
    // at 0.5 USD, on top of the 0.5 USD of the factory farm.
    near(portfolio.totals.rewards, 0.5 + 2.51 + 0.0000035);
    assert.deepEqual(byId(portfolio)[OLD_FARM.farmId].rewards.map(reward => reward.amount), [25.1, 0.000007]);
    // The 1,000 staked LP units are valued with their pool: 0.001 LP at 500 USD.
    near(byId(portfolio)['500'].usdValue, 500.5);
    assert.equal(portfolio.partial, false);

    const unreadable = fakeFetch(world, {fail: url => url.pathname === `/v2/applications/${OLD_FARM.farmId}`});
    const partial = await load(unreadable.fetchJson);
    near(partial.totals.rewards, 0.5);
    assert.equal(partial.partial, true);

    world.account['apps-local-state'].at(-1)['key-value'] = oldFarmLocal({Staked: 0});
    const withdrawn = fakeFetch(world);
    // Only the credited 10 units (0.10 RWD) and 7 microALGO remain.
    near((await load(withdrawn.fetchJson)).totals.rewards, 0.5 + 0.01 + 0.0000035);
    assert.ok(!withdrawn.requests.some(url => url.includes(`/v2/applications/${OLD_FARM.farmId}`)));
});

test('an unreadable CLMM pool or price list leaves the rest and marks the total partial', async () => {
    const brokenPool = fakeFetch(chainAndApi(), {fail: url => url.pathname.endsWith('/boxes')});
    const withoutClmm = await load(brokenPool.fetchJson);
    assert.equal(withoutClmm.partial, true);
    assert.equal(withoutClmm.positions.some(pos => pos.poolId === CLMM_POOL_ID), false);
    near(withoutClmm.totals.liquidity, 500);

    const brokenPrices = fakeFetch(chainAndApi(), {fail: url => url.pathname.endsWith('/assets')});
    const withoutPrices = await load(brokenPrices.fetchJson);
    assert.equal(withoutPrices.partial, true);
    assert.equal(withoutPrices.totals.wallet, 0);
    near(withoutPrices.totals.liquidity, 500 + 5000 * CLMM_SHARE);
});

test('required data that cannot be read rejects instead of showing an empty portfolio', async () => {
    for (const path of [`/v2/accounts/${WALLET}`, '/api/v1/pools/by-lp', '/api/v1/pools']) {
        const {fetchJson} = fakeFetch(chainAndApi(), {fail: url => url.pathname === path});
        await assert.rejects(load(fetchJson), /HTTP 500/, path);
    }
});

test('a cancelled request rejects even where a failure would only mean a partial total', async () => {
    const {fetchJson} = fakeFetch(chainAndApi());
    const cancelling = async url => {
        if (url.includes('/boxes'))
            throw new CancelledError();
        return fetchJson(url);
    };
    await assert.rejects(load(cancelling), CancelledError);
});

test('position boxes of other accounts are ignored when a node does not filter by prefix', async () => {
    const {fetchJson} = fakeFetch(chainAndApi(), {ignorePrefix: true});
    const portfolio = await load(fetchJson);
    near(byId(portfolio)[CLMM_POOL_ID].share, CLMM_SHARE);
});

test('id lists are split to the limits of the Pact API', async () => {
    // 250 more LP tokens in the wallet, each worth 1 USD: more than one request of asset ids and of pool ids.
    const world = chainAndApi();
    for (let i = 0; i < 250; i++) {
        const assetId = String(10_000 + i);
        world.account.assets.push({'asset-id': Number(assetId), amount: 1_000_000});
        world.morePools.push({
            ...world.lpPool,
            poolId: String(20_000 + i),
            lpToken: {assetId, symbol: 'LP', decimals: 6},
            totalLpSupply: '1000000',
            tvlUsd: 1,
        });
    }
    const portfolio = await load(fakeFetch(world).fetchJson);
    assert.equal(portfolio.partial, false);
    near(portfolio.totals.liquidity, 250 + 500 + 5000 * CLMM_SHARE);
});

test('a pool list that ignores the protocol filter does not turn every pool into a CLMM lookup', async () => {
    const world = chainAndApi();
    world.clmmListExtra.push({...world.lpPool, poolId: '777'});
    const {fetchJson, requests} = fakeFetch(world);
    const portfolio = await load(fetchJson);
    assert.equal(portfolio.partial, false);
    assert.ok(!requests.some(url => url.includes('/applications/777')));
});

test('requests are sent a few at a time, and a failed one does not block the queue', async () => {
    let inFlight = 0;
    let peak = 0;
    const slow = async value => {
        peak = Math.max(peak, ++inFlight);
        await new Promise(resolve => setTimeout(resolve, 1));
        inFlight--;
        if (value === 3)
            throw new Error('failed');
        return value * 2;
    };
    const limited = limitConcurrency(slow, 2);
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map(value => limited(value)));
    assert.equal(peak, 2);
    assert.deepEqual(results.map(result => result.value ?? result.reason.message), [2, 4, 'failed', 8, 10]);

    // Two wallets and several CLMM pools: the loader itself never exceeds its limit.
    const world = chainAndApi();
    const {fetchJson} = fakeFetch(world);
    inFlight = 0;
    peak = 0;
    const counting = async url => {
        peak = Math.max(peak, ++inFlight);
        await new Promise(resolve => setTimeout(resolve, 1));
        inFlight--;
        return fetchJson(url);
    };
    await loadPortfolio({fetchJson: counting, wallets: [WALLET], pactBase: PACT, algodBase: ALGOD, now: NOW});
    assert.ok(peak > 1 && peak <= 4, `peak ${peak}`);
});

test('fetchAllPages follows cursors and refuses a list that never ends', async () => {
    const pages = {
        '': {data: [1, 2], meta: {page: {hasMore: true, nextCursor: 'c 1'}}},
        'c 1': {data: [3], meta: {page: {hasMore: false}}},
    };
    const paged = async url => pages[new URL(url).searchParams.get('cursor') ?? ''];
    assert.deepEqual(await fetchAllPages(paged, 'https://pact.test/list?x=1'), [1, 2, 3]);

    const endless = async () => ({data: [1], meta: {page: {hasMore: true, nextCursor: 'again'}}});
    await assert.rejects(fetchAllPages(endless, 'https://pact.test/list?x=1'), /more than 50 pages/);
    await assert.rejects(fetchAllPages(async () => ({}), 'https://pact.test/list?x=1'), /unexpected list response/);
});

test('fees earned come from Pact\'s deposit records, and the address goes to Pact only when asked', async () => {
    const withFees = fetchJson => loadPortfolio({fetchJson, wallets: [WALLET], pactBase: PACT, algodBase: ALGOD, now: NOW, feesFromPact: true});
    const asked = fakeFetch(chainAndApi());
    const position = byId(await withFees(asked.fetchJson))[CLMM_POOL_ID];
    // Tick 5 holds 100 of the position's 110 units of token A, and a tenth of it is fees.
    near(position.feesUsd, 5000 * CLMM_SHARE * 10 / 110);
    near(position.feesA, 10 / 1e6);
    assert.equal(position.feesB, 0);
    assert.equal(position.feesSince, 1_700_000_000);
    assert.equal(asked.requests.filter(url => url.includes(WALLET) && url.startsWith(PACT)).length, 1);

    const notAsked = fakeFetch(chainAndApi());
    assert.equal(byId(await load(notAsked.fetchJson))[CLMM_POOL_ID].feesUsd, undefined);
    assert.equal(notAsked.requests.some(url => url.includes(WALLET) && url.startsWith(PACT)), false);

    // Records that cannot be read, or that do not cover a held tick, give no figure and nothing else changes.
    const failing = await withFees(fakeFetch(chainAndApi(), {fail: url => url.pathname.endsWith('/basis')}).fetchJson);
    assert.equal(byId(failing)[CLMM_POOL_ID].feesUsd, undefined);
    assert.equal(failing.partial, false);
    const world = chainAndApi();
    world.basis[0].principal.pop();
    assert.equal(byId(await withFees(fakeFetch(world).fetchJson))[CLMM_POOL_ID].feesUsd, undefined);
});
