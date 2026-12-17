// Pure Pact.fi position calculation & formatting helpers.
// Zero GNOME/GI dependencies so this module runs identically in GJS and Node tests.

const ALGORAND_ADDR_RE = /^[A-Z2-7]{58}$/;
// Base64 encoding of the ASCII key "Staked" used in Pact farm local state.
const PACT_FARM_STAKED_B64 = 'U3Rha2Vk';

export function isValidAlgorandAddress(address) {
    return typeof address === 'string' && ALGORAND_ADDR_RE.test(address.trim());
}

export function parseWalletAddresses(rawText) {
    if (typeof rawText !== 'string')
        return {valid: [], invalid: []};
    const tokens = rawText
        .split(/[\s,;]+/)
        .map(s => s.trim().toUpperCase())
        .filter(Boolean);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    for (const token of tokens) {
        if (seen.has(token))
            continue;
        seen.add(token);
        if (isValidAlgorandAddress(token))
            valid.push(token);
        else
            invalid.push(token);
    }
    return {valid, invalid};
}

export function formatProtocolLabel(protocol) {
    switch (protocol) {
    case 'constant_product':
        return 'CP';
    case 'stableswap':
        return 'Stable';
    case 'managed_weighted':
    case 'weighted':
        return 'Weighted';
    case 'concentrated_liquidity':
        return 'CLMM';
    default:
        return protocol || 'Pool';
    }
}

export function formatFeeBps(feeBps) {
    const n = Number(feeBps);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    const pct = n / 100;
    return `${pct.toFixed(pct < 1 ? 2 : 1).replace(/\.?0+$/, '')}%`;
}

