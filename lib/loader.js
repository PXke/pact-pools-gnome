// Loads everything a portfolio needs from the Pact API and an algod node, then values it.
// Zero GNOME/GI dependencies: the caller injects `fetchJson(url)`, so this runs in GJS and in Node tests.

import {
    addressToPublicKey,
    assetIdsToPrice,
    base64ToBytes,
    clmmLiquidityBoxName,
    clmmSharesBoxName,
    clmmUserBoxPrefix,
    computePortfolio,
    decodeClmmPosition,
    decodeGlobalState,
    decodeLegacyFarmState,
    hasFactoryStake,
    hasLegacyStake,
    legacyFarmIdsToRead,
    lpCandidateAssetIds,
    matchUserBoxNames,
    redactUrl,
    stakedFactoryFarms,
    stakedLegacyFarms,
} from './pact.js';

const CHAIN = 'chain=algorand-mainnet';
const PAGE_LIMIT = 500;
const MAX_PAGES = 50;
// The most ids the Pact API accepts per request: asset ids, and pool ids.
const ASSET_ID_BATCH = 200;
const POOL_ID_BATCH = 100;
const CLMM_PROTOCOL = 'concentrated_liquidity';
// Requests in flight at once. Public algod nodes answer HTTP 429 to a burst of several dozen.
const MAX_CONCURRENT_REQUESTS = 4;

// A fetchJson implementation rejects with this when its request was cancelled; it is never downgraded
// to a partial result.
export class CancelledError extends Error {
    constructor() {
        super('cancelled');
        this.name = 'CancelledError';
    }
}

// Wraps an async function so that at most `max` calls run at once; the others wait their turn.
export function limitConcurrency(fn, max) {
    let active = 0;
    const waiting = [];
    const startNext = () => {
        if (active >= max || waiting.length === 0)
            return;
        active++;
        waiting.shift()();
    };
    return (...args) => new Promise((resolve, reject) => {
        waiting.push(() => fn(...args).then(resolve, reject).finally(() => {
            active--;
            startNext();
        }));
        startNext();
    });
}

function batches(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size)
        out.push(items.slice(i, i + size));
    return out;
}

// Follows meta.page.nextCursor until hasMore is false; a list without meta.page is complete as returned.
export async function fetchAllPages(fetchJson, url) {
    const items = [];
    let cursor = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
        const pageUrl = cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url;
        const body = await fetchJson(pageUrl);
        if (!Array.isArray(body?.data))
            throw new Error(`unexpected list response from ${redactUrl(pageUrl)}`);
        items.push(...body.data);
        if (!body.meta?.page?.hasMore)
            return items;
        cursor = body.meta.page.nextCursor;
        if (!cursor)
            throw new Error(`hasMore without nextCursor from ${redactUrl(pageUrl)}`);
    }
    throw new Error(`more than ${MAX_PAGES} pages from ${redactUrl(url)}`);
}

async function fetchByIds(fetchJson, urlPrefix, ids, batchSize) {
    const lists = await Promise.all(
        batches(ids, batchSize).map(batch => fetchAllPages(fetchJson, `${urlPrefix}${batch.join(',')}`))
    );
    return lists.flat();
}

