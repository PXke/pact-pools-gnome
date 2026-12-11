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

export function computePortfolio({accounts, pools, farms = []}) {
    const walletByAsset = extractWalletAssets(accounts);
    const stakedByAsset = extractFarmStakedByAsset(accounts, farms);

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
        const amountA = share * reserveA;
        const amountB = share * reserveB;
        const tvlUsd = Number(pool.tvlUsd || 0);
        const usdValue = Number.isFinite(tvlUsd) ? share * tvlUsd : 0;
        const aprFraction = Number(pool.aprFraction || 0);
        const volume24hUsd = Number(pool.volume24hUsd || 0);
        const symbolA = pool.tokenA?.symbol || `ASA ${pool.tokenA?.assetId ?? '?'}`;
        const symbolB = pool.tokenB?.symbol || `ASA ${pool.tokenB?.assetId ?? '?'}`;

        positions.push({
            poolId: String(pool.poolId),
            pairLabel: `${symbolA}/${symbolB}`,
            symbolA,
            symbolB,
            protocol: pool.protocol || '',
            protocolShort: formatProtocolLabel(pool.protocol),
            feeLabel: formatFeeBps(pool.feeBps),
            amountA,
            amountB,
            share,
            usdValue,
            tvlUsd,
            aprFraction: Number.isFinite(aprFraction) ? aprFraction : 0,
            volume24hUsd: Number.isFinite(volume24hUsd) ? volume24hUsd : 0,
            hasStakedLp: stakedLp > 0,
            stakedFraction: totalUserLp > 0 ? stakedLp / totalUserLp : 0,
            url: `https://app.pact.fi/pool/${pool.poolId}`,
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
