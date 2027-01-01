# Pact Pools Tracker

A GNOME Shell extension (GNOME 48 to 50) that shows the value of your [Pact.fi](https://app.pact.fi) portfolio on Algorand MainNet in the top bar. It is read-only and needs only your public address.

Not affiliated with Pact.

Project page, with a one-line install: <https://pxke.github.io/pact-pools-gnome/> (source in `docs/index.html`).

![The dropdown menu, with demo data](docs/screenshot.png)

## What it shows

The total is **Wallet + Liquidity + Farms + Rewards**, the same four parts as Pact's own portfolio page. A ring shows how the total splits between them, with each part's amount and share beside it. Inside the ring is what your pools and farms earn in a day at their current APR.

- **Liquidity**: your share of each pool, with both token amounts, pool share, TVL, fee and APR. This covers constant-product, stableswap and weighted pools (through their LP tokens, including LP tokens staked in a farm) and concentrated-liquidity pools (decoded from the chain, earned fees included).
- **Concentrated-liquidity range**: the lowest and highest price at which your position has liquidity, and the current price. A small bar shows where the price sits against the range, and the row says how far the price must move to leave it (or to come back). The bar and that distance are shown when your liquidity forms one unbroken range. When the position leaves its range it stops earning: the row and the top bar turn amber, and you get one notification (it can be turned off).
- **Fees earned** (optional, off by default): for each concentrated-liquidity position, the swap fees earned by the liquidity you still hold since you opened it, in both tokens and in dollars at today's prices. It comes from Pact's record of your deposits, so turning it on in Preferences sends your address to the Pact API, which otherwise never receives it. One more request per address.
- **Farms**: your stake in Pact's farms, with the farm's APR.
- **Rewards**: what each farm lets you claim right now, computed with Pact's own arithmetic up to the moment of the refresh. This includes rewards never claimed from Pact's old, ended farms.
- **Token logos** next to the pairs and holdings, for the most used tokens. They can be turned off in Preferences.
- **Wallet**: ALGO and tokens at Pact's prices. Holdings under $1 share one line (the limit is a setting) and always count in the total.
- **Change over the last day**: the total compared with what it was about 24 hours ago, once the extension has run that long.
- **Alerts**: a notification when a position leaves its range, another before it does (when a price move of 2% would take it out; the distance is a setting, 0 turns it off), and an optional reminder when your rewards to claim pass an amount you set. Each comes once, not at every refresh.
- **Light and dark**: colours adapt to the shell theme.
- **Small animations**: the ring draws itself when the menu opens, a range dot slides to where the price moved, and the top bar title pulses three times when a position leaves its range. They follow the system's animation setting.

Click a pool or farm in the menu to pin it to the top bar instead of the total. Privacy mode hides every amount in the top bar until you open the menu. A middle click on the top bar opens Pact's app, on the pinned pool or farm if there is one. When the positions are taller than the screen, their list scrolls and the total and the buttons stay in view.

To share a screenshot without showing what you hold, press the camera button at the bottom of the menu ("Scale amounts for a screenshot"): every amount is multiplied by a hidden number, the pool share is hidden, and a note in the menu says the amounts are not real. It turns itself off when the extension restarts.

The interface is in English and French. To add a language, copy `po/pact-pools@pxke.me.pot` to `po/<language>.po`, translate it and open a pull request.

### What it does not count

- **Assets without a price.** They are counted ("N holdings unpriced") and left out of the total, as on Pact's page.
- A concentrated-liquidity position counts as **in range** only when it has liquidity on the pool's active tick, and its APR is counted only then.

If part of the data cannot be loaded, the total is computed from the rest and the menu says "partial total". If your balances cannot be loaded at all, the top bar is dimmed and keeps the last values.

## Privacy

The extension has no analytics. Besides its settings it stores one thing, in the same place: up to two days of hourly portfolio totals, used for the change over the last day, next to a short fingerprint of the address list (not the addresses). Changing the addresses starts it again. On every refresh it contacts two services, both configurable in Preferences:

| Service | Default | What it receives |
| --- | --- | --- |
| Algorand node (algod) | `mainnet-api.algonode.cloud` | Your public addresses, to read balances and positions. |
| Pact API | `app.pact.fi/api/v1` | The ids of the assets you hold and the pools you are in, to get pool data and prices. Not your addresses, unless you turn on "Show the fees earned" (off by default): Pact then receives the addresses that have a concentrated-liquidity position. |

Both also see your IP address. To keep your addresses from a third party, point the algod setting at your own node.

Token logos ship inside the extension, for the 48 tokens behind about 95% of the value in Pact's pools; other tokens show no logo. Nothing is downloaded to draw them. The logos belong to their projects and are used only to identify the tokens.

A refresh makes about 50 small requests per address (around 250 KB in total): one per Pact concentrated-liquidity pool to look for a position, plus a handful for balances, pools, farms and prices, and one for each old farm you still have a stake in. They are sent four at a time, so a refresh takes two to four seconds. The default interval is 5 minutes.

Your portfolio value is never written to the system log, and error messages have addresses removed.

## Install

From a release: download `pact-pools@pxke.me.shell-extension.zip` from the [releases page](https://github.com/PXke/pact-pools-gnome/releases), then

```bash
gnome-extensions install --force pact-pools@pxke.me.shell-extension.zip
```

Log out and back in, then enable it:

```bash
gnome-extensions enable pact-pools@pxke.me
```

Updating is the same three steps with the newer zip; nothing updates by itself.

From source (needs `make`, `glib-compile-schemas` and gettext's `msgfmt`):

```bash
make install
gnome-extensions enable pact-pools@pxke.me
```

On Wayland, log out and back in before enabling it: GNOME Shell only notices a new or changed extension at login.

Tested on GNOME Shell 48.8 and 49.10 (Fedora 42 and 43) and 50.1 (Ubuntu).

Then open Preferences (`gnome-extensions prefs pact-pools@pxke.me`), paste one or more Algorand MainNet addresses and click **Save Wallets**. A mistyped address is refused: the checksum built into every Algorand address is verified.

## Development

```bash
npm install     # once, for the linter; the extension itself has no dependencies
make lint
make test
make pack       # builds the zip for a release or for extensions.gnome.org
make pot        # after changing a text shown to users: rebuilds the translation template
```

Pushing a tag such as `v1.2` builds the zip and publishes it as a GitHub release.

- `lib/pact.js` decodes and values positions, and `lib/loader.js` fetches the data. Neither imports anything from GNOME, so both run in Node tests.
- `extension.js` holds the network session, the panel button and the menu. `prefs.js` is the Preferences window.
- `node tools/portfolio.mjs <address>` prints a portfolio through the same code, to compare with Pact's page.

Rules for contributors and coding agents, and the facts about Pact's API and contracts that the code relies on, are in [AGENTS.md](AGENTS.md).

## License

MIT, see [LICENSE](LICENSE).

Made by [PXke, the independent Algorand newspaper](https://algorand.pxke.me/).
