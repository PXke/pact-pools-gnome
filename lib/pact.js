// Pure Pact.fi position calculation & formatting helpers.
// Zero GNOME/GI dependencies so this module runs identically in GJS and Node tests.

const ALGORAND_ADDR_RE = /^[A-Z2-7]{58}$/;
// Base64 encoding of the ASCII key "Staked" used in legacy Pact farm local state.
const PACT_FARM_STAKED_B64 = 'U3Rha2Vk';
// Base64 encodings of the ASCII keys of a factory farm's local state.
const LEGACY_ACCRUED_B64 = 'QWNjcnVlZFJld2FyZHM=';
const LEGACY_RPT_B64 = 'UlBU';
const LEGACY_RPT_FRAC_B64 = 'UlBUX2ZyYWM=';
const PACT_FACTORY_STAKED_B64 = 'c3Rha2Vk';
const PACT_FACTORY_REWARDS_B64 = 'cmV3YXJkcw==';
const PACT_FACTORY_REWARDS_PAID_B64 = 'cmV3YXJkc19wZXJfc3Rha2VfcGFpZA==';
// Fixed-point scales of the factory farm contract.
const FARM_DECAY_SCALE = 10n ** 12n;
const FARM_REWARD_SCALE = 10n ** 10n;
const FARM_RATE_SCALE = 10n ** 6n;
const ALGO_ASSET_ID = '0';
const ALGO_DECIMALS = 6;

