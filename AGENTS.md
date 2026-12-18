# Agent instructions: Pact Pools Tracker

Rules for every coding agent working in this repo (`CLAUDE.md` is a symlink to this file).
A read-only GNOME Shell extension (GNOME 48-50) that shows a Pact.fi portfolio in the top bar.

## 1. Layout

- `lib/pact.js`: all decoding, valuation and formatting. Pure JavaScript, **no `gi://` or `resource://` imports**, so it runs in Node tests and in GJS.
- `extension.js`: network calls, panel and menu. No valuation math here.
- `prefs.js`, `schemas/`: settings. `tests/test_pact.mjs`: Node tests of `lib/pact.js`.
- Edit this repo, never the installed copy in `~/.local/share/gnome-shell/extensions/`: `make install` deletes and replaces it.

## 2. Scope and pushback

- Do exactly the task. No drive-by refactors, renames or reformatting; report unrelated problems under **Observed, not fixed**.
- If a request breaks a rule here, hides an error or is a bug, say so before doing it. If the owner confirms, do it their way.
- Reuse before adding: look for an existing helper in `lib/pact.js` first. No copies of existing logic, no "just in case" options or branches.
- Fix the class of problem, not one pool, token or wallet. No hardcoded pool, farm or asset ids in shipped code (ALGO's id 0 is the exception).
- Commit or push only when the owner asks.

## 3. Product rules

- **Read-only, always.** Public addresses only: no keys, signing, transactions or wallet connection.
- **Private.** No analytics and no hosts beyond the configured algod node and Pact API. Never put a real wallet address in code, tests, docs, commits, logs or reports.
- The total is Wallet + Liquidity + Farms, as on Pact's portfolio page. Never count an LP token under both wallet and liquidity.
- **Empty is not "none found".** A failed request must not look like a zero balance: log it with `console.warn` and context, and mark the portfolio `partial`, or let the refresh fail and show as stale. No silent `catch`.
- An asset without a price is counted as unpriced, never valued at 0 or guessed.

## 4. Pact and algod facts (checked on mainnet, December 2026)

- `/pools` is paginated (`meta.page.nextCursor`, at most 500 rows a page). `/farms` and `/factory-farms` return everything at once, without `meta.page`.
- `/farms` lists legacy farms (local state key `Staked`); live farms are in `/factory-farms` (key `staked`).
- `/assets?ids=` takes 200 ids per request, as Pact's own app does. A row without `usdPrice` has no price.
- CLMM pools have no LP token. Their boxes hold 100 ticks of 10-byte integers: `itob(group)` = liquidity per tick, `"l" + itob(group)` = total shares, `"u" + public key + itob(group)` = one account's shares.
- A CLMM position is worth `shares x tick liquidity / total shares` per tick. Fees compound into tick liquidity, so this includes them.
- Ticks from 1,000,000 belong to the flipped price domain, where the two assets swap roles.
- Call algod's `/boxes` without `max`: a `max` below the box count returns an error.

When Pact's numbers and ours disagree, check the API response and the chain before changing a formula.

## 5. GNOME rules

- Everything created in `enable()` is released in `disable()`: widgets, signal handlers, timers, the Soup session, the cancellable.
- After every `await`, check the cancellable and `this._settings` before touching state or widgets.
- Never block the shell: async I/O only, no subprocesses.
- A new setting goes in the gschema XML with a default and a summary, and in `prefs.js` if users should change it.

## 6. Verification, before reporting done

1. Read your `git diff` and remove dead code and debug output.
2. `make test`. A change to decoding or valuation needs a test with synthetic data.
3. For a decoding or valuation change, compare live numbers with Pact's portfolio page at the same moment, since prices move.
4. For an `extension.js` change, `make install`, then load it in a separate headless shell and read the log:

   ```bash
   timeout 90 dbus-run-session -- gnome-shell --headless --wayland --virtual-monitor 1920x1080 2>&1 | grep -E "pact-pools|JS ERROR"
   ```

   Expect a `[pact-pools] refreshed` line and no `JS ERROR`. This does not check how the menu looks.
5. On Wayland the running desktop keeps the old code until the owner logs out and back in; disabling and enabling is not enough. Say so in the report.
6. Update `README.md` when a feature changes. Never say tests pass if you did not run them.

## 7. Report shape

What changed (file:line), verification output, observed but not fixed, assumptions made.
