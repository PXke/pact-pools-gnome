import {createHash} from 'node:crypto';

// Fixtures shared by the test files.

export const Q64 = 2 ** 64;
export const FLIP = 1_000_000;

// Pool state with current_tick 5, non-flipped domain, price 1, range ratio r = 2.
export const CLMM_STATE = {
    current_tick: 5,
    d: 0,
    current_price: Q64,
    low_price: 2 * Q64,
    high_price: Q64,
};

// A 1000-byte tick box (UInt80[100]) with the given [slot, value] pairs set.
export function clmmBox(slots) {
    const value = new Uint8Array(1000);
    for (const [index, liquidity] of slots) {
        let rest = liquidity;
        for (let byte = 9; byte >= 0; byte--) {
            value[index * 10 + byte] = rest % 256;
            rest = Math.floor(rest / 256);
        }
    }
    return value;
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// The address of a 32-byte public key, built with Node's own SHA-512/256.
export function algorandAddress(publicKey) {
    const checksum = createHash('sha512-256').update(publicKey).digest().subarray(28);
    let bitString = '';
    for (const byte of [...publicKey, ...checksum])
        bitString += byte.toString(2).padStart(8, '0');
    bitString += '00';
    let address = '';
    for (let i = 0; i < bitString.length; i += 5)
        address += BASE32[parseInt(bitString.slice(i, i + 5), 2)];
    return address;
}

// Global state of a factory farm as the Pact API returns it: 1,000 staked units and a reward index of 0.
// Nothing is released after lastUpdate unless a test moves paidUntil.
export function farmState(overrides = {}) {
    return {
        inputAssets: ['700'],
        outputAssets: ['950'],
        outputWeights: ['1'],
        startTime: '1000',
        endTime: '0',
        duration: '0',
        minRate: '0',
        maxRate: '0',
        inputLossRate: '0',
        decayIndex: '1000000000000',
        totalStaked: '1000',
        totalRewards: '0',
        rewardsPerStake: '0',
        lastUpdate: '2000',
        paidUntil: '2000',
        ...overrides,
    };
}

// State entries of an old farm as algod returns them (global or local state): numbers become uints,
// arrays become byte strings of big-endian uint64 values.
export function legacyFarmEntries(fields) {
    return Object.entries(fields).map(([name, value]) => {
        const key = Buffer.from(name).toString('base64');
        if (!Array.isArray(value))
            return {key, value: {type: 2, uint: value}};
        const bytes = Buffer.alloc(8 * value.length);
        value.forEach((item, index) => bytes.writeBigUInt64BE(BigInt(item), 8 * index));
        return {key, value: {type: 1, bytes: bytes.toString('base64')}};
    });
}

// An old farm on LP token 700 paying RWD (asset 950, 2 decimals) and ALGO. Its reward index is 3.5 RWD
// units per staked unit; 4,000 units are staked; a 100-second period releasing 8,000 RWD units and
// 400 microALGO started at second 5000.
export const OLD_FARM = {
    farmId: '800',
    name: 'ALGO/USDC',
    legacy: {stakedAssetId: '700', rewardAssetIds: ['950', '0']},
    rewards: [
        {token: {assetId: '950', symbol: 'RWD', decimals: 2}},
        {token: {assetId: '0', symbol: 'ALGO', decimals: 6}},
    ],
    pool: {lpToken: {assetId: '700', decimals: 6}},
};
export const OLD_FARM_GLOBAL = legacyFarmEntries({
    RewardAssetIDs: [950, 0],
    TotalStaked: 4000,
    Duration: 100,
    UpdatedAt: 5000,
    PendingRewards: [8000, 400],
    NextRewards: [1600, 0],
    RPT: [3, 0],
    RPT_frac: [2n ** 63n, 0],
});
// An account with 1,000 units staked since the index was 1, already credited 10 RWD units and 7 microALGO.
export const oldFarmLocal = (overrides = {}) => legacyFarmEntries({
    Staked: 1000,
    AccruedRewards: [10, 7],
    RPT: [1, 0],
    RPT_frac: [0, 0],
    ...overrides,
});