// For error messages: drops the query (box names embed the account's key) and masks account addresses.
export function redactUrl(url) {
    return String(url).split('?')[0].replace(/[A-Z2-7]{58}/gi, '<address>');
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

// Marks a text for translation where it is defined; the caller translates it when showing it.
const N_ = text => text;

// Puts values into the {name} placeholders of a (translated) text.
export function fill(template, values) {
    return template.replace(/\{(\w+)\}/g, (_match, name) => String(values[name]));
}

export function formatProtocolLabel(protocol) {
    switch (protocol) {
    case 'constant_product':
        return 'CP';
    case 'stableswap':
        return N_('Stable');
    case 'managed_weighted':
    case 'weighted':
        return N_('Weighted');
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

// Amounts under a dollar get four decimals, unless `cents` asks for two (an estimate needs no more).
export function formatUsd(value, {compact = false, cents = false} = {}) {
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
    const fixed = abs >= 1 || cents ? abs.toFixed(2) : abs.toFixed(4);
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

// A price with four significant digits, for ranges: 0.08911, 1.234, 15,230.
export function formatPrice(price) {
    if (!Number.isFinite(price) || price <= 0)
        return '?';
    if (price >= 1000)
        return Math.round(price).toLocaleString('en-US');
    const decimals = Math.min(12, 3 - Math.floor(Math.log10(price)));
    return price.toFixed(decimals).replace(/\.?0+$/, '');
}

export function formatPct(fraction, decimals = 1) {
    const n = Number(fraction);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    return `${(n * 100).toFixed(decimals)}%`;
}

// One line for the rewards a farm position lets the accounts claim, as listed in position.rewards.
// The USD value is given only when every reward has a price. gettext translates the wording.
export function formatFarmRewards(rewards, gettext = N_) {
    const amounts = rewards.map(reward => `${formatTokenAmount(reward.amount)} ${reward.symbol}`).join(' + ');
    const allPriced = rewards.every(reward => reward.usdValue !== null);
    const usd = allPriced ? ` (${formatUsd(rewards.reduce((sum, reward) => sum + reward.usdValue, 0))})` : '';
    return fill(gettext('To claim: {rewards}'), {rewards: `${amounts}${usd}`});
}

// Sums one uint local-state key per app id over all accounts. Keys are base64 encoded.
function localStateUintByApp(accounts, keyB64) {
    const totals = new Map();
    for (const acc of accounts || []) {
        for (const appState of acc?.['apps-local-state'] || []) {
            const appId = String(appState?.id ?? '');
            for (const kv of appState?.['key-value'] || []) {
                if (kv?.key === keyB64 && kv?.value?.type === 2) {
                    const amount = Number(kv.value.uint || 0);
                    if (amount > 0)
                        totals.set(appId, (totals.get(appId) || 0) + amount);
                }
            }
        }
    }
    return totals;
}

function legacyFarmStakedAssetId(farm) {
    return String(farm?.legacy?.stakedAssetId ?? farm?.pool?.lpToken?.assetId ?? '');
}

// True when an account has old-farm local state. A stake of zero counts: rewards stay claimable
// after the LP tokens are withdrawn.
export function hasLegacyStake(accounts) {
    return legacyFarmAccountStates(accounts).length > 0;
}

// A byte string of big-endian uint64 values, as the old farms store their per-reward numbers.
function decodeUint64Array(valueB64) {
    const bytes = base64ToBytes(valueB64 || '');
    const values = [];
    for (let offset = 0; offset + 8 <= bytes.length; offset += 8) {
        let value = 0n;
        for (let index = 0; index < 8; index++)
            value = (value << 8n) | BigInt(bytes[offset + index]);
        values.push(value);
    }
    return values;
}

// Uints as numbers and byte values as uint64 arrays, by base64 key name.
function decodeLegacyFarmEntries(entries) {
    const uints = new Map();
    const arrays = new Map();
    for (const entry of entries || []) {
        if (entry?.value?.type === 2)
            uints.set(entry.key, Number(entry.value.uint || 0));
        else
            arrays.set(entry.key, decodeUint64Array(entry?.value?.bytes));
    }
    return {uints, arrays};
}

// One entry per account and app in which the account has old-farm local state. rewardIndex is the
// farm's reward-per-token index when the account last interacted: whole parts and 2^-64 fractions.
function legacyFarmAccountStates(accounts) {
    const states = [];
    for (const acc of accounts || []) {
        for (const appState of acc?.['apps-local-state'] || []) {
            const {uints, arrays} = decodeLegacyFarmEntries(appState?.['key-value']);
            if (!arrays.has(LEGACY_ACCRUED_B64))
                continue;
            states.push({
                farmId: String(appState.id),
                staked: uints.get(PACT_FARM_STAKED_B64) ?? 0,
                accrued: arrays.get(LEGACY_ACCRUED_B64),
                rewardIndex: arrays.get(LEGACY_RPT_B64) ?? [],
                rewardIndexFrac: arrays.get(LEGACY_RPT_FRAC_B64) ?? [],
            });
        }
    }
    return states;
}

// The old-farm state the reward maths needs, from the application's global state as algod returns it.
export function decodeLegacyFarmState(entries) {
    const {uints, arrays} = decodeLegacyFarmEntries(entries);
    const name = text => bytesToBase64(new TextEncoder().encode(text));
    if (!arrays.has(name('RewardAssetIDs')))
        throw new Error('farm global state is missing RewardAssetIDs');
    return {
        rewardAssetIds: arrays.get(name('RewardAssetIDs')).map(String),
        totalStaked: uints.get(name('TotalStaked')) ?? 0,
        duration: uints.get(name('Duration')) ?? 0,
        nextDuration: uints.get(name('NextDuration')) ?? 0,
        updatedAt: uints.get(name('UpdatedAt')) ?? 0,
        pendingRewards: arrays.get(name('PendingRewards')) ?? [],
        nextRewards: arrays.get(name('NextRewards')) ?? [],
        rewardIndex: arrays.get(LEGACY_RPT_B64) ?? [],
        rewardIndexFrac: arrays.get(LEGACY_RPT_FRAC_B64) ?? [],
    };
}

// The share of each reward a stake earns over `elapsed` seconds of a period of `duration` seconds.
function legacyPeriodRewards(stakeShare, rewards, elapsed, duration, count) {
    if (duration === 0)
        return new Array(count).fill(0);
    const portion = Math.min(elapsed, duration) / duration;
    return Array.from({length: count}, (_, index) => Math.floor(stakeShare * Number(rewards[index] ?? 0n) * portion));
}

// Unclaimed rewards of one account in one old farm, as [{assetId, raw}], following Pact's own
// accrual (its web app uses the same floating-point steps): what is already credited, plus the index
// gain since the account's last interaction times its stake, plus its share of what the farm has
// released since the farm's last update, in the current and the next reward period.
export function legacyFarmPending(farmState, accountState, now) {
    const count = farmState.rewardAssetIds.length;
    const indexOf = (whole, frac) => whole.map((value, index) => Number(value) + Number(frac[index] ?? 0n) / 2 ** 64);
    const farmIndex = indexOf(farmState.rewardIndex, farmState.rewardIndexFrac);
    const paidIndex = indexOf(accountState.rewardIndex, accountState.rewardIndexFrac);

    let released = new Array(count).fill(0);
    if (farmState.totalStaked > 0 && accountState.staked > 0) {
        const stakeShare = accountState.staked / farmState.totalStaked;
        const elapsed = Math.max(0, now - farmState.updatedAt);
        released = legacyPeriodRewards(stakeShare, farmState.pendingRewards, elapsed, farmState.duration, count);
        const intoNext = elapsed - farmState.duration;
        if (intoNext > 0 && farmState.nextDuration > 0) {
            const next = legacyPeriodRewards(stakeShare, farmState.nextRewards, intoNext, farmState.nextDuration, count);
            released = released.map((value, index) => value + next[index]);
        }
    }

    return farmState.rewardAssetIds.map((assetId, index) => {
        const sinceLast = Math.floor(Math.max(0, (farmIndex[index] ?? 0) - (paidIndex[index] ?? 0)) * accountState.staked);
        const total = Number(accountState.accrued[index] ?? 0n) + sinceLast + released[index];
        return {assetId, raw: BigInt(Math.max(0, Math.floor(total)))};
    });
}

// The account states in the given old farms: [{farmId, staked, accrued, rewardIndex, rewardIndexFrac}].
export function legacyFarmStakes(accounts, farms) {
    const farmIds = new Set((farms || []).map(farm => String(farm.farmId)));
    return legacyFarmAccountStates(accounts).filter(state => farmIds.has(state.farmId));
}

// Ids of the old farms whose on-chain state is needed to value rewards: those with a stake still in.
// Without a stake nothing accrues any more, and the account's own state holds the whole amount.
export function legacyFarmIdsToRead(accounts, farms) {
    return [...new Set(legacyFarmStakes(accounts, farms).filter(state => state.staked > 0).map(state => state.farmId))];
}

// One row per old farm with something to claim, summed over the accounts. The staked LP tokens are
// valued with their pool as liquidity, so the row itself is worth nothing. A farm with a stake whose
// state is not in legacyFarmStates (the read failed) is left out.
function legacyFarmRewardPositions(accounts, farms, legacyFarmStates, pricesByAsset, now) {
    const farmById = new Map(farms.map(farm => [String(farm.farmId), farm]));
    const pendingByFarm = new Map();
    for (const accountState of legacyFarmStakes(accounts, farms)) {
        const farm = farmById.get(accountState.farmId);
        const farmState = legacyFarmStates.get(accountState.farmId);
        let pending;
        if (accountState.staked === 0)
            pending = farm.legacy.rewardAssetIds.map((assetId, index) => ({assetId: String(assetId), raw: accountState.accrued[index] ?? 0n}));
        else if (farmState)
            pending = legacyFarmPending(farmState, accountState, now);
        else
            continue;
        const sum = pendingByFarm.get(accountState.farmId) ?? {staked: 0, raw: new Map()};
        sum.staked += accountState.staked;
        for (const {assetId, raw} of pending)
            sum.raw.set(assetId, (sum.raw.get(assetId) ?? 0n) + raw);
        pendingByFarm.set(accountState.farmId, sum);
    }

    const positions = [];
    let unpricedCount = 0;
    let rewardsUsd = 0;
    for (const [farmId, sum] of pendingByFarm) {
        const farm = farmById.get(farmId);
        const rewards = [];
        for (const [assetId, raw] of sum.raw) {
            if (raw === 0n)
                continue;
            const token = farm.rewards.find(reward => String(reward.token.assetId) === assetId)?.token;
            if (!token)
                throw new Error(`farm ${farmId} does not describe its reward asset ${assetId}`);
            const amount = Number(raw) / 10 ** Number(token.decimals);
            const price = usdPriceOf(pricesByAsset.get(assetId));
            if (price === null)
                unpricedCount++;
            else
                rewardsUsd += amount * price;
            rewards.push({symbol: token.symbol, amount, usdValue: price === null ? null : amount * price});
        }
        if (rewards.length === 0)
            continue;
        positions.push({
            kind: 'farm',
            poolId: farmId,
            pairLabel: farmLabel(farm),
            symbolA: 'LP',
            logoAssetIds: [],
            protocolShort: N_('Old farm'),
            amountA: sum.staked / 10 ** Number(farm.pool.lpToken.decimals),
            amountB: 0,
            usdValue: 0,
            rewards,
            aprFraction: 0,
            url: `https://app.pact.fi/farm/${farmId}`,
        });
    }
    return {positions, unpricedCount, rewardsUsd};
}

// One entry per account and app in which the account has factory farm local state:
// its stake, the reward units already credited to it, and the farm's reward index at that moment.
function factoryFarmAccountStates(accounts) {
    const states = [];
    for (const acc of accounts || []) {
        for (const appState of acc?.['apps-local-state'] || []) {
            const uints = new Map();
            for (const kv of appState?.['key-value'] || []) {
                if (kv?.value?.type === 2)
                    uints.set(kv.key, BigInt(kv.value.uint || 0));
            }
            if (uints.has(PACT_FACTORY_STAKED_B64)) {
                states.push({
                    farmId: String(appState.id),
                    staked: uints.get(PACT_FACTORY_STAKED_B64),
                    rewards: uints.get(PACT_FACTORY_REWARDS_B64) ?? 0n,
                    rewardsPerStakePaid: uints.get(PACT_FACTORY_REWARDS_PAID_B64) ?? 0n,
                });
            }
        }
    }
    return states;
}

export function hasFactoryStake(accounts) {
    return factoryFarmAccountStates(accounts).length > 0;
}

// The legacy farms in which one of the accounts has a stake.
export function stakedLegacyFarms(accounts, farms) {
    const farmIds = new Set(legacyFarmAccountStates(accounts).map(state => state.farmId));
    return farms.filter(farm => farmIds.has(String(farm.farmId)));
}

// The factory farms in which one of the accounts has a stake.
export function stakedFactoryFarms(accounts, factoryFarms) {
    const farmIds = new Set(factoryFarmAccountStates(accounts).map(state => state.farmId));
    return factoryFarms.filter(farm => farmIds.has(String(farm.farmId)));
}

// (1 - lossRate) to the power of `seconds`, in the decay scale.
function farmDecayFactor(lossRate, seconds) {
    let factor = FARM_DECAY_SCALE;
    let base = FARM_DECAY_SCALE - lossRate;
    for (let exponent = seconds; exponent > 0n; exponent >>= 1n) {
        if (exponent & 1n)
            factor = factor * base / FARM_DECAY_SCALE;
        base = base * base / FARM_DECAY_SCALE;
    }
    return factor;
}

// The farm's reward index and stake decay index at `now` (unix seconds). The contract releases the
// rewards due since its last update on every call; this repeats that step, with the same integer
// arithmetic, from the global state the Pact API returns.
function farmIndexesAt(farmState, now) {
    const uint = name => BigInt(farmState[name]);
    const startTime = uint('startTime');
    const endTime = uint('endTime');
    const totalStaked = uint('totalStaked');
    const totalRewards = uint('totalRewards');
    const indexes = {rewardsPerStake: uint('rewardsPerStake'), decayIndex: uint('decayIndex')};

    const from = uint('lastUpdate') < startTime ? startTime : uint('lastUpdate');
    let until = now < uint('paidUntil') ? now : uint('paidUntil');
    if (until < from)
        until = from;
    if (until <= startTime)
        return indexes;

    let elapsed = until - from;
    let duration = uint('duration');
    if (endTime !== 0n) {
        if (until > endTime) {
            elapsed = endTime - from;
            duration = elapsed;
        } else if (duration !== 0n && duration < endTime - from) {
            duration = endTime - from;
        }
    }
    if (totalStaked === 0n || totalRewards === 0n || elapsed <= 0n)
        return indexes;
    const period = duration === 0n ? endTime - from : duration;
    if (period <= 0n)
        return indexes;

    // Reward units per second, limited to the farm's rate bounds per staked unit.
    let rate = totalRewards * FARM_REWARD_SCALE / period;
    const ratePerStake = rate * FARM_RATE_SCALE / totalStaked;
    if (uint('maxRate') !== 0n && ratePerStake > uint('maxRate'))
        rate = uint('maxRate') * totalStaked / FARM_RATE_SCALE;
    else if (ratePerStake < uint('minRate'))
        rate = uint('minRate') * totalStaked / FARM_RATE_SCALE;

    let released = rate * elapsed / FARM_REWARD_SCALE;
    if (released > totalRewards)
        released = totalRewards;
    indexes.rewardsPerStake += released * FARM_REWARD_SCALE / totalStaked;
    if (uint('inputLossRate') > 0n)
        indexes.decayIndex = indexes.decayIndex * farmDecayFactor(uint('inputLossRate'), elapsed) / FARM_DECAY_SCALE;
    return indexes;
}

// What one account holds in a factory farm at `now`: its stake after decay, and the rewards it
// can claim as raw amounts per output asset. accountState is an entry of factoryFarmAccountStates.
export function factoryFarmHolding(farm, accountState, now) {
    const indexes = farmIndexesAt(farm.state, BigInt(now));
    // An index behind the account's own means the farm state is older than the account state.
    const indexGain = indexes.rewardsPerStake > accountState.rewardsPerStakePaid
        ? indexes.rewardsPerStake - accountState.rewardsPerStakePaid
        : 0n;
    const rewardUnits = accountState.rewards + indexGain * accountState.staked / FARM_REWARD_SCALE;
    return {
        stakedRaw: accountState.staked * indexes.decayIndex / FARM_DECAY_SCALE,
        pendingRaw: farm.state.outputAssets.map((assetId, i) => ({
            assetId: String(assetId),
            raw: rewardUnits * BigInt(farm.state.outputWeights[i]),
        })),
    };
}

export function extractFarmStakedByAsset(accounts, farms) {
    const farmToAsset = new Map();
    for (const farm of farms || []) {
        const farmId = String(farm?.farmId ?? '');
        const stakedAssetId = legacyFarmStakedAssetId(farm);
        if (farmId && stakedAssetId)
            farmToAsset.set(farmId, stakedAssetId);
    }

    const stakedByApp = localStateUintByApp(accounts, PACT_FARM_STAKED_B64);
    const stakedByAsset = new Map();
    for (const [farmId, assetId] of farmToAsset) {
        const amount = stakedByApp.get(farmId);
        if (amount)
            stakedByAsset.set(assetId, (stakedByAsset.get(assetId) || 0) + amount);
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
const CLMM_SHARES_BOX_PREFIX = 0x6c;
const CLMM_BOX_BYTES = CLMM_SLOTS_PER_BOX * CLMM_SLOT_BYTES;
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

export function bytesToBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const [b0, b1, b2] = [bytes[i], bytes[i + 1], bytes[i + 2]];
        const chunk = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
        out += BASE64_ALPHABET[(chunk >> 18) & 63] + BASE64_ALPHABET[(chunk >> 12) & 63];
        out += b1 === undefined ? '=' : BASE64_ALPHABET[(chunk >> 6) & 63];
        out += b2 === undefined ? '=' : BASE64_ALPHABET[chunk & 63];
    }
    return out;
}

const MASK64 = (1n << 64n) - 1n;

// The largest integer whose cube is at most `value`.
function integerCubeRoot(value) {
    let low = 0n;
    let high = 1n << 70n;
    while (low < high) {
        const middle = (low + high + 1n) >> 1n;
        if (middle ** 3n <= value)
            low = middle;
        else
            high = middle - 1n;
    }
    return low;
}

// SHA-512 round constants: the first 64 fractional bits of the cube roots of the first 80 primes.
const SHA512_ROUND_CONSTANTS = (() => {
    const constants = [];
    for (let candidate = 2n; constants.length < 80; candidate++) {
        let isPrime = true;
        for (let divisor = 2n; divisor * divisor <= candidate; divisor++) {
            if (candidate % divisor === 0n) {
                isPrime = false;
                break;
            }
        }
        if (isPrime)
            constants.push(integerCubeRoot(candidate << 192n) & MASK64);
    }
    return constants;
})();

// Initial state of SHA-512/256 (FIPS 180-4, section 5.3.6.2).
const SHA512_256_INITIAL_STATE = [
    0x22312194fc2bf72cn, 0x9f555fa3c84c64c2n, 0x2393b86b6f53b151n, 0x963877195940eabdn,
    0x96283ee2a88effe3n, 0xbe5e1e2553863992n, 0x2b0199fc2c85b8aan, 0x0eb72ddc81c52ca2n,
];

function rotateRight64(value, bits) {
    return ((value >> bits) | (value << (64n - bits))) & MASK64;
}

// SHA-512/256, the hash behind the checksum of an Algorand address. GJS has no built-in for it.
export function sha512_256(bytes) {
    const paddedLength = Math.ceil((bytes.length + 17) / 128) * 128;
    const padded = new Uint8Array(paddedLength);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    let bitLength = BigInt(bytes.length) * 8n;
    for (let i = paddedLength - 1; bitLength > 0n; i--) {
        padded[i] = Number(bitLength & 0xffn);
        bitLength >>= 8n;
    }

    const state = [...SHA512_256_INITIAL_STATE];
    const words = new Array(80);
    for (let offset = 0; offset < paddedLength; offset += 128) {
        for (let i = 0; i < 16; i++) {
            let word = 0n;
            for (let j = 0; j < 8; j++)
                word = (word << 8n) | BigInt(padded[offset + i * 8 + j]);
            words[i] = word;
        }
        for (let i = 16; i < 80; i++) {
            const w15 = words[i - 15];
            const w2 = words[i - 2];
            const s0 = rotateRight64(w15, 1n) ^ rotateRight64(w15, 8n) ^ (w15 >> 7n);
            const s1 = rotateRight64(w2, 19n) ^ rotateRight64(w2, 61n) ^ (w2 >> 6n);
            words[i] = (words[i - 16] + s0 + words[i - 7] + s1) & MASK64;
        }

        let [a, b, c, d, e, f, g, h] = state;
        for (let i = 0; i < 80; i++) {
            const sum1 = rotateRight64(e, 14n) ^ rotateRight64(e, 18n) ^ rotateRight64(e, 41n);
            const choice = (e & f) ^ (~e & MASK64 & g);
            const temp1 = (h + sum1 + choice + SHA512_ROUND_CONSTANTS[i] + words[i]) & MASK64;
            const sum0 = rotateRight64(a, 28n) ^ rotateRight64(a, 34n) ^ rotateRight64(a, 39n);
            const majority = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (sum0 + majority) & MASK64;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) & MASK64;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) & MASK64;
        }
        [a, b, c, d, e, f, g, h].forEach((value, i) => {
            state[i] = (state[i] + value) & MASK64;
        });
    }

    const digest = new Uint8Array(32);
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 8; j++)
            digest[i * 8 + j] = Number((state[i] >> BigInt(56 - 8 * j)) & 0xffn);
    }
    return digest;
}