export function formatUsd(value, {compact = false} = {}) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return '$0.00';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    if (compact) {
        if (abs >= 1_000_000)
            return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
        if (abs >= 10_000)
            return `${sign}$${(abs / 1_000).toFixed(1)}k`;
        if (abs >= 1_000)
            return `${sign}$${(abs / 1_000).toFixed(2)}k`;
    }
    const fixed = abs >= 100 ? abs.toFixed(2) : abs >= 1 ? abs.toFixed(2) : abs.toFixed(4);
    const [whole, frac] = fixed.split('.');
    const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${sign}$${withCommas}.${frac}`;
}

export function formatTokenAmount(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n === 0)
        return '0';
    const abs = Math.abs(n);
    let decimals = 2;
    if (abs >= 10_000)
        decimals = 0;
    else if (abs >= 100)
        decimals = 2;
    else if (abs >= 1)
        decimals = 3;
    else if (abs >= 0.01)
        decimals = 4;
    else
        decimals = 6;
    const fixed = n.toFixed(decimals);
    const [whole, frac] = fixed.split('.');
    const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (!frac)
        return withCommas;
    const trimmed = frac.replace(/0+$/, '');
    return trimmed ? `${withCommas}.${trimmed}` : withCommas;
}

export function formatPct(fraction, decimals = 1) {
    const n = Number(fraction);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    return `${(n * 100).toFixed(decimals)}%`;
}

export function extractFarmStakedByAsset(accounts, farms) {
    const farmToAsset = new Map();
    for (const farm of farms || []) {
        const farmId = String(farm?.farmId ?? '');
        const stakedAssetId = String(
            farm?.legacy?.stakedAssetId ?? farm?.pool?.lpToken?.assetId ?? ''
        );
        if (farmId && stakedAssetId)
            farmToAsset.set(farmId, stakedAssetId);
    }

    const stakedByAsset = new Map();
    for (const acc of accounts || []) {
        for (const appState of acc?.['apps-local-state'] || []) {
            const assetId = farmToAsset.get(String(appState?.id ?? ''));
            if (!assetId)
                continue;
            for (const kv of appState?.['key-value'] || []) {
                if (kv?.key === PACT_FARM_STAKED_B64 && kv?.value?.type === 2) {
                    const amount = Number(kv.value.uint || 0);
                    if (amount > 0)
                        stakedByAsset.set(assetId, (stakedByAsset.get(assetId) || 0) + amount);
                }
            }
        }
    }
    return stakedByAsset;
}

export function extractWalletAssets(accounts) {
    const walletByAsset = new Map();
    for (const acc of accounts || []) {
        for (const holding of acc?.assets || []) {
            const amount = Number(holding?.amount || 0);
            if (amount <= 0)
                continue;
            const assetId = String(holding['asset-id']);
            walletByAsset.set(assetId, (walletByAsset.get(assetId) || 0) + amount);
        }
    }
    return walletByAsset;
}

const Q64 = 2 ** 64;
const CLMM_FLIP_TICK = 1_000_000;
const CLMM_SLOT_BYTES = 10;
const CLMM_SLOTS_PER_BOX = 100;
const CLMM_USER_BOX_PREFIX = 0x75;
const CLMM_USER_BOX_BYTES = 41;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToBytes(text) {
    const out = [];
    let acc = 0;
    let bits = 0;
    for (const ch of String(text).replace(/=+$/, '')) {
        const value = BASE64_ALPHABET.indexOf(ch);
        if (value < 0)
            throw new Error(`invalid base64 character: ${ch}`);
        acc = ((acc << 6) | value) & 0xffff;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push((acc >> bits) & 0xff);
        }
    }
    return Uint8Array.from(out);
}

export function addressToPublicKey(address) {
    const text = String(address).trim();
    if (!isValidAlgorandAddress(text))
        throw new Error(`invalid Algorand address: ${address}`);
    // 58 base32 chars = 290 bits: 32-byte public key followed by a 4-byte checksum.
    const out = [];
    let acc = 0;
    let bits = 0;
    for (const ch of text) {
        acc = ((acc << 5) | BASE32_ALPHABET.indexOf(ch)) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push((acc >> bits) & 0xff);
        }
    }
    return Uint8Array.from(out.slice(0, 32));
}

function readBigEndianUint(bytes, offset, length) {
    if (offset + length > bytes.length)
        throw new Error(`read of ${length} bytes at ${offset} past end of ${bytes.length}-byte buffer`);
    let value = 0;
    for (let i = offset; i < offset + length; i++)
        value = value * 256 + bytes[i];
    return value;
}

// Algod omits zero-valued uints from global state, so a missing uint means 0.
export function decodeGlobalState(entries) {
    const state = {};
    for (const entry of entries || []) {
        if (entry?.value?.type !== 2)
            continue;
        const name = String.fromCharCode(...base64ToBytes(entry.key));
        state[name] = Number(entry.value.uint ?? 0);
    }
    return state;
}

function requireGlobalUint(state, name) {
    if (!Number.isFinite(state[name]))
        throw new Error(`pool global state is missing ${name}`);
    return state[name];
}

// Returns the boxes (base64 names from an algod listing) that belong to one of the given public keys.
export function matchUserBoxNames(boxNames, publicKeys) {
    const matches = [];
    for (const name of boxNames) {
        const bytes = base64ToBytes(name);
        if (bytes.length !== CLMM_USER_BOX_BYTES || bytes[0] !== CLMM_USER_BOX_PREFIX)
            continue;
        const walletIndex = publicKeys.findIndex(key => key.every((byte, i) => byte === bytes[1 + i]));
        if (walletIndex >= 0)
            matches.push({name, walletIndex, group: readBigEndianUint(bytes, 33, 8)});
    }
    return matches;
}

function clmmTickAmounts(tick, liquidity, {pc, r, curFlipped}) {
    const base = tick >= CLMM_FLIP_TICK ? CLMM_FLIP_TICK : 0;
    const k = tick - base;
    const su = Math.pow(r, -k);
    const sl = Math.pow(r, -(k + 1));
    const flipped = base === CLMM_FLIP_TICK;
    const sc = flipped === curFlipped ? pc : 1 / pc;
    const p = Math.min(Math.max(sc, sl), su);
    const x = liquidity * (1 / p - 1 / su);
    const y = liquidity * (p - sl);
    return flipped ? {a: x, b: y} : {a: y, b: x};
}

// Decodes one wallet's position in one CLMM pool. Amounts are raw base units; fees are not in the boxes.
export function decodeClmmPosition({globalState, userBoxes}) {
    const currentTick = requireGlobalUint(globalState, 'current_tick');
    const d = requireGlobalUint(globalState, 'd');
    const pc = requireGlobalUint(globalState, 'current_price') / Q64;
    const lo = requireGlobalUint(globalState, 'low_price') / Q64;
    const hi = requireGlobalUint(globalState, 'high_price') / Q64;
    const r = lo / hi;
    const curFlipped = d >= CLMM_FLIP_TICK;

    const liquidityByTick = new Map();
    for (const {group, value} of userBoxes) {
        if (value.length !== CLMM_SLOTS_PER_BOX * CLMM_SLOT_BYTES)
            throw new Error(`CLMM user box is ${value.length} bytes, expected ${CLMM_SLOTS_PER_BOX * CLMM_SLOT_BYTES}`);
        const groupBase = group >= CLMM_FLIP_TICK ? CLMM_FLIP_TICK : 0;
        for (let i = 0; i < CLMM_SLOTS_PER_BOX; i++) {
            const liquidity = readBigEndianUint(value, i * CLMM_SLOT_BYTES, CLMM_SLOT_BYTES);
            if (liquidity > 0)
                liquidityByTick.set((group - groupBase) * 100 + groupBase + i, liquidity);
        }
    }
    if (liquidityByTick.size === 0)
        return null;

    let amountARaw = 0;
    let amountBRaw = 0;
    for (const [tick, liquidity] of liquidityByTick) {
        const part = clmmTickAmounts(tick, liquidity, {pc, r, curFlipped});
        amountARaw += part.a;
        amountBRaw += part.b;
    }

    const ticks = [...liquidityByTick.keys()];
    const tickLow = Math.min(...ticks);
    const tickHigh = Math.max(...ticks);
    return {
        amountARaw,
        amountBRaw,
        inRange: tickLow <= currentTick && currentTick <= tickHigh,
        priceRaw: curFlipped ? pc * pc : 1 / (pc * pc),
        tickLow,
        tickHigh,
    };
}

function describePool(pool) {
    const symbolA = pool.tokenA?.symbol || `ASA ${pool.tokenA?.assetId ?? '?'}`;
    const symbolB = pool.tokenB?.symbol || `ASA ${pool.tokenB?.assetId ?? '?'}`;
    const aprFraction = Number(pool.aprFraction || 0);
    const volume24hUsd = Number(pool.volume24hUsd || 0);
    return {
        poolId: String(pool.poolId),
        pairLabel: `${symbolA}/${symbolB}`,
        symbolA,
        symbolB,
        protocol: pool.protocol || '',
        protocolShort: formatProtocolLabel(pool.protocol),
        feeLabel: formatFeeBps(pool.feeBps),
        tvlUsd: Number(pool.tvlUsd || 0),
        aprFraction: Number.isFinite(aprFraction) ? aprFraction : 0,
        volume24hUsd: Number.isFinite(volume24hUsd) ? volume24hUsd : 0,
        url: `https://app.pact.fi/pool/${pool.poolId}`,
    };
}

