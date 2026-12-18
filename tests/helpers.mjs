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