// The 32-byte public key of an address, or null when the text is not a valid address:
// 58 base32 characters holding the key and, as checksum, the last 4 bytes of its SHA-512/256 hash.
function decodeAddress(address) {
    if (typeof address !== 'string')
        return null;
    const text = address.trim();
    if (!ALGORAND_ADDR_RE.test(text))
        return null;
    const bytes = [];
    let acc = 0;
    let bits = 0;
    for (const ch of text) {
        acc = ((acc << 5) | BASE32_ALPHABET.indexOf(ch)) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((acc >> bits) & 0xff);
        }
    }
    const publicKey = Uint8Array.from(bytes.slice(0, 32));
    const checksum = sha512_256(publicKey).slice(28);
    // The 290 bits end with 2 unused bits, which are zero in a well-formed address.
    if ((acc & 0b11) !== 0 || !checksum.every((byte, i) => byte === bytes[32 + i]))
        return null;
    return publicKey;
}

export function isValidAlgorandAddress(address) {
    return decodeAddress(address) !== null;
}

export function addressToPublicKey(address) {
    const publicKey = decodeAddress(address);
    if (!publicKey)
        throw new Error('invalid Algorand address');
    return publicKey;
}

function readBigEndianBigInt(bytes, offset, length) {
    if (offset + length > bytes.length)
        throw new Error(`read of ${length} bytes at ${offset} past end of ${bytes.length}-byte buffer`);
    let value = 0n;
    for (let i = offset; i < offset + length; i++)
        value = value * 256n + BigInt(bytes[i]);
    return value;
}

