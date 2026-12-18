# Pact Pools Tracker (GNOME Shell Extension)

A lightweight, read-only GNOME Shell top-bar extension (GNOME 48–50) for tracking your **Pact.fi** liquidity pool contributions on **Algorand MainNet**.

## Features

- **Top-bar live tracker:** Displays your total Pact.fi portfolio USD value (Wallet + Liquidity + Farms, like Pact's own portfolio page) and weighted APR in the GNOME panel.
- **Click-to-pin any pool:** Open the dropdown and click **Total Portfolio** or **any individual pool** to pin that metric to the top bar (saved across restarts).
- **Privacy mode (one-click toggle):** Flip **Hide amounts in top bar** in the dropdown (or Preferences) to display only `pact.fi` in the panel — your balances stay hidden until you click it.
- **Full pool composition:** See your exact Token A + Token B amounts, USD value, pool share %, pool TVL, protocol/fee tier (constant-product, stableswap, weighted), and current APR.
- **Includes farm-staked LP:** Automatically reads Pact farm local state (`Staked`) from algod so LP tokens staked in Pact farms are counted alongside wallet LP tokens.
- **Factory farms:** Live Pact factory farms are valued from your `staked` balance (LP tokens priced from pool TVL, other tokens from Pact's price feed). Pending farm rewards are not counted.
- **Wallet holdings:** ALGO and ASA balances priced with Pact's asset prices. Pool LP tokens are not counted here (they are counted under liquidity). Holdings under $1 are folded into the wallet total, and holdings without a price are counted separately and left out of the total.
- **Concentrated-liquidity (CLMM) positions:** Decodes your position boxes in Pact CLMM pools from algod. Your value per tick is your shares × tick liquidity / total tick shares, so it includes fees compounded into the tick. Shows amounts, pool share and in/out-of-range status.
- **Partial totals:** If a Pact list, a price request or a CLMM pool read fails, the total is computed from what loaded and the menu says "partial total".
- **Multi-wallet support:** Track one or multiple public Algorand addresses in Preferences.
- **One-click pool link:** Click the external-link icon on any pool row to open it directly on `app.pact.fi`.
- **100% read-only & private:** Uses only public Algorand addresses via `mainnet-api.algonode.cloud` (configurable to your own node) and `app.pact.fi/api/v1`. No private keys, no analytics, no subprocesses.

## Install from source

```bash
make install
gnome-extensions enable pact-pools@pxke.me
```

Then open Preferences:

```bash
gnome-extensions prefs pact-pools@pxke.me
```

Paste one or more 58-character Algorand MainNet addresses and click **Save Wallets**.

*(Note: on Wayland, if GNOME Shell does not immediately see a newly installed extension, log out and back in once before running `gnome-extensions enable pact-pools@pxke.me`.)*

## Package for extensions.gnome.org (EGO)

```bash
make test
make pack
```

This creates `pact-pools@pxke.me.shell-extension.zip` ready for submission to [extensions.gnome.org](https://extensions.gnome.org).

## License

MIT — see [LICENSE](LICENSE).