async function fetchBoxBytes(fetchJson, algodBase, appId, nameB64) {
    const box = await fetchJson(
        `${algodBase}/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${nameB64}`)}`
    );
    return base64ToBytes(box.value);
}

// One wallet's decoded position in one CLMM pool, or null when it has none.
async function fetchClmmPosition(fetchJson, algodBase, poolId, publicKey) {
    const prefix = encodeURIComponent(`b64:${clmmUserBoxPrefix(publicKey)}`);
    const listing = await fetchJson(`${algodBase}/v2/applications/${poolId}/boxes?prefix=${prefix}`);
    if (!Array.isArray(listing?.boxes) || listing['next-token'])
        throw new Error('incomplete box listing');
    // A node that ignores `prefix` lists every box, so the names are matched against the key as well.
    const matches = matchUserBoxNames(listing.boxes.map(box => box.name), publicKey);
    if (matches.length === 0)
        return null;

    const [app, groups] = await Promise.all([
        fetchJson(`${algodBase}/v2/applications/${poolId}`),
        Promise.all(matches.map(async ({name, group}) => {
            const [userShares, tickLiquidity, tickShares] = await Promise.all([
                fetchBoxBytes(fetchJson, algodBase, poolId, name),
                fetchBoxBytes(fetchJson, algodBase, poolId, clmmLiquidityBoxName(group)),
                fetchBoxBytes(fetchJson, algodBase, poolId, clmmSharesBoxName(group)),
            ]);
            return {group, userShares, tickLiquidity, tickShares};
        })),
    ]);
    const decoded = decodeClmmPosition({globalState: decodeGlobalState(app.params['global-state']), groups});
    return decoded && {poolId, ...decoded};
}

// One wallet's deposit records in the CLMM pools, from Pact. Without them the positions simply show no fees
// earned, so a failure is logged and does not mark the portfolio partial.
async function fetchClmmBasis(fetchJson, pactBase, address) {
    try {
        const answer = await fetchJson(`${pactBase}/clamm-pools/basis?${CHAIN}&sender=${address}`);
        if (!Array.isArray(answer?.data?.basis))
            throw new Error('no basis list in the answer');
        return answer.data.basis;
    } catch (err) {
        if (err instanceof CancelledError)
            throw err;
        console.warn(`[pact-pools] CLMM deposit records unavailable: ${err?.message || err}`);
        return [];
    }
}

// Returns the portfolio of computePortfolio for the given wallet addresses, with farm rewards as of `now` (unix seconds).
// Required data (accounts, the wallets' pools, the CLMM pool list) rejects when it cannot be read.
// Optional data (farm lists, prices, a single CLMM pool) is logged, left out, and marks the result partial.
// feesFromPact: also ask Pact for the deposit records of the wallets with a CLMM position, which sends it
// their addresses; the positions then carry the fees they have earned. Off, no address goes to Pact.
export async function loadPortfolio({fetchJson: unlimitedFetchJson, wallets, pactBase, algodBase, now, feesFromPact = false}) {
    const fetchJson = limitConcurrency(unlimitedFetchJson, MAX_CONCURRENT_REQUESTS);
    let partial = false;
    const optional = async (label, request, fallback) => {
        try {
            return await request;
        } catch (err) {
            if (err instanceof CancelledError)
                throw err;
            partial = true;
            console.warn(`[pact-pools] ${label} unavailable: ${err?.message || err}`);
            return fallback;
        }
    };

    const accounts = await Promise.all(wallets.map(addr => fetchJson(`${algodBase}/v2/accounts/${addr}`)));

    // The farm lists are only needed (and only fetched) when a wallet has a stake recorded on chain.
    const [allFarms, allFactoryFarms, clmmList] = await Promise.all([
        hasLegacyStake(accounts)
            ? optional('farms', fetchAllPages(fetchJson, `${pactBase}/farms?${CHAIN}&limit=${PAGE_LIMIT}`), [])
            : [],
        hasFactoryStake(accounts)
            ? optional('factory farms', fetchAllPages(fetchJson, `${pactBase}/factory-farms?${CHAIN}`), [])
            : [],
        fetchAllPages(fetchJson, `${pactBase}/pools?${CHAIN}&protocol=${CLMM_PROTOCOL}&limit=${PAGE_LIMIT}`),
    ]);
    // Pact ignores query parameters it does not know, so the protocol is checked here as well.
    const clmmPools = clmmList.filter(pool => pool?.protocol === CLMM_PROTOCOL);
    const farms = stakedLegacyFarms(accounts, allFarms);
    const factoryFarms = stakedFactoryFarms(accounts, allFactoryFarms);

    // Which of the held or staked assets are Pact LP tokens, then the full rows (with APR) of their pools.
    const lpRows = await fetchByIds(
        fetchJson,
        `${pactBase}/pools/by-lp?${CHAIN}&ids=`,
        lpCandidateAssetIds({accounts, farms, factoryFarms}),
        ASSET_ID_BATCH
    );
    const lpPools = await fetchByIds(
        fetchJson,
        `${pactBase}/pools?${CHAIN}&limit=${PAGE_LIMIT}&ids=`,
        [...new Set(lpRows.map(row => String(row.poolId)))],
        POOL_ID_BATCH
    );
    const pools = [...lpPools, ...clmmPools];

    const publicKeys = wallets.map(addressToPublicKey);
    const [assetRows, clmmPositions, legacyFarmStates] = await Promise.all([
        Promise.all(
            batches(assetIdsToPrice({accounts, pools, farms, factoryFarms}), ASSET_ID_BATCH).map(batch => optional(
                `prices of ${batch.length} assets`,
                fetchAllPages(fetchJson, `${pactBase}/assets?${CHAIN}&ids=${batch.join(',')}`),
                []
            ))
        ),
        Promise.all(clmmPools.flatMap(pool => publicKeys.map(publicKey => optional(
            `CLMM pool ${pool.poolId}`,
            fetchClmmPosition(fetchJson, algodBase, String(pool.poolId), publicKey),
            null
        )))),
        Promise.all(legacyFarmIdsToRead(accounts, farms).map(farmId => optional(
            `farm ${farmId}`,
            fetchJson(`${algodBase}/v2/applications/${farmId}`)
                .then(app => [farmId, decodeLegacyFarmState(app?.params?.['global-state'])]),
            null
        ))),
    ]);

    if (feesFromPact) {
        // clmmPositions holds one entry per pool and wallet, the wallets in order within each pool.
        const basisByWallet = await Promise.all(wallets.map((address, walletIndex) => (
            clmmPositions.some((position, i) => position && i % wallets.length === walletIndex)
                ? fetchClmmBasis(fetchJson, pactBase, address)
                : []
        )));
        clmmPositions.forEach((position, i) => {
            if (position)
                position.basis = basisByWallet[i % wallets.length].find(row => String(row.poolId) === position.poolId);
        });
    }

    return computePortfolio({
        accounts,
        pools,
        farms,
        legacyFarmStates: new Map(legacyFarmStates.filter(Boolean)),
        factoryFarms,
        assetRows: assetRows.flat(),
        clmmPositions: clmmPositions.filter(Boolean),
        partial,
        now,
    });
}
