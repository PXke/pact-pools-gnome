// Pact Pools Tracker — GNOME Shell extension (GNOME 48–50).
// Read-only tracker for Algorand Pact.fi LP positions (wallet + staked farms).
// Click any pool (or Total Portfolio) in the dropdown to pin it in the top bar.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {CancelledError, loadPortfolio} from './lib/loader.js';
import {
    formatFarmRewards,
    formatPct,
    formatTokenAmount,
    formatUsd,
    isValidAlgorandAddress,
    redactUrl,
    resolvePanelDisplay,
} from './lib/pact.js';

const NETWORK_SETTLE_S = 5;
const MENU_STALE_REFRESH_S = 60;
const USER_AGENT = 'gnome-pact-pools/1.0';
// Order of the portfolio sections in the dropdown.
const POSITION_KINDS = ['liquidity', 'farm', 'wallet'];

function timeNow() {
    return GLib.DateTime.new_now_local().format('%H:%M');
}

export default class PactPoolsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._session = new Soup.Session({timeout: 20, user_agent: USER_AGENT});
        this._cancellable = null;
        this._portfolio = null;
        this._lastUpdatedAt = 0;
        this._lastUpdatedLabel = '';
        this._lastError = '';
        this._stale = false;
        this._fetching = false;
        this._timerId = 0;
        this._settleId = 0;
        this._settingsIds = [];

        this._button = new PanelMenu.Button(0.0, 'Pact Pools Tracker', false);
        const box = new St.BoxLayout({style_class: 'pact-panel-box'});
        this._titleLabel = new St.Label({
            text: 'Pact',
            style_class: 'pact-panel-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._valueLabel = new St.Label({
            text: '…',
            style_class: 'pact-panel-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._aprLabel = new St.Label({
            text: '',
            style_class: 'pact-panel-apr',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._titleLabel);
        box.add_child(this._valueLabel);
        box.add_child(this._aprLabel);
        this._button.add_child(box);

        this._menuOpenId = this._button.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (!isOpen)
                return;
            const age = GLib.get_monotonic_time() / 1_000_000 - this._lastUpdatedAt;
            if (!this._fetching && this._getWallets().length > 0 && age >= MENU_STALE_REFRESH_S)
                this._refresh('menu');
        });

        Main.panel.addToStatusArea(this.uuid, this._button, 1, 'right');

        this._connectSettings();
        this._connectNetwork();
        this._resetTimer();
        this._renderAll();

        if (this._getWallets().length > 0)
            this._refresh('start');
    }

    disable() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._settleId) {
            GLib.source_remove(this._settleId);
            this._settleId = 0;
        }
        if (this._netMonitor && this._netId) {
            this._netMonitor.disconnect(this._netId);
            this._netId = 0;
        }
        this._netMonitor = null;

        if (this._settings) {
            for (const id of this._settingsIds)
                this._settings.disconnect(id);
        }
        this._settingsIds = [];
        this._settings = null;

        if (this._button && this._menuOpenId) {
            this._button.menu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }

        this._cancellable?.cancel();
        this._cancellable = null;
        this._session?.abort();
        this._session = null;

        this._button?.destroy();
        this._button = null;
        this._titleLabel = null;
        this._valueLabel = null;
        this._aprLabel = null;
        this._portfolio = null;
    }

    _connectSettings() {
        const onDisplayChange = () => this._renderAll();
        const onDataChange = () => {
            this._portfolio = null;
            this._lastError = '';
            this._renderAll();
            if (this._getWallets().length > 0)
                this._refresh('settings');
        };
        const onIntervalChange = () => this._resetTimer();

        for (const key of ['pinned-target', 'show-apr-in-panel', 'compact-panel-usd', 'privacy-mode']) {
            this._settingsIds.push(
                this._settings.connect(`changed::${key}`, onDisplayChange)
            );
        }
        for (const key of ['wallet-addresses', 'algod-url', 'pact-api-url']) {
            this._settingsIds.push(
                this._settings.connect(`changed::${key}`, onDataChange)
            );
        }
        this._settingsIds.push(
            this._settings.connect('changed::refresh-interval-minutes', onIntervalChange)
        );
    }

    _connectNetwork() {
        this._netMonitor = Gio.NetworkMonitor.get_default();
        this._netId = this._netMonitor.connect('network-changed', (_m, available) => {
            if (!available || this._getWallets().length === 0)
                return;
            if (this._settleId)
                GLib.source_remove(this._settleId);
            this._settleId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT,
                NETWORK_SETTLE_S,
                () => {
                    this._settleId = 0;
                    this._refresh('network');
                    return GLib.SOURCE_REMOVE;
                }
            );
        });
    }

    _resetTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        const mins = Math.max(1, this._settings.get_int('refresh-interval-minutes'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, mins * 60, () => {
            if (this._getWallets().length > 0)
                this._refresh('timer');
            return GLib.SOURCE_CONTINUE;
        });
    }

    _getWallets() {
        return (this._settings?.get_strv('wallet-addresses') || [])
            .map(a => a.trim().toUpperCase())
            .filter(isValidAlgorandAddress);
    }

    _setPinnedTarget(target) {
        if (!this._settings)
            return;
        this._settings.set_string('pinned-target', String(target || 'total'));
        this._renderAll();
    }

    _fetchJson(url, cancellable) {
        return new Promise((resolve, reject) => {
            // Also reached by requests still queued when the refresh is cancelled or the extension disabled.
            if (!this._session || cancellable.is_cancelled()) {
                reject(new CancelledError());
                return;
            }
            const msg = Soup.Message.new('GET', url);
            if (!msg) {
                reject(new Error(`invalid URL: ${redactUrl(url)}`));
                return;
            }
            msg.request_headers.append('Accept', 'application/json');
            this._session.send_and_read_async(
                msg,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (session, res) => {
                    try {
                        const bytes = session.send_and_read_finish(res);
                        const status = msg.get_status();
                        if (status < 200 || status >= 300) {
                            reject(new Error(`HTTP ${status} from ${redactUrl(url)}`));
                            return;
                        }
                        const text = new TextDecoder('utf-8').decode(bytes.get_data());
                        resolve(JSON.parse(text));
                    } catch (e) {
                        reject(cancellable.is_cancelled() ? new CancelledError() : e);
                    }
                }
            );
        });
    }

    async _refresh(reason) {
        if (!this._settings || !this._session)
            return;
        const wallets = this._getWallets();
        if (wallets.length === 0) {
            this._portfolio = null;
            this._renderAll();
            return;
        }

        this._cancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        this._fetching = true;

        const pactBase = (this._settings.get_string('pact-api-url') || 'https://app.pact.fi/api/v1')
            .replace(/\/+$/, '');
        const algodBase = (this._settings.get_string('algod-url') || 'https://mainnet-api.algonode.cloud')
            .replace(/\/+$/, '');

        try {
            const portfolio = await loadPortfolio({
                fetchJson: url => this._fetchJson(url, cancellable),
                wallets,
                pactBase,
                algodBase,
                now: Math.floor(Date.now() / 1000),
            });
            if (cancellable.is_cancelled() || !this._settings)
                return;

            this._portfolio = portfolio;
            this._lastUpdatedAt = GLib.get_monotonic_time() / 1_000_000;
            this._lastUpdatedLabel = timeNow();
            this._lastError = '';
            this._stale = false;
            // Counts only: amounts never go to the journal.
            console.debug(
                `[pact-pools] refreshed (${reason}): ${portfolio.positions.length} positions` +
                `${portfolio.partial ? ' (partial)' : ''}`
            );
        } catch (err) {
            if (cancellable.is_cancelled() || !this._settings)
                return;
            this._stale = true;
            this._lastError = err?.message || String(err);
            console.warn(`[pact-pools] refresh failed (${reason}): ${this._lastError}`);
        } finally {
            if (this._cancellable === cancellable) {
                this._cancellable = null;
                this._fetching = false;
            }
            if (this._settings)
                this._renderAll();
        }
    }

    _renderAll() {
        this._renderPanel();
        this._renderMenu();
    }

    _renderPanel() {
        if (!this._settings)
            return;

        const wallets = this._getWallets();
        const actorBox = this._titleLabel.get_parent();
        const privacyMode = this._settings.get_boolean('privacy-mode');

        if (privacyMode) {
            this._titleLabel.set_text('pact.fi');
            this._valueLabel.set_text('');
            this._valueLabel.hide();
            this._aprLabel.set_text('');
            this._aprLabel.hide();
            if (this._stale)
                actorBox?.add_style_class_name('pact-stale');
            else
                actorBox?.remove_style_class_name('pact-stale');
            return;
        }

        if (wallets.length === 0) {
            this._titleLabel.set_text('Pact:');
            this._valueLabel.set_text('Set wallet');
            this._valueLabel.show();
            this._aprLabel.set_text('');
            this._aprLabel.hide();
            actorBox?.remove_style_class_name('pact-stale');
            return;
        }

        if (!this._portfolio) {
            this._titleLabel.set_text('Pact');
            this._valueLabel.set_text(this._lastError ? 'Error' : '…');
            this._valueLabel.show();
            this._aprLabel.set_text('');
            this._aprLabel.hide();
            if (this._stale)
                actorBox?.add_style_class_name('pact-stale');
            else
                actorBox?.remove_style_class_name('pact-stale');
            return;
        }

        const pinnedTarget = this._settings.get_string('pinned-target');
        const compactUsd = this._settings.get_boolean('compact-panel-usd');
        const showApr = this._settings.get_boolean('show-apr-in-panel');
        const panel = resolvePanelDisplay(this._portfolio, pinnedTarget, {
            compactUsd,
            showApr,
            privacyMode,
        });

        this._titleLabel.set_text(panel.title);
        if (panel.valueText) {
            this._valueLabel.set_text(panel.valueText);
            this._valueLabel.show();
        } else {
            this._valueLabel.set_text('');
            this._valueLabel.hide();
        }
        if (panel.aprText) {
            this._aprLabel.set_text(panel.aprText);
            this._aprLabel.show();
        } else {
            this._aprLabel.set_text('');
            this._aprLabel.hide();
        }

        if (this._stale)
            actorBox?.add_style_class_name('pact-stale');
        else
            actorBox?.remove_style_class_name('pact-stale');
    }

    _renderMenu() {
        if (!this._settings)
            return;
        const menu = this._button.menu;
        menu.removeAll();

        const wallets = this._getWallets();
        if (wallets.length === 0) {
            const empty = new PopupMenu.PopupMenuItem(
                'Add your Algorand address in Preferences to track Pact.fi pools.',
                {reactive: false}
            );
            empty.label.add_style_class_name('pact-empty-label');
            menu.addMenuItem(empty);
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction('Open Preferences', () => this.openPreferences());
            return;
        }

        const pinnedTarget = this._settings.get_string('pinned-target') || 'total';
        const resolved = this._portfolio
            ? resolvePanelDisplay(this._portfolio, pinnedTarget).resolvedTarget
            : 'total';

        if (!this._portfolio) {
            const loading = new PopupMenu.PopupMenuItem(
                this._lastError ? `Fetch failed: ${this._lastError}` : 'Loading Pact pools…',
                {reactive: false}
            );
            loading.label.add_style_class_name('pact-status-label');
            menu.addMenuItem(loading);
        } else {
            // Hint header
            const hintText = this._portfolio.partial
                ? 'Click a pool or farm to pin it in the top bar · partial total'
                : 'Click a pool or farm to pin it in the top bar';
            const hint = new PopupMenu.PopupMenuItem(hintText, {reactive: false});
            hint.label.add_style_class_name('pact-menu-section-hint');
            menu.addMenuItem(hint);

            // Total portfolio row (clickable to pin 'total')
            menu.addMenuItem(this._buildTotalRow(resolved === 'total'));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            if (this._portfolio.positions.length === 0) {
                const none = new PopupMenu.PopupMenuItem(
                    'No Pact.fi positions found for configured wallet(s).',
                    {reactive: false}
                );
                none.label.add_style_class_name('pact-empty-label');
                menu.addMenuItem(none);
            } else {
                const sections = POSITION_KINDS
                    .map(kind => this._portfolio.positions.filter(pos => pos.kind === kind))
                    .filter(rows => rows.length > 0);
                sections.forEach((rows, index) => {
                    if (index > 0)
                        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                    for (const pos of rows)
                        menu.addMenuItem(this._buildPoolRow(pos, resolved === pos.poolId));
                });
            }
            if (this._portfolio.smallWalletUsd > 0) {
                const small = new PopupMenu.PopupMenuItem(
                    `Smaller wallet holdings · ${formatUsd(this._portfolio.smallWalletUsd)}`,
                    {reactive: false}
                );
                small.label.add_style_class_name('pact-status-label');
                menu.addMenuItem(small);
            }
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Status line
        const statusParts = [];
        if (this._lastUpdatedLabel)
            statusParts.push(`Updated ${this._lastUpdatedLabel}`);
        if (this._portfolio) {
            const n = this._portfolio.poolCount;
            statusParts.push(`${n} pool${n === 1 ? '' : 's'}`);
        }
        if (wallets.length > 1)
            statusParts.push(`${wallets.length} wallets`);
        if (this._stale && this._lastError)
            statusParts.push('stale');

        if (statusParts.length > 0) {
            const statusItem = new PopupMenu.PopupMenuItem(statusParts.join(' · '), {
                reactive: false,
            });
            statusItem.label.add_style_class_name('pact-status-label');
            menu.addMenuItem(statusItem);
        }

        const privacySwitch = new PopupMenu.PopupSwitchMenuItem(
            'Hide amounts in top bar',
            this._settings.get_boolean('privacy-mode')
        );
        privacySwitch.connect('toggled', (_item, state) => {
            this._settings?.set_boolean('privacy-mode', state);
        });
        menu.addMenuItem(privacySwitch);

        menu.addAction('Refresh now', () => this._refresh('manual'));
        menu.addAction('Preferences', () => this.openPreferences());
    }

    _buildTotalRow(isPinned) {
        const item = new PopupMenu.PopupBaseMenuItem({activate: true});
        const row = new St.BoxLayout({
            style_class: 'pact-row-box',
            x_expand: true,
        });

        const dot = new St.Label({
            text: isPinned ? '●' : '○',
            style_class: isPinned ? 'pact-pin-dot' : 'pact-pin-dot pact-pin-dot-inactive',
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(dot);

        const vbox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'pact-pool-vbox',
            x_expand: true,
        });

        const header = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        header.add_child(new St.Label({
            text: 'Total Portfolio',
            style_class: 'pact-pool-pair',
            x_expand: true,
        }));
        header.add_child(new St.Label({
            text: formatUsd(this._portfolio.totalUsd),
            style_class: 'pact-pool-usd',
        }));
        vbox.add_child(header);

        // The APR is earned on the liquidity and farm positions only, so the line names that amount.
        const totals = this._portfolio.totals;
        const apr = formatPct(this._portfolio.weightedApr);
        if (apr) {
            vbox.add_child(new St.Label({
                text: `${apr} APR on ${formatUsd(totals.liquidity + totals.farms)} in pools and farms`,
                style_class: 'pact-pool-sub',
            }));
        }
        const parts = [
            `Wallet ${formatUsd(totals.wallet)}`,
            `Liquidity ${formatUsd(totals.liquidity)}`,
            `Farms ${formatUsd(totals.farms)}`,
        ];
        if (totals.rewards > 0)
            parts.push(`Rewards ${formatUsd(totals.rewards)}`);
        vbox.add_child(new St.Label({
            text: parts.join(' · '),
            style_class: 'pact-pool-sub',
        }));
        if (this._portfolio.unpricedCount > 0) {
            vbox.add_child(new St.Label({
                text: `${this._portfolio.unpricedCount} holdings unpriced`,
                style_class: 'pact-pool-sub',
            }));
        }

        row.add_child(vbox);
        item.add_child(row);
        item.connect('activate', () => this._setPinnedTarget('total'));
        return item;
    }

    // Liquidity and farm rows pin their pool or farm; wallet rows are informational only.
    _buildPoolRow(pos, isPinned) {
        const pinnable = pos.kind !== 'wallet';
        const item = new PopupMenu.PopupBaseMenuItem({activate: pinnable});
        const row = new St.BoxLayout({
            style_class: 'pact-row-box',
            x_expand: true,
        });

        // Wallet rows keep the dot's width, so every row lines up, but show no pin.
        const dot = new St.Label({
            text: pinnable ? (isPinned ? '●' : '○') : '',
            style_class: isPinned ? 'pact-pin-dot' : 'pact-pin-dot pact-pin-dot-inactive',
            y_align: Clutter.ActorAlign.START,
        });
        row.add_child(dot);

        const vbox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'pact-pool-vbox',
            x_expand: true,
        });

        // Top line: pair + protocol/fee + USD + APR
        const header = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        const metaParts = [pos.protocolShort, pos.feeLabel].filter(Boolean);
        const leftBox = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        leftBox.add_child(new St.Label({
            text: pos.pairLabel,
            style_class: 'pact-pool-pair',
        }));
        if (metaParts.length > 0) {
            leftBox.add_child(new St.Label({
                text: metaParts.join(' · '),
                style_class: 'pact-pool-meta',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        header.add_child(leftBox);

        header.add_child(new St.Label({
            text: formatUsd(pos.usdValue),
            style_class: 'pact-pool-usd',
        }));
        const aprStr = formatPct(pos.aprFraction);
        if (aprStr) {
            header.add_child(new St.Label({
                text: aprStr,
                style_class: 'pact-pool-apr',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        vbox.add_child(header);

        // Composition line: exact Token A + Token B amounts
        // Pair composition for liquidity rows; a single token amount for farm stakes and wallet holdings.
        const compText = pos.kind === 'liquidity'
            ? `${formatTokenAmount(pos.amountA)} ${pos.symbolA}  +  ` +
              `${formatTokenAmount(pos.amountB)} ${pos.symbolB}`
            : `${formatTokenAmount(pos.amountA)} ${pos.symbolA}`;
        vbox.add_child(new St.Label({
            text: compText,
            style_class: 'pact-pool-comp',
        }));

        if (pos.rewards?.length > 0) {
            vbox.add_child(new St.Label({
                text: formatFarmRewards(pos.rewards),
                style_class: 'pact-pool-sub',
            }));
        }

        // Pool share / TVL / staked metadata line (liquidity only)
        if (pos.kind === 'liquidity') {
            const sharePct = (pos.share * 100) >= 0.01
                ? `${(pos.share * 100).toFixed(2)}% of pool`
                : `${(pos.share * 100).toFixed(4)}% of pool`;
            const subParts = [sharePct, `TVL ${formatUsd(pos.tvlUsd, {compact: true})}`];
            if (pos.inRange !== undefined)
                subParts.push(pos.inRange ? 'in range' : 'out of range');
            if (pos.hasStakedLp)
                subParts.push(pos.stakedFraction >= 0.999 ? 'staked in farm' : 'incl. farm stake');
            vbox.add_child(new St.Label({
                text: subParts.join(' · '),
                style_class: 'pact-pool-sub',
            }));
        }

        row.add_child(vbox);

        if (pos.url) {
            // External link button to open the pool or farm on app.pact.fi without changing the pinned target
            const openBtn = new St.Button({
                style_class: 'pact-open-btn',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
                // Shipped with the extension: icon themes do not agree on a name for this icon.
                child: new St.Icon({
                    gicon: Gio.FileIcon.new(this.dir.get_child('icons/pact-external-link-symbolic.svg')),
                    icon_size: 14,
                }),
            });
            openBtn.connect('clicked', () => {
                try {
                    Gio.AppInfo.launch_default_for_uri(pos.url, null);
                } catch (e) {
                    console.warn(`[pact-pools] failed to open ${pos.url}: ${e.message}`);
                }
                this._button?.menu.close();
            });
            row.add_child(openBtn);
        }

        item.add_child(row);
        if (pinnable)
            item.connect('activate', () => this._setPinnedTarget(pos.poolId));
        return item;
    }
}
