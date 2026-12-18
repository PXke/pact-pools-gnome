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