// clmmPositions: [{poolId, amountARaw, amountBRaw, inRange, priceRaw}] from decodeClmmPosition, one per wallet.
// Wallets in the same pool are summed; the pool counts as in range if any of them is.
export function computePortfolio({accounts, pools, farms = [], clmmPositions = []}) {
    const walletByAsset = extractWalletAssets(accounts);
    const stakedByAsset = extractFarmStakedByAsset(accounts, farms);
    const poolById = new Map((pools || []).map(pool => [String(pool.poolId), pool]));

    const positions = [];
    for (const pool of pools || []) {
        const lpAssetId = String(pool?.lpToken?.assetId ?? '');
        if (!lpAssetId)
            continue;
        const walletLp = walletByAsset.get(lpAssetId) || 0;
        const stakedLp = stakedByAsset.get(lpAssetId) || 0;
        const totalUserLp = walletLp + stakedLp;
        if (totalUserLp <= 0)
            continue;

        const totalSupply = Number(pool.totalLpSupply || 0);
        if (!Number.isFinite(totalSupply) || totalSupply <= 0)
            continue;

        const share = Math.min(1, totalUserLp / totalSupply);
        const decA = Number(pool.tokenA?.decimals ?? 6);
        const decB = Number(pool.tokenB?.decimals ?? 6);
        const reserveA = Number(pool.reserveA || 0) / Math.pow(10, decA);
        const reserveB = Number(pool.reserveB || 0) / Math.pow(10, decB);
        const described = describePool(pool);

        positions.push({
            ...described,
            amountA: share * reserveA,
            amountB: share * reserveB,
            share,
            usdValue: Number.isFinite(described.tvlUsd) ? share * described.tvlUsd : 0,
            hasStakedLp: stakedLp > 0,
            stakedFraction: totalUserLp > 0 ? stakedLp / totalUserLp : 0,
        });
    }

    const clmmByPool = new Map();
    for (const clmm of clmmPositions) {
        const poolId = String(clmm.poolId);
        const sum = clmmByPool.get(poolId);
        if (sum) {
            sum.amountARaw += clmm.amountARaw;
            sum.amountBRaw += clmm.amountBRaw;
            sum.inRange = sum.inRange || clmm.inRange;
        } else {
            clmmByPool.set(poolId, {
                amountARaw: clmm.amountARaw,
                amountBRaw: clmm.amountBRaw,
                priceRaw: clmm.priceRaw,
                inRange: clmm.inRange,
            });
        }
    }
    for (const [poolId, sum] of clmmByPool) {
        const pool = poolById.get(poolId);
        if (!pool)
            throw new Error(`CLMM position references unknown pool ${poolId}`);
        const described = describePool(pool);
        const decA = Number(pool.tokenA?.decimals ?? 6);
        const decB = Number(pool.tokenB?.decimals ?? 6);
        const reserveA = Number(pool.reserveA || 0);
        const reserveB = Number(pool.reserveB || 0);
        const mineValueB = sum.amountARaw * sum.priceRaw + sum.amountBRaw;
        const poolValueB = reserveA * sum.priceRaw + reserveB;
        const share = poolValueB > 0 ? mineValueB / poolValueB : 0;

        positions.push({
            ...described,
            amountA: sum.amountARaw / Math.pow(10, decA),
            amountB: sum.amountBRaw / Math.pow(10, decB),
            share,
            usdValue: Number.isFinite(described.tvlUsd) ? share * described.tvlUsd : 0,
            aprFraction: sum.inRange ? described.aprFraction : 0,
            hasStakedLp: false,
            stakedFraction: 0,
            inRange: sum.inRange,
        });
    }

    positions.sort((a, b) => b.usdValue - a.usdValue);

    const totalUsd = positions.reduce((sum, p) => sum + p.usdValue, 0);
    const weightedApr = totalUsd > 0
        ? positions.reduce((sum, p) => sum + p.usdValue * p.aprFraction, 0) / totalUsd
        : 0;

    return {
        positions,
        totalUsd,
        weightedApr,
        poolCount: positions.length,
    };
}