function readBigEndianUint(bytes, offset, length) {
    return Number(readBigEndianBigInt(bytes, offset, length));
}

function u64BigEndian(value) {
    const out = new Uint8Array(8);
    let rest = BigInt(value);
    for (let i = 7; i >= 0; i--) {
        out[i] = Number(rest & 0xffn);
        rest >>= 8n;
    }
    return out;
}

// Pool box with total liquidity per tick (UInt80[100]) for one tick group: key itob(group).
export function clmmLiquidityBoxName(group) {
    return bytesToBase64(u64BigEndian(group));
}

// Pool box with total shares per tick (UInt80[100]) for one tick group: key "l" ++ itob(group).
export function clmmSharesBoxName(group) {
    return bytesToBase64(Uint8Array.from([CLMM_SHARES_BOX_PREFIX, ...u64BigEndian(group)]));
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

// Name prefix shared by every position box of one account: "u" ++ public key.
export function clmmUserBoxPrefix(publicKey) {
    return bytesToBase64(Uint8Array.from([CLMM_USER_BOX_PREFIX, ...publicKey]));
}

// Returns the position boxes of one account among the base64 names of an algod box listing.
export function matchUserBoxNames(boxNames, publicKey) {
    const matches = [];
    for (const name of boxNames) {
        const bytes = base64ToBytes(name);
        if (bytes.length !== CLMM_USER_BOX_BYTES || bytes[0] !== CLMM_USER_BOX_PREFIX)
            continue;
        if (publicKey.every((byte, i) => byte === bytes[1 + i]))
            matches.push({name, group: readBigEndianUint(bytes, 33, 8)});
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

// The price bounds of one tick, as raw units of token B per raw unit of token A.
function clmmTickPriceBounds(tick, r) {
    const flipped = tick >= CLMM_FLIP_TICK;
    const k = flipped ? tick - CLMM_FLIP_TICK : tick;
    const upper = Math.pow(r, -2 * k);
    const lower = Math.pow(r, -2 * (k + 1));
    return flipped ? {low: lower, high: upper} : {low: 1 / upper, high: 1 / lower};
}

// Decodes one wallet's position in one CLMM pool. Amounts are raw base units, earned fees included.
// Whether two price spans, the first starting lower, meet or overlap. Neighbouring ticks share a bound that
// is computed twice, so the comparison allows for rounding.
function spansTouch(lower, upper) {
    return upper.low <= lower.high * (1 + 1e-9);
}

// priceRaw, priceLowRaw and priceHighRaw are raw units of token B per raw unit of token A: the pool's
// current price and the lowest and highest price at which the position still has liquidity.
// groups: [{group, userShares, tickLiquidity, tickShares}] with the raw box values (UInt80[100] each):
// the wallet's shares, the pool's total liquidity and the pool's total shares for that tick group.
// A tick's effective liquidity is userShares * tickLiquidity / tickShares (fees compound into tickLiquidity).
export function decodeClmmPosition({globalState, groups}) {
    const currentTick = requireGlobalUint(globalState, 'current_tick');
    const d = requireGlobalUint(globalState, 'd');
    const pc = requireGlobalUint(globalState, 'current_price') / Q64;
    const lo = requireGlobalUint(globalState, 'low_price') / Q64;
    const hi = requireGlobalUint(globalState, 'high_price') / Q64;
    const r = lo / hi;
    const curFlipped = d >= CLMM_FLIP_TICK;

    const liquidityByTick = new Map();
    for (const {group, userShares, tickLiquidity, tickShares} of groups) {
        for (const box of [userShares, tickLiquidity, tickShares]) {
            if (box.length !== CLMM_BOX_BYTES)
                throw new Error(`CLMM box is ${box.length} bytes, expected ${CLMM_BOX_BYTES}`);
        }
        const groupBase = group >= CLMM_FLIP_TICK ? CLMM_FLIP_TICK : 0;
        for (let i = 0; i < CLMM_SLOTS_PER_BOX; i++) {
            const offset = i * CLMM_SLOT_BYTES;
            const shares = readBigEndianBigInt(userShares, offset, CLMM_SLOT_BYTES);
            if (shares === 0n)
                continue;
            const totalShares = readBigEndianBigInt(tickShares, offset, CLMM_SLOT_BYTES);
            if (totalShares === 0n)
                throw new Error(`CLMM group ${group} slot ${i} has user shares but no total shares`);
            const liquidity = readBigEndianBigInt(tickLiquidity, offset, CLMM_SLOT_BYTES);
            const effective = Number(shares * liquidity / totalShares);
            if (effective > 0)
                liquidityByTick.set((group - groupBase) * 100 + groupBase + i, effective);
        }
    }
    if (liquidityByTick.size === 0)
        return null;

    let amountARaw = 0;
    let amountBRaw = 0;
    const spans = [];
    const ticks = [];
    for (const [tick, liquidity] of liquidityByTick) {
        const part = clmmTickAmounts(tick, liquidity, {pc, r, curFlipped});
        amountARaw += part.a;
        amountBRaw += part.b;
        spans.push(clmmTickPriceBounds(tick, r));
        ticks.push({tick, liquidity, amountARaw: part.a, amountBRaw: part.b});
    }
    spans.sort((first, second) => first.low - second.low);

    return {
        amountARaw,
        amountBRaw,
        // In range means earning fees now: the position has liquidity on the pool's active tick.
        inRange: liquidityByTick.has(currentTick),
        priceRaw: curFlipped ? pc * pc : 1 / (pc * pc),
        priceLowRaw: spans[0].low,
        priceHighRaw: spans.at(-1).high,
        // False when the liquidity leaves a gap between the two prices: then they do not bound one range.
        rangeUnbroken: spans.every((span, i) => i === 0 || spansTouch(spans[i - 1], span)),
        // What the position holds on each tick, for clmmFeesEarned.
        ticks,
    };
}

// The swap fees a CLMM position has earned on the liquidity it still holds, in raw units of both assets at
// the current price. ticks: from decodeClmmPosition. principal: [{tickLower, tickUpper, liquidity}] from
// Pact's /clamm-pools/basis, the liquidity the account put on each tick from tickLower up to, not
// including, tickUpper. Fees compound into a tick's liquidity, so what a tick holds above its principal
// is fees; the same rule as Pact's portfolio page. Null when the principal does not cover a held tick
// (Pact has not indexed the deposit yet), so an unknown is never shown as zero.
export function clmmFeesEarned(ticks, principal) {
    if (!Array.isArray(principal))
        return null;
    let amountARaw = 0;
    let amountBRaw = 0;
    for (const held of ticks) {
        const range = principal.find(row => held.tick >= row.tickLower && held.tick < row.tickUpper);
        if (!range)
            return null;
        const earned = Math.max(0, held.liquidity - Number(range.liquidity)) / held.liquidity;
        amountARaw += held.amountARaw * earned;
        amountBRaw += held.amountBRaw * earned;
    }
    return {amountARaw, amountBRaw};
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
        // The assets whose logos stand for the row.
        logoAssetIds: [String(pool.tokenA?.assetId), String(pool.tokenB?.assetId)],
        protocol: pool.protocol || '',
        protocolShort: formatProtocolLabel(pool.protocol),
        feeLabel: formatFeeBps(pool.feeBps),
        tvlUsd: Number(pool.tvlUsd || 0),
        aprFraction: Number.isFinite(aprFraction) ? aprFraction : 0,
        volume24hUsd: Number.isFinite(volume24hUsd) ? volume24hUsd : 0,
        url: `https://app.pact.fi/pool/${pool.poolId}`,
    };
}

function poolByLpAsset(pools) {
    const byLpAsset = new Map();
    for (const pool of pools || []) {
        const lpAssetId = String(pool?.lpToken?.assetId ?? '');
        if (lpAssetId)
            byLpAsset.set(lpAssetId, pool);
    }
    return byLpAsset;
}

// Pool-derived USD price of one LP token; null when Pact gives the pool no LP supply or no TVL.
// Pact names a farm after its pair with spaces around the slash; the pools are written without.
function farmLabel(farm) {
    return farm.name.replace(/\s*\/\s*/g, '/');
}

function lpUsdPrice(pool) {
    const lpUnits = Number(pool.totalLpSupply || 0) / 10 ** Number(pool.lpToken.decimals ?? 6);
    const tvlUsd = Number(pool.tvlUsd || 0);
    return lpUnits > 0 && tvlUsd > 0 ? tvlUsd / lpUnits : null;
}

// Null when the asset has no price row or the row carries no usdPrice.
function usdPriceOf(priceRow) {
    const price = priceRow?.usdPrice;
    if (price === undefined || price === null)
        return null;
    const n = Number(price);
    return Number.isFinite(n) ? n : null;
}

function factoryFarmInput(farm) {
    const input = farm.inputs?.[0];
    if (!input)
        throw new Error(`factory farm ${farm.farmId} has no input asset`);
    return input;
}

// Asset ids that may be Pact LP tokens: everything held, plus what the given farms have staked.
export function lpCandidateAssetIds({accounts, farms, factoryFarms}) {
    return [...new Set([
        ...extractWalletAssets(accounts).keys(),
        ...farms.map(legacyFarmStakedAssetId).filter(Boolean),
        ...factoryFarms.map(farm => String(factoryFarmInput(farm).assetId)),
    ])];
}

// Asset ids whose USD price a portfolio needs: ALGO, wallet ASAs, farm inputs and farm rewards, excluding pool LP tokens.
// farms are the old farms the accounts have state in.
export function assetIdsToPrice({accounts, pools, farms = [], factoryFarms = []}) {
    const lpPools = poolByLpAsset(pools);
    const ids = new Set([ALGO_ASSET_ID]);
    for (const assetId of extractWalletAssets(accounts).keys()) {
        if (!lpPools.has(assetId))
            ids.add(assetId);
    }
    for (const farm of factoryFarms) {
        const inputId = String(factoryFarmInput(farm).assetId);
        if (!lpPools.has(inputId))
            ids.add(inputId);
        for (const outputId of farm.state.outputAssets)
            ids.add(String(outputId));
    }
    for (const farm of farms) {
        for (const rewardId of farm.legacy.rewardAssetIds)
            ids.add(String(rewardId));
    }
    return [...ids];
}

// One position per factory farm, summed over the accounts. rewards lists what can be claimed;
// a reward without a price has usdValue null and is counted as unpriced. rewardsUsd adds up the
// priced rewards of every farm, including a farm whose stake has no price and so gets no position.
function factoryFarmPositions(accounts, factoryFarms, lpPools, pricesByAsset, now) {
    const farmById = new Map(factoryFarms.map(farm => [String(farm.farmId), farm]));
    const holdingsByFarm = new Map();
    for (const accountState of factoryFarmAccountStates(accounts)) {
        const farm = farmById.get(accountState.farmId);
        if (!farm)
            continue;
        const holding = factoryFarmHolding(farm, accountState, now);
        const sum = holdingsByFarm.get(accountState.farmId);
        if (sum) {
            sum.stakedRaw += holding.stakedRaw;
            sum.pendingRaw.forEach((pending, i) => {
                pending.raw += holding.pendingRaw[i].raw;
            });
        } else {
            holdingsByFarm.set(accountState.farmId, holding);
        }
    }

    const positions = [];
    let unpricedCount = 0;
    let rewardsUsd = 0;
    for (const [farmId, holding] of holdingsByFarm) {
        const farm = farmById.get(farmId);
        const rewards = [];
        for (const pending of holding.pendingRaw) {
            if (pending.raw === 0n)
                continue;
            const output = farm.outputs.find(asset => String(asset.assetId) === pending.assetId);
            if (!output)
                throw new Error(`factory farm ${farmId} does not describe its reward asset ${pending.assetId}`);
            const amount = Number(pending.raw) / 10 ** Number(output.decimals);
            const price = usdPriceOf(pricesByAsset.get(pending.assetId));
            if (price === null)
                unpricedCount++;
            else
                rewardsUsd += amount * price;
            rewards.push({symbol: output.symbol, amount, usdValue: price === null ? null : amount * price});
        }
        if (holding.stakedRaw === 0n && rewards.length === 0)
            continue;

        const input = factoryFarmInput(farm);
        const inputAssetId = String(input.assetId);
        const lpPool = lpPools.get(inputAssetId);
        const price = lpPool ? lpUsdPrice(lpPool) : usdPriceOf(pricesByAsset.get(inputAssetId));
        if (price === null) {
            unpricedCount++;
            continue;
        }
        const amount = Number(holding.stakedRaw) / 10 ** Number(input.decimals);
        positions.push({
            kind: 'farm',
            poolId: farmId,
            pairLabel: farmLabel(farm),
            symbolA: input.symbol,
            // A farm of pool tokens shows the pool's two tokens.
            logoAssetIds: lpPool
                ? [String(lpPool.tokenA?.assetId), String(lpPool.tokenB?.assetId)]
                : [inputAssetId],
            protocolShort: '',
            amountA: amount,
            amountB: 0,
            usdValue: amount * price,
            rewards,
            aprFraction: Number(farm.aprFraction || 0),
            url: `https://app.pact.fi/farm/${farmId}`,
        });
    }
    return {positions, unpricedCount, rewardsUsd};
}

function walletPositions(accounts, lpPools, pricesByAsset) {
    const algoMicro = (accounts || []).reduce((sum, acc) => sum + Number(acc?.amount || 0), 0);
    const holdings = [[ALGO_ASSET_ID, algoMicro]];
    for (const [assetId, raw] of extractWalletAssets(accounts)) {
        if (!lpPools.has(assetId))
            holdings.push([assetId, raw]);
    }

    const positions = [];
    let unpricedCount = 0;
    for (const [assetId, raw] of holdings) {
        if (raw <= 0)
            continue;
        const row = pricesByAsset.get(assetId);
        const price = usdPriceOf(row);
        if (price === null) {
            unpricedCount++;
            continue;
        }
        const decimals = assetId === ALGO_ASSET_ID ? ALGO_DECIMALS : Number(row.decimals);
        const units = raw / 10 ** decimals;
        positions.push({
            kind: 'wallet',
            pairLabel: row.symbol,
            symbolA: row.symbol,
            logoAssetIds: [assetId],
            protocolShort: '',
            amountA: units,
            amountB: 0,
            usdValue: units * price,
            aprFraction: 0,
        });
    }
    return {positions, unpricedCount};
}

// clmmPositions: [{poolId, amountARaw, amountBRaw, inRange, priceRaw, priceLowRaw, priceHighRaw, rangeUnbroken, ticks}] from
// decodeClmmPosition, one per wallet, each with `basis` (its row of Pact's /clamm-pools/basis) when the
// loader was asked for the fees earned. Wallets in the same pool are summed; the pool counts as in range
// if any of them is, and its price range spans all of them.
// assetRows: [{assetId, decimals, symbol, usdPrice?}] from the Pact assets endpoint; a row without usdPrice is unpriced.
// now: unix seconds, the moment farm rewards are computed for.
// Totals: wallet = priced ALGO/ASA holdings (pool LP tokens excluded), liquidity = pool positions,
// farms = factory farm stakes, rewards = what the factory farms and the old farms let the accounts claim.
// legacyFarmStates: Map of old farm id -> decodeLegacyFarmState result, for the farms with a stake.
// A position in a pool without a TVL counts as unpriced. Only liquidity and farm positions earn APR.
export function computePortfolio({
    accounts,
    pools,
    farms = [],
    legacyFarmStates = new Map(),
    factoryFarms = [],
    assetRows = [],
    clmmPositions = [],
    partial = false,
    now,
}) {
    const walletByAsset = extractWalletAssets(accounts);
    const stakedByAsset = extractFarmStakedByAsset(accounts, farms);
    const poolById = new Map((pools || []).map(pool => [String(pool.poolId), pool]));
    const lpPools = poolByLpAsset(pools);
    const pricesByAsset = new Map(assetRows.map(row => [String(row.assetId), row]));

    const positions = [];
    let unpricedPools = 0;
    for (const pool of pools || []) {
        const lpAssetId = String(pool?.lpToken?.assetId ?? '');
        if (!lpAssetId)
            continue;
        const walletLp = walletByAsset.get(lpAssetId) || 0;
        const stakedLp = stakedByAsset.get(lpAssetId) || 0;
        const totalUserLp = walletLp + stakedLp;
        if (totalUserLp <= 0)
            continue;

        if (lpUsdPrice(pool) === null) {
            unpricedPools++;
            continue;
        }

        const share = Math.min(1, totalUserLp / Number(pool.totalLpSupply));
        const decA = Number(pool.tokenA?.decimals ?? 6);
        const decB = Number(pool.tokenB?.decimals ?? 6);
        const reserveA = Number(pool.reserveA || 0) / Math.pow(10, decA);
        const reserveB = Number(pool.reserveB || 0) / Math.pow(10, decB);
        const described = describePool(pool);

        positions.push({
            ...described,
            kind: 'liquidity',
            amountA: share * reserveA,
            amountB: share * reserveB,
            share,
            usdValue: share * described.tvlUsd,
            hasStakedLp: stakedLp > 0,
            stakedFraction: totalUserLp > 0 ? stakedLp / totalUserLp : 0,
        });
    }

    const clmmByPool = new Map();
    for (const clmm of clmmPositions) {
        const poolId = String(clmm.poolId);
        const sum = clmmByPool.get(poolId);
        const fees = clmm.basis ? clmmFeesEarned(clmm.ticks, clmm.basis.principal) : null;
        if (sum) {
            // Fees are known for the pool only when they are known for every account in it.
            sum.fees = sum.fees && fees && {
                amountARaw: sum.fees.amountARaw + fees.amountARaw,
                amountBRaw: sum.fees.amountBRaw + fees.amountBRaw,
                sinceMs: Math.min(sum.fees.sinceMs, clmm.basis.firstAt),
            };
            sum.amountARaw += clmm.amountARaw;
            sum.amountBRaw += clmm.amountBRaw;
            sum.inRange = sum.inRange || clmm.inRange;
            // Two accounts' ranges make one range only if each is unbroken and they meet.
            const [lower, upper] = [sum, clmm].sort((first, second) => first.priceLowRaw - second.priceLowRaw);
            sum.rangeUnbroken = sum.rangeUnbroken && clmm.rangeUnbroken &&
                spansTouch({high: lower.priceHighRaw}, {low: upper.priceLowRaw});
            sum.priceLowRaw = Math.min(sum.priceLowRaw, clmm.priceLowRaw);
            sum.priceHighRaw = Math.max(sum.priceHighRaw, clmm.priceHighRaw);
        } else {
            clmmByPool.set(poolId, {
                amountARaw: clmm.amountARaw,
                amountBRaw: clmm.amountBRaw,
                priceRaw: clmm.priceRaw,
                priceLowRaw: clmm.priceLowRaw,
                priceHighRaw: clmm.priceHighRaw,
                rangeUnbroken: clmm.rangeUnbroken,
                inRange: clmm.inRange,
                fees: fees && {...fees, sinceMs: clmm.basis.firstAt},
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
        if (!(poolValueB > 0 && described.tvlUsd > 0)) {
            unpricedPools++;
            continue;
        }
        const share = mineValueB / poolValueB;

        positions.push({
            ...described,
            kind: 'liquidity',
            amountA: sum.amountARaw / Math.pow(10, decA),
            amountB: sum.amountBRaw / Math.pow(10, decB),
            share,
            usdValue: share * described.tvlUsd,
            aprFraction: sum.inRange ? described.aprFraction : 0,
            hasStakedLp: false,
            stakedFraction: 0,
            inRange: sum.inRange,
            // Prices in units of token B per unit of token A.
            priceNow: sum.priceRaw * 10 ** (decA - decB),
            priceLow: sum.priceLowRaw * 10 ** (decA - decB),
            priceHigh: sum.priceHighRaw * 10 ** (decA - decB),
            rangeUnbroken: sum.rangeUnbroken,
            // Present only with Pact's deposit records: the fees earned in both tokens, their value worked
            // out like the position's own, and the moment of the first deposit (unix seconds).
            ...sum.fees ? {
                feesA: sum.fees.amountARaw / Math.pow(10, decA),
                feesB: sum.fees.amountBRaw / Math.pow(10, decB),
                feesUsd: share * described.tvlUsd * (sum.fees.amountARaw * sum.priceRaw + sum.fees.amountBRaw) / mineValueB,
                feesSince: Math.floor(sum.fees.sinceMs / 1000),
            } : {},
        });
    }

    const farmPositions = factoryFarmPositions(accounts, factoryFarms, lpPools, pricesByAsset, now);
    const oldFarmRewards = legacyFarmRewardPositions(accounts, farms, legacyFarmStates, pricesByAsset, now);
    const walletHoldings = walletPositions(accounts, lpPools, pricesByAsset);
    positions.push(...farmPositions.positions, ...oldFarmRewards.positions, ...walletHoldings.positions);
    const unpricedCount = unpricedPools + farmPositions.unpricedCount + oldFarmRewards.unpricedCount +
        walletHoldings.unpricedCount;

    positions.sort((a, b) => b.usdValue - a.usdValue);

    const sumKind = kind => positions
        .filter(p => p.kind === kind)
        .reduce((sum, p) => sum + p.usdValue, 0);
    const totals = {
        wallet: sumKind('wallet'),
        liquidity: sumKind('liquidity'),
        farms: sumKind('farm'),
        rewards: farmPositions.rewardsUsd + oldFarmRewards.rewardsUsd,
    };
    totals.all = totals.wallet + totals.liquidity + totals.farms + totals.rewards;

    const earning = positions.filter(p => p.kind !== 'wallet');
    const earningUsd = totals.liquidity + totals.farms;
    const weightedApr = earningUsd > 0
        ? earning.reduce((sum, p) => sum + p.usdValue * p.aprFraction, 0) / earningUsd
        : 0;

    return {
        positions,
        totals,
        totalUsd: totals.all,
        weightedApr,
        poolCount: positions.filter(p => p.kind === 'liquidity').length,
        unpricedCount,
        partial,
    };
}

// How much further than the alert distance the price must move back inside before the alert can come again,
// so a price hovering at the alert distance does not alert at every refresh.
const RANGE_EDGE_REARM = 1.5;

// Records in nearByPool (pool id -> whether the alert has been given) what the portfolio shows, and returns
// the positions in range whose price has come within `threshold` (a fraction of the price) of an edge since
// the last refresh: [{pairLabel, side, fraction}]. Never on first sight, never for a position whose prices
// do not bound one range, and once per approach: again only after the price has moved well back inside.
// A position out of range stays quiet here; leaving the range is trackRangeChanges' alert.
// The caller skips partial portfolios.
export function trackRangeEdges(nearByPool, portfolio, threshold) {
    const reached = [];
    if (!(threshold > 0))
        return reached;
    for (const position of portfolio.positions) {
        if (position.inRange === undefined || !position.rangeUnbroken)
            continue;
        const distance = rangeEdgeDistance({low: position.priceLow, high: position.priceHigh, now: position.priceNow});
        if (!position.inRange || !distance || !['lower', 'upper'].includes(distance.side)) {
            nearByPool.set(position.poolId, true);
            continue;
        }
        const alerted = nearByPool.get(position.poolId);
        if (distance.fraction <= threshold) {
            if (alerted === false)
                reached.push({pairLabel: position.pairLabel, side: distance.side, fraction: distance.fraction});
            nearByPool.set(position.poolId, true);
        } else if (alerted === undefined || distance.fraction > threshold * RANGE_EDGE_REARM) {
            nearByPool.set(position.poolId, false);
        }
    }
    return reached;
}

// Records in `state.above` whether the rewards to claim are worth `thresholdUsd` or more, and returns true
// when they have reached it since the last refresh. Never on first sight; again only after a claim has
// brought them back under. The caller skips partial portfolios.
export function trackClaimable(state, portfolio, thresholdUsd) {
    if (!(thresholdUsd > 0))
        return false;
    const above = portfolio.totals.rewards >= thresholdUsd;
    const reached = above && state.above === false;
    state.above = above;
    return reached;
}

// The portfolio with every amount that depends on the holdings multiplied by `factor`, to show the menu
// without showing what the wallets hold. A pool share is removed (null): with the pool's public TVL it
// would give the real value back. Prices, ranges, APRs and TVLs are public and stay as they are.
export function disguisePortfolio(portfolio, factor) {
    return {
        ...portfolio,
        positions: portfolio.positions.map(position => ({
            ...position,
            amountA: position.amountA * factor,
            amountB: position.amountB * factor,
            usdValue: position.usdValue * factor,
            ...position.feesUsd === undefined ? {} : {
                feesA: position.feesA * factor,
                feesB: position.feesB * factor,
                feesUsd: position.feesUsd * factor,
            },
            ...position.share === undefined ? {} : {share: null},
            ...position.rewards === undefined ? {} : {
                rewards: position.rewards.map(reward => ({
                    ...reward,
                    amount: reward.amount * factor,
                    usdValue: reward.usdValue === null ? null : reward.usdValue * factor,
                })),
            },
        })),
        totals: Object.fromEntries(Object.entries(portfolio.totals).map(([part, usd]) => [part, usd * factor])),
        totalUsd: portfolio.totalUsd * factor,
    };
}

const HOUR_S = 3600;
const HISTORY_KEEP_S = 48 * HOUR_S;
const HISTORY_COMPARE_S = 24 * HOUR_S;

// A short id of a set of addresses, so stored totals are never compared across different wallets
// and no address is stored a second time.
export function walletSetId(wallets) {
    const digest = sha512_256(new TextEncoder().encode([...wallets].sort().join(',')));
    return Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

// history: {walletsId, samples: [[unixSeconds, totalUsd], ...]}, oldest first. Returns the history
// with the total at `now` added: at most one sample an hour, two days kept, and a fresh start when
// the wallets changed.
export function recordTotal(history, {walletsId, now, totalUsd}) {
    const samples = history.walletsId === walletsId
        ? history.samples.filter(([time]) => now - time <= HISTORY_KEEP_S && time <= now)
        : [];
    const last = samples.at(-1);
    if (!last || now - last[0] >= HOUR_S)
        samples.push([now, totalUsd]);
    return {walletsId, samples};
}

// The change of the total against the most recent sample that is at least a day old:
// {usd, fraction, hours}, or null while no such sample exists for these wallets.
export function changeSinceYesterday(history, {walletsId, now, totalUsd}) {
    if (history.walletsId !== walletsId)
        return null;
    const reference = history.samples.findLast(([time]) => now - time >= HISTORY_COMPARE_S);
    if (!reference || !(reference[1] > 0))
        return null;
    return {
        usd: totalUsd - reference[1],
        fraction: totalUsd / reference[1] - 1,
        hours: Math.round((now - reference[0]) / HOUR_S),
    };
}

// "+$312.40 (+1.4%) in 24 h" for a result of changeSinceYesterday. gettext translates the wording.
export function formatChange(change, gettext = N_) {
    const sign = {gain: '+', loss: '-', flat: ''}[changeDirection(change)];
    const pct = `${sign}${Math.abs(change.fraction * 100).toFixed(1)}%`;
    return fill(gettext('{change} in {hours} h'), {
        change: `${sign}${formatUsd(Math.abs(change.usd), {cents: true})} (${pct})`,
        hours: change.hours,
    });
}

// 'gain', 'loss', or 'flat' when the change is under half a cent and so reads as $0.00.
export function changeDirection(change) {
    if (Math.abs(change.usd) < 0.005)
        return 'flat';
    return change.usd < 0 ? 'loss' : 'gain';
}

// What the pools and farms earn in a day at the portfolio's weighted APR.
export function dailyEarningsUsd({weightedApr, totals}) {
    return weightedApr * (totals.liquidity + totals.farms) / 365;
}

// How far the price is from a range, as a fraction of the price: from the nearest bound when inside
// ('lower' or 'upper'), from the range when outside ('below' or 'above'). Null when the bounds make no sense.
export function rangeEdgeDistance({low, high, now}) {
    if (!(low > 0) || !(high > low) || !(now > 0) || !Number.isFinite(high) || !Number.isFinite(now))
        return null;
    if (now < low)
        return {side: 'below', fraction: (low - now) / now};
    if (now > high)
        return {side: 'above', fraction: (now - high) / now};
    const toLower = (now - low) / now;
    const toUpper = (high - now) / now;
    return toLower <= toUpper ? {side: 'lower', fraction: toLower} : {side: 'upper', fraction: toUpper};
}

// The parts of the total as shares of it, for the ring under the total. Parts worth nothing are left out.
export function portfolioShares(totals) {
    const parts = ['wallet', 'liquidity', 'farms', 'rewards']
        .map(key => ({key, usd: totals[key]}))
        .filter(part => part.usd > 0);
    const sum = parts.reduce((acc, part) => acc + part.usd, 0);
    return parts.map(part => ({...part, share: part.usd / sum}));
}

// Where a price sits against a position's range, as fractions of a bar's width. The scale is logarithmic and
// the range always takes the middle half, so a very wide and a very narrow range both stay readable. A price
// far outside stops near the edge of the bar. Returns null when the bounds cannot be drawn.
export const RANGE_BAR_BAND = {start: 0.25, end: 0.75};
export function rangeBarMarker({low, high, now}) {
    if (!(low > 0) || !(high > low) || !(now > 0) || !Number.isFinite(high))
        return null;
    const along = Math.log(now / low) / Math.log(high / low);
    const marker = RANGE_BAR_BAND.start + along * (RANGE_BAR_BAND.end - RANGE_BAR_BAND.start);
    return Math.min(0.97, Math.max(0.03, marker));
}
// Splits the positions of one kind for display: the rows to list, and the summed value of those worth
// less than minUsd, which get one shared line. Only wallet holdings are folded this way.
export function foldSmallRows(positions, minUsd) {
    const rows = positions.filter(pos => pos.kind !== 'wallet' || pos.usdValue >= minUsd);
    const foldedUsd = positions.reduce((sum, pos) => sum + pos.usdValue, 0) -
        rows.reduce((sum, pos) => sum + pos.usdValue, 0);
    return {rows, foldedCount: positions.length - rows.length, foldedUsd};
}

// Records in rangeByPool (pool id -> in range at the last refresh that read the position) what the
// portfolio shows, and returns the labels of the positions that were in range then and are not now.
// A position the portfolio does not contain changes nothing. The caller skips partial portfolios,
// where one wallet's failed read can make a shared pool look out of range.
export function trackRangeChanges(rangeByPool, portfolio) {
    const leftRange = [];
    for (const position of portfolio.positions) {
        if (position.inRange === undefined)
            continue;
        if (rangeByPool.get(position.poolId) === true && !position.inRange)
            leftRange.push(position.pairLabel);
        rangeByPool.set(position.poolId, position.inRange);
    }
    return leftRange;
}

export function resolvePanelDisplay(
    portfolio,
    pinnedTarget,
    {compactUsd = false, showApr = true, privacyMode = false} = {}
) {
    let resolvedTarget = 'total';
    let match = null;
    if (portfolio && portfolio.positions.length > 0 && pinnedTarget && pinnedTarget !== 'total') {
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

    if (!portfolio || (portfolio.positions.length === 0 && portfolio.totalUsd === 0)) {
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
