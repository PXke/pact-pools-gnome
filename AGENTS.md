# Agent instructions: Pact Pools Tracker

Rules for every coding agent working in this repo (`CLAUDE.md` is a symlink to this file).
A read-only GNOME Shell extension (GNOME 48-50) that shows a Pact.fi portfolio in the top bar.

## 1. Layout

- `lib/pact.js`: all decoding, valuation and formatting. `lib/loader.js`: which requests a refresh makes, and what happens when one fails. Both are pure JavaScript with **no `gi://` or `resource://` imports**, so they run in Node tests and in GJS; the loader gets its `fetchJson` from the caller.
- `extension.js`: the Soup session, panel and menu. No valuation math and no request logic here.
- `po/`: the translation template and one `.po` file per language; `make pot` rebuilds the template and updates them. Every text shown to users goes through `_()` or `ngettext()`, with `{name}` placeholders filled by `fill()`; `lib/` marks its texts with `N_()` and takes the translate function as an argument.
- `prefs.js`, `schemas/`: settings. `icons/`: icons the extension ships; do not rely on a themed icon name outside the core GNOME set (the Ubuntu theme has icons Fedora's lacks). `tests/`: Node tests of `lib/`, with a fake `fetchJson` for the loader.
- `tools/portfolio.mjs`: prints a live portfolio through the same code. `docs/screenshot.png` is made from demo data, never from a real wallet.
- Edit this repo, never the installed copy in `~/.local/share/gnome-shell/extensions/`: `make install` deletes and replaces it.

## 2. Scope and pushback

- Do exactly the task. No drive-by refactors, renames or reformatting; report unrelated problems under **Observed, not fixed**.
- If a request breaks a rule here, hides an error or is a bug, say so before doing it. If the owner confirms, do it their way.
- Reuse before adding: look for an existing helper in `lib/pact.js` first. No copies of existing logic, no "just in case" options or branches.
- Fix the class of problem, not one pool, token or wallet. No hardcoded pool, farm or asset ids in shipped code (ALGO's id 0 is the exception).
- Commit or push only when the owner asks.

## 3. Product rules

- **Read-only, always.** Public addresses only: no keys, signing, transactions or wallet connection.
- **Private.** No analytics and no hosts beyond the configured algod node and Pact API. An address goes to algod only; the one exception is `fees-from-pact`, off by default and worded as such in Preferences, which sends the addresses with a CLMM position to Pact's `/clamm-pools/basis`. Nothing else may send an address to Pact. Token logos ship in `icons/tokens/` and are never downloaded by the extension. The only thing stored besides preferences is `value-history`: hourly totals with a fingerprint of the address list, never an address. Never put a real wallet address in code, tests, docs, commits, logs or reports. Nothing written to the log may contain an address or an amount: pass URLs through `redactUrl`, and log counts, not values.
- **Light.** A refresh fetches only what the wallets need (the request budget is in the README). Use the API's filters; never download the whole pool list. The two farm lists have no filter, so they are fetched whole, and only when a wallet has a stake.
- Three notifications exist, each tracked by a pure function in `lib/pact.js`: a position that was in range at an earlier refresh is out of range now (`trackRangeChanges`); the price of an in-range position has come within the set distance of an edge (`trackRangeEdges`, once per approach); the rewards to claim have reached the set amount (`trackClaimable`, once until a claim). None is sent on first sight or because a read failed, and none names an amount the wallets hold. A partial total is not recorded in the history.
- "Scale amounts for a screenshot" draws `disguisePortfolio`'s copy: every amount that depends on the holdings is multiplied by a factor kept in memory only, and the pool share is hidden, since share x public TVL is the real value. The history and the notification trackers always get the real portfolio. Anything new that derives from the holdings must be scaled there too.
- The total is Wallet + Liquidity + Farms + Rewards, as on Pact's portfolio page. Rewards are computed per account and then summed; they earn nothing, so they stay out of the weighted APR. Never count an LP token under both wallet and liquidity.
- **Empty is not "none found".** A failed request must not look like a zero balance: log it with `console.warn` and context, and mark the portfolio `partial`, or let the refresh fail and show as stale. No silent `catch`.
- An asset without a price is counted as unpriced, never valued at 0 or guessed.

## 4. Pact and algod facts (checked on mainnet, December 2026)

- `/pools` is paginated (`meta.page.nextCursor`, at most 500 rows a page) and lists about 3,900 pools. Filter it instead: `ids=` (pool ids), `protocol=` (for example `concentrated_liquidity`), `asset=`.
- `/pools/by-lp?ids=` returns the pools whose LP token is among the given asset ids; its rows have no APR, so the full rows come from `/pools?ids=`.
- `/farms` and `/factory-farms` return everything at once, without `meta.page`. `/farms` lists ended legacy farms (local state key `Staked`); live farms are in `/factory-farms` (key `staked`).
- A factory farm keeps a reward index: `rewardsPerStake` in its global state (in the `state` of its `/factory-farms` row, which matched the chain when checked) and `staked`, `rewards`, `rewards_per_stake_paid` in each account's local state. Claimable units = `rewards + (index now - rewards_per_stake_paid) x staked / 1e10`, and the amount of output asset i is units x `outputWeights[i]`. "Index now" means releasing the rewards due since `lastUpdate` first, as the contract does on every call (`farmIndexesAt`). That function follows the accrual code of Pact's web app step by step, with the same integer divisions: change it only against that code.
- An old farm keeps a per-reward index too: `RPT` (whole part) and `RPT_frac` (2^-64 fractions) as byte strings of uint64 in its global state, with `PendingRewards`, `NextRewards`, `Duration`, `NextDuration`, `UpdatedAt`, `TotalStaked`; an account's local state has `Staked`, `AccruedRewards`, `RPT`, `RPT_frac`. `legacyFarmPending` follows Pact's web app, floating point included, and matched it on 6,960 cases built from 25 farms' real state. With no stake left the claimable amount is `AccruedRewards` alone, so the farm state is read from algod only for a farm with a stake. Rewards stay claimable after the stake is withdrawn, so a farm is detected by its local state, not by a stake above zero.
- A CLMM tick spans the prices between the squares of its two bounds `r^(-k)` and `r^(-(k+1))` (the same bounds the amounts use); in the non-flipped domain that span is inverted to give token B per token A. See `clmmTickPriceBounds`. On the owner's live position the range contained the current price exactly when the position was in range.
- Asset rows and pool token rows carry a `logo` address on a third host. The extension does not use it at run time: `tools/update_token_logos.py` (needs Pillow) downloads the logos of the tokens with the most pool value, writes them as 32 px PNGs to `icons/tokens/<asset id>.png` and lists their ids in `lib/tokenLogos.js`. Rerun it to refresh the set; never edit those two by hand.
- On mainnet every factory farm has one input asset and no stake decay (`inputLossRate` 0); two pay two reward assets. The code values `inputs[0]` only.
- Id lists are limited, and one id too many is an HTTP 400: 200 for `/pools/by-lp` and `/assets`, 100 for `/pools?ids=`. An `/assets` row without `usdPrice` has no price.
- Pact ignores query parameters it does not know and then returns the unfiltered list, so check what a filter returned.
- CLMM pools have no LP token. Their boxes hold 100 ticks of 10-byte integers: `itob(group)` = liquidity per tick, `"l" + itob(group)` = total shares, `"u" + public key + itob(group)` = one account's shares.
- A CLMM position is worth `shares x tick liquidity / total shares` per tick. Fees compound into tick liquidity, so this includes them.
- Ticks from 1,000,000 belong to the flipped price domain, where the two assets swap roles.
- Pact's web app reads three per-address endpoints, none documented: `/clamm-pools/basis?chain=&sender=` (per CLMM pool: `netA`, `netB`, `addedA`, `addedB`, `depositedUsd`, `withdrawnUsd`, `firstAt` and `lastAt` in milliseconds, and `principal`, a list of `{tickLower, tickUpper, liquidity}` giving the liquidity deposited on each tick from `tickLower` up to, not including, `tickUpper`), `/clamm-pools?chain=&sender=` (the CLMM pools an address is in) and `/liquidity-events?chain=&sender=` (adds and removes on LP-token pools). Fees earned = what a tick holds above its principal, as on Pact's portfolio page (`clmmFeesEarned`). Only the first is used.
- Public algod nodes rate-limit: a burst of about 80 requests got HTTP 429 from the default node. The loader sends at most 4 requests at a time.
- Call algod's `/boxes` without `max`: a `max` below the box count returns an error. It accepts `prefix=b64:...` to list only the boxes whose name starts with those bytes; an older node may ignore it, so still match the names.

When Pact's numbers and ours disagree, check the API response and the chain before changing a formula.

## 5. GNOME rules

- Everything created in `enable()` is released in `disable()`: widgets, signal handlers, timers, the Soup session, the cancellable.
- After every `await`, check the cancellable and `this._settings` before touching state or widgets.
- Never block the shell: async I/O only, no subprocesses.
- A new setting goes in the gschema XML with a default and a summary, and in `prefs.js` if users should change it.

## 6. Verification, before reporting done

1. Read your `git diff` and remove dead code and debug output.
2. `make lint` and `make test`. A change to decoding, valuation or the loader needs a test with synthetic data.
3. For a decoding or valuation change, compare `node tools/portfolio.mjs <address>` with Pact's portfolio page at the same moment, since prices move.
4. For an `extension.js` change, `make install`, then load it in a separate headless shell and read the log:

   ```bash
   G_MESSAGES_DEBUG="GNOME Shell" timeout 90 dbus-run-session -- \
     gnome-shell --headless --wayland --virtual-monitor 1920x1080 2>&1 | grep -E "\[pact-pools\]|JS ERROR"
   ```

   Expect a `[pact-pools] refreshed` debug line and no `JS ERROR`. To look at the menu, add `--unsafe-mode`, open it with the `org.gnome.Shell.Eval` D-Bus method and capture it with `org.gnome.Shell.Screenshot`.
5. Before a release, or after a change to the GNOME API calls, repeat step 4 on every version in `metadata.json`. An older shell runs headless in a Fedora container (Fedora 42 has GNOME 48, Fedora 43 has GNOME 49) with `gnome-shell`, `gnome-extensions-app`, `dbus-daemon` and `mesa-dri-drivers` installed, `DBUS_SYSTEM_BUS_ADDRESS` set to the session bus and a writable `/tmp/.X11-unix`.
6. On Wayland the running desktop keeps the old code until the owner logs out and back in; disabling and enabling is not enough. Say so in the report.
7. After adding or changing a text shown to users, run `make pot` and complete `po/fr.po`; `msgfmt --check --statistics -o /dev/null po/fr.po` must report no fuzzy or untranslated message.
8. Update `README.md` when a feature changes. Never say tests pass if you did not run them.

## 7. Report shape

What changed (file:line), verification output, observed but not fixed, assumptions made.