export function resolvePanelDisplay(
    portfolio,
    pinnedTarget,
    {compactUsd = false, showApr = true, privacyMode = false} = {}
) {
    let resolvedTarget = 'total';
    let match = null;
    if (portfolio && portfolio.poolCount > 0 && pinnedTarget && pinnedTarget !== 'total') {
        match = portfolio.positions.find(p => p.poolId === String(pinnedTarget)) || null;
        if (match)
            resolvedTarget = match.poolId;
    }

    if (privacyMode) {
        return {
            resolvedTarget,
            title: 'pact.fi',
            valueText: '',
            aprText: '',
        };
    }

    if (!portfolio || portfolio.poolCount === 0) {
        return {
            resolvedTarget: 'total',
            title: 'Pact',
            valueText: '$0.00',
            aprText: '',
        };
    }

    if (match) {
        return {
            resolvedTarget: match.poolId,
            title: match.pairLabel,
            valueText: formatUsd(match.usdValue, {compact: compactUsd}),
            aprText: showApr ? formatPct(match.aprFraction) : '',
        };
    }

    return {
        resolvedTarget: 'total',
        title: 'Pact',
        valueText: formatUsd(portfolio.totalUsd, {compact: compactUsd}),
        aprText: showApr ? formatPct(portfolio.weightedApr) : '',
    };
}
