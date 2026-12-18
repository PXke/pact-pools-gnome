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
import {Extension, gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {CancelledError, loadPortfolio} from './lib/loader.js';
import {
    changeSinceYesterday,
    dailyEarningsUsd,
    fill,
    foldSmallRows,
    formatChange,
    formatFarmRewards,
    formatPct,
    formatPrice,
    formatTokenAmount,
    formatUsd,
    isValidAlgorandAddress,
    portfolioShares,
    RANGE_BAR_BAND,
    rangeBarMarker,
    rangeEdgeDistance,
    recordTotal,
    redactUrl,
    resolvePanelDisplay,
    sparklinePoints,
    trackRangeChanges,
    walletSetId,
} from './lib/pact.js';
import {TOKEN_LOGO_IDS} from './lib/tokenLogos.js';

const NETWORK_SETTLE_S = 5;
const MENU_STALE_REFRESH_S = 60;
const USER_AGENT = 'gnome-pact-pools/1.0';
const N_ = text => text;
const LOGO_SIZE = 18;
// Colours of the parts of the total, in the bar under it and in its legend.
const PART_COLORS = {wallet: '#62a0ea', liquidity: '#5bc8af', farms: '#c061cb', rewards: '#ffa348'};
const PART_TITLES = {wallet: N_('Wallet'), liquidity: N_('Liquidity'), farms: N_('Farms'), rewards: N_('Rewards')};
// Colours drawn on a dark and on a light menu: the same ones as the stylesheet's text colours for each.
const DRAWN_COLORS = {
    dark: {good: '#57e389', warning: '#f5c211', loss: '#ff7b63'},
    light: {good: '#26a269', warning: '#c88800', loss: '#c01c28'},
};
// How far the price must fall (↓) or rise (↑) to leave its range or to come back into it, by the side
// rangeEdgeDistance reports.
const RANGE_DISTANCE_TEXTS = {
    lower: N_('↓ {distance}% to exit'),
    upper: N_('↑ {distance}% to exit'),
    below: N_('↑ {distance}% to re-enter'),
    above: N_('↓ {distance}% to re-enter'),
};

// A theme with dark text draws on a light background. The shell's light and dark styles cannot be told apart
// by stylesheet alone: Ubuntu keeps a dark panel over light menus.
function hasLightBackground(actor) {
    const text = actor.get_theme_node().get_foreground_color();
    return text.red + text.green + text.blue < 384;
}

// Marks the actor, so the stylesheet can pick text colours that read on its background.
function markBackground(actor) {
    if (hasLightBackground(actor))
        actor.add_style_class_name('pact-light');
    else
        actor.remove_style_class_name('pact-light');
}

function setColor(cr, hex, alpha = 1) {
    const [red, green, blue] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
    cr.setSourceRGBA(red, green, blue, alpha);
}

// A horizontal bar with round ends, from fraction `start` to fraction `end` of the width.
function roundedSpan(cr, width, height, start, end) {
    const radius = height / 2;
    const left = start * width + radius;
    const right = Math.max(left, end * width - radius);
    cr.newSubPath();
    cr.arc(left, radius, radius, Math.PI / 2, 3 * Math.PI / 2);
    cr.arc(right, radius, radius, 3 * Math.PI / 2, Math.PI / 2);
    cr.closePath();
}

function drawnBar(styleClass, draw, {expand = true} = {}) {
    const area = new St.DrawingArea({style_class: styleClass, x_expand: expand, y_align: Clutter.ActorAlign.CENTER});
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const text = area.get_theme_node().get_foreground_color();
        // The track takes the menu's text colour, so it shows on a light and on a dark menu.
        const track = () => cr.setSourceRGBA(text.red / 255, text.green / 255, text.blue / 255, 0.16);
        const colors = hasLightBackground(area) ? DRAWN_COLORS.light : DRAWN_COLORS.dark;
        draw(cr, width, height, track, colors);
        cr.$dispose();
    });
    return area;
}
// Order of the portfolio sections in the dropdown.
const POSITION_SECTIONS = [['liquidity', N_('Liquidity')], ['farm', N_('Farms')], ['wallet', N_('Wallet')]];

function timeNow() {
    return GLib.DateTime.new_now_local().format('%H:%M');
}

export default class PactPoolsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._session = new Soup.Session({timeout: 20, user_agent: USER_AGENT});
        this._cancellable = null;
        this._portfolio = null;
        this._rangeByPool = new Map();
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
        this._rangeByPool = null;
    }

    _connectSettings() {
        const onDisplayChange = () => this._renderAll();
        const onDataChange = () => {
            this._portfolio = null;
            this._rangeByPool.clear();
            this._lastError = '';
            this._renderAll();
            if (this._getWallets().length > 0)
                this._refresh('settings');
        };
        const onIntervalChange = () => this._resetTimer();

        for (const key of ['pinned-target', 'show-apr-in-panel', 'compact-panel-usd', 'privacy-mode', 'wallet-row-min-usd', 'show-token-logos']) {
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
            // With part of the data missing, a position can look out of range only because a read failed.
            const leftRange = portfolio.partial ? [] : trackRangeChanges(this._rangeByPool, portfolio);
            if (leftRange.length > 0 && this._settings.get_boolean('notify-out-of-range')) {
                Main.notify(
                    fill(_('Pact: {pools} out of range'), {pools: leftRange.join(', ')}),
                    _('The position has stopped earning trading fees until the price returns to its range.')
                );
            }
            // A partial total would make a false change tomorrow, so it is not recorded.
            if (!portfolio.partial)
                this._recordTotal(wallets, portfolio.totalUsd);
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

    _readHistory() {
        const [walletsId, samples] = this._settings.get_value('value-history').recursiveUnpack();
        return {walletsId, samples};
    }

    _recordTotal(wallets, totalUsd) {
        const before = this._readHistory();
        const after = recordTotal(before, {
            walletsId: walletSetId(wallets),
            now: Math.floor(Date.now() / 1000),
            totalUsd,
        });
        if (after.walletsId !== before.walletsId || after.samples.at(-1)[0] !== before.samples.at(-1)?.[0]) {
            this._settings.set_value(
                'value-history',
                new GLib.Variant('(sa(dd))', [after.walletsId, after.samples])
            );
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
        markBackground(actorBox);
        const privacyMode = this._settings.get_boolean('privacy-mode');
        if (this._portfolio?.positions.some(pos => pos.inRange === false))
            actorBox.add_style_class_name('pact-out-of-range');
        else
            actorBox.remove_style_class_name('pact-out-of-range');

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
            this._valueLabel.set_text(_('Set wallet'));
            this._valueLabel.show();
            this._aprLabel.set_text('');
            this._aprLabel.hide();
            actorBox?.remove_style_class_name('pact-stale');
            return;
        }

        if (!this._portfolio) {
            this._titleLabel.set_text('Pact');
            this._valueLabel.set_text(this._lastError ? _('Error') : '…');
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
        markBackground(menu.box);

        const wallets = this._getWallets();
        if (wallets.length === 0) {
            const empty = new PopupMenu.PopupMenuItem(
                _('Add your Algorand address in Preferences to track Pact.fi pools.'),
                {reactive: false}
            );
            empty.label.add_style_class_name('pact-empty-label');
            menu.addMenuItem(empty);
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(_('Open Preferences'), () => this.openPreferences());
            return;
        }

        const pinnedTarget = this._settings.get_string('pinned-target') || 'total';
        const resolved = this._portfolio
            ? resolvePanelDisplay(this._portfolio, pinnedTarget).resolvedTarget
            : 'total';

        if (!this._portfolio) {
            const loading = new PopupMenu.PopupMenuItem(
                this._lastError
                    ? fill(_('Fetch failed: {error}'), {error: this._lastError})
                    : _('Loading Pact pools…'),
                {reactive: false}
            );
            loading.label.add_style_class_name('pact-status-label');
            menu.addMenuItem(loading);
        } else {
            // Hint header
            const hintText = this._portfolio.partial
                ? _('Click a pool or farm to pin it in the top bar · partial total')
                : _('Click a pool or farm to pin it in the top bar');
            const hint = new PopupMenu.PopupMenuItem(hintText, {reactive: false});
            hint.label.add_style_class_name('pact-menu-section-hint');
            menu.addMenuItem(hint);

            // Total portfolio row (clickable to pin 'total')
            menu.addMenuItem(this._buildTotalRow(resolved === 'total'));

            if (this._portfolio.positions.length === 0) {
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                const none = new PopupMenu.PopupMenuItem(
                    _('No Pact.fi positions found for configured wallet(s).'),
                    {reactive: false}
                );
                none.label.add_style_class_name('pact-empty-label');
                menu.addMenuItem(none);
            }
            const minUsd = this._settings.get_int('wallet-row-min-usd');
            for (const [kind, title] of POSITION_SECTIONS) {
                const ofKind = this._portfolio.positions.filter(pos => pos.kind === kind);
                if (ofKind.length === 0)
                    continue;
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_(title)));
                const {rows, foldedCount, foldedUsd} = foldSmallRows(ofKind, minUsd);
                for (const pos of rows)
                    menu.addMenuItem(this._buildPoolRow(pos, resolved === pos.poolId));
                if (foldedCount > 0) {
                    const small = new PopupMenu.PopupMenuItem(
                        fill(
                            ngettext('{count} holding under {limit} · {value}', '{count} holdings under {limit} · {value}', foldedCount),
                            {count: foldedCount, limit: formatUsd(minUsd), value: formatUsd(foldedUsd)}
                        ),
                        {reactive: false}
                    );
                    small.label.add_style_class_name('pact-status-label');
                    menu.addMenuItem(small);
                }
            }
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Status line
        const statusParts = [];
        if (this._lastUpdatedLabel)
            statusParts.push(fill(_('Updated {time}'), {time: this._lastUpdatedLabel}));
        if (this._portfolio) {
            const count = this._portfolio.poolCount;
            statusParts.push(fill(ngettext('{count} pool', '{count} pools', count), {count}));
        }
        if (this._portfolio?.unpricedCount > 0) {
            statusParts.push(fill(
                ngettext('{count} holding unpriced', '{count} holdings unpriced', this._portfolio.unpricedCount),
                {count: this._portfolio.unpricedCount}
            ));
        }
        if (wallets.length > 1)
            statusParts.push(fill(ngettext('{count} wallet', '{count} wallets', wallets.length), {count: wallets.length}));
        if (this._stale && this._lastError)
            statusParts.push(_('stale'));

        if (statusParts.length > 0) {
            const statusItem = new PopupMenu.PopupMenuItem(statusParts.join(' · '), {
                reactive: false,
            });
            statusItem.label.add_style_class_name('pact-status-label');
            menu.addMenuItem(statusItem);
        }

        const privacySwitch = new PopupMenu.PopupSwitchMenuItem(
            _('Hide amounts in top bar'),
            this._settings.get_boolean('privacy-mode')
        );
        privacySwitch.connect('toggled', (_item, state) => {
            this._settings?.set_boolean('privacy-mode', state);
        });
        menu.addMenuItem(privacySwitch);

        menu.addAction(_('Refresh now'), () => this._refresh('manual'));
        menu.addAction(_('Preferences'), () => this.openPreferences());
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

        vbox.add_child(new St.Label({text: _('Total Portfolio'), style_class: 'pact-hero-label'}));

        const header = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        header.add_child(new St.Label({
            text: formatUsd(this._portfolio.totalUsd),
            style_class: 'pact-hero-value',
        }));

        // A partial total is missing a part, so comparing it with the history would show a false loss.
        const history = this._readHistory();
        const moment = {
            walletsId: walletSetId(this._getWallets()),
            now: Math.floor(Date.now() / 1000),
            totalUsd: this._portfolio.totalUsd,
        };
        const change = this._portfolio.partial ? null : changeSinceYesterday(history, moment);
        if (change) {
            header.add_child(new St.Label({
                text: formatChange(change, _),
                style_class: change.usd < 0 ? 'pact-chip pact-chip-loss' : 'pact-chip pact-chip-gain',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        const points = this._portfolio.partial ? null : sparklinePoints(history, moment);
        if (points) {
            header.add_child(new St.Widget({x_expand: true}));
            header.add_child(drawnBar('pact-sparkline', (cr, width, height, _track, colors) => {
                // 2 px kept free all around, so the line and its end dot are not cut.
                const at = point => [2 + point.x * (width - 4), 2 + (1 - point.y) * (height - 4)];
                setColor(cr, points.at(-1).y < points[0].y ? colors.loss : colors.good);
                cr.setLineWidth(1.5);
                cr.moveTo(...at(points[0]));
                for (const point of points.slice(1))
                    cr.lineTo(...at(point));
                cr.stroke();
                cr.arc(...at(points.at(-1)), 2, 0, 2 * Math.PI);
                cr.fill();
            }, {expand: false}));
        }
        vbox.add_child(header);

        const totals = this._portfolio.totals;
        const shares = portfolioShares(totals);
        if (shares.length > 0) {
            // The parts of the total: a ring, and beside it one line per part with its amount and share.
            const parts = new St.BoxLayout({style_class: 'pact-parts', x_expand: true});
            parts.add_child(drawnBar('pact-parts-ring', (cr, width, height) => {
                const thickness = 9;
                const radius = (Math.min(width, height) - thickness) / 2;
                // With one part the ring is whole; otherwise a small gap separates the parts.
                const gap = shares.length > 1 ? 0.07 : 0;
                cr.setLineWidth(thickness);
                let from = -Math.PI / 2;
                for (const part of shares) {
                    const sweep = part.share * 2 * Math.PI;
                    setColor(cr, PART_COLORS[part.key]);
                    cr.arc(width / 2, height / 2, radius, from + gap / 2, from + Math.max(gap / 2 + 0.01, sweep - gap / 2));
                    cr.stroke();
                    from += sweep;
                }
            }, {expand: false}));
            const legend = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'pact-legend',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            for (const part of shares) {
                const entry = new St.BoxLayout({style_class: 'pact-legend-entry', x_expand: true});
                entry.add_child(new St.Widget({
                    style_class: 'pact-legend-dot',
                    style: `background-color: ${PART_COLORS[part.key]};`,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                entry.add_child(new St.Label({text: _(PART_TITLES[part.key]), style_class: 'pact-legend-name', x_expand: true}));
                entry.add_child(new St.Label({text: formatUsd(part.usd), style_class: 'pact-legend-usd'}));
                entry.add_child(new St.Label({
                    text: `${(part.share * 100).toFixed(part.share < 0.1 ? 1 : 0)}%`,
                    style_class: 'pact-legend-share',
                }));
                legend.add_child(entry);
            }
            parts.add_child(legend);
            vbox.add_child(parts);
        }

        // The APR is earned on the liquidity and farm positions only, so the line says so.
        const apr = formatPct(this._portfolio.weightedApr);
        if (apr) {
            const daily = dailyEarningsUsd(this._portfolio);
            // Under a cent a day the estimate would read as "$0.00", so the line goes without it.
            const template = daily >= 0.01
                ? _('{apr} APR on pools and farms · ≈ {daily}/day')
                : _('{apr} APR on pools and farms');
            vbox.add_child(new St.Label({
                text: fill(template, {apr, daily: formatUsd(daily, {cents: true})}),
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
        // A row without a value of its own (rewards left in an old farm) has nothing to pin.
        const pinnable = pos.kind !== 'wallet' && pos.usdValue > 0;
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
        const metaParts = [pos.protocolShort && _(pos.protocolShort), pos.feeLabel].filter(Boolean);
        const leftBox = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        // Logos ship with the extension, for the tokens behind most of Pact's liquidity.
        const logoIds = this._settings.get_boolean('show-token-logos') ? pos.logoAssetIds : [];
        for (const assetId of logoIds.filter(id => TOKEN_LOGO_IDS.has(id))) {
            leftBox.add_child(new St.Icon({
                gicon: Gio.FileIcon.new(this.dir.get_child(`icons/tokens/${assetId}.png`)),
                icon_size: LOGO_SIZE,
                style_class: 'pact-logo',
            }));
        }
        leftBox.add_child(new St.Label({
            text: pos.pairLabel,
            style_class: 'pact-pool-pair',
        }));
        if (metaParts.length > 0) {
            leftBox.add_child(new St.Label({
                text: metaParts.join(' · '),
                style_class: 'pact-chip',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        header.add_child(leftBox);

        // An old farm row only carries rewards: its stake is valued with the pool.
        if (pos.usdValue > 0) {
            header.add_child(new St.Label({
                text: formatUsd(pos.usdValue),
                style_class: 'pact-pool-usd',
            }));
        }
        const aprStr = formatPct(pos.aprFraction);
        if (aprStr) {
            header.add_child(new St.Label({
                text: aprStr,
                style_class: 'pact-chip pact-chip-gain',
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
        if (pos.amountA > 0 || pos.amountB > 0) {
            vbox.add_child(new St.Label({
                text: compText,
                style_class: 'pact-pool-comp',
            }));
        }

        if (pos.priceLow !== undefined) {
            vbox.add_child(new St.Label({
                text: fill(_('{low} – {high} {quote}/{base} · now {now}'), {
                    low: formatPrice(pos.priceLow),
                    high: formatPrice(pos.priceHigh),
                    quote: pos.symbolB,
                    base: pos.symbolA,
                    now: formatPrice(pos.priceNow),
                }),
                style_class: 'pact-pool-sub',
            }));
            const marker = rangeBarMarker({low: pos.priceLow, high: pos.priceHigh, now: pos.priceNow});
            if (marker !== null) {
                vbox.add_child(drawnBar('pact-range-bar', (cr, width, height, track, colors) => {
                    const color = pos.inRange ? colors.good : colors.warning;
                    const bandHeight = height / 2;
                    cr.translate(0, (height - bandHeight) / 2);
                    roundedSpan(cr, width, bandHeight, 0, 1);
                    track();
                    cr.fill();
                    roundedSpan(cr, width, bandHeight, RANGE_BAR_BAND.start, RANGE_BAR_BAND.end);
                    setColor(cr, color, pos.inRange ? 0.75 : 0.4);
                    cr.fill();
                    cr.translate(0, -(height - bandHeight) / 2);
                    cr.arc(marker * width, height / 2, height / 2, 0, 2 * Math.PI);
                    setColor(cr, color);
                    cr.fill();
                }));
            }
        }

        if (pos.rewards?.length > 0) {
            vbox.add_child(new St.Label({
                text: formatFarmRewards(pos.rewards, _),
                style_class: 'pact-pool-sub',
            }));
        }

        // Pool share / TVL / staked metadata line (liquidity only)
        if (pos.kind === 'liquidity') {
            const sharePct = fill(_('{share}% of pool'), {
                share: (pos.share * 100).toFixed((pos.share * 100) >= 0.01 ? 2 : 4),
            });
            const subParts = [sharePct, `TVL ${formatUsd(pos.tvlUsd, {compact: true})}`];
            if (pos.inRange !== undefined) {
                subParts.push(pos.inRange ? _('in range') : _('out of range'));
                const distance = rangeEdgeDistance({low: pos.priceLow, high: pos.priceHigh, now: pos.priceNow});
                // In range is read from the pool's active tick, the distance from prices: say it only when both agree.
                if (distance && pos.inRange === ['lower', 'upper'].includes(distance.side)) {
                    subParts.push(fill(_(RANGE_DISTANCE_TEXTS[distance.side]), {
                        distance: (distance.fraction * 100).toFixed(1),
                    }));
                }
            }
            if (pos.hasStakedLp)
                subParts.push(pos.stakedFraction >= 0.999 ? _('staked in farm') : _('incl. farm stake'));
            vbox.add_child(new St.Label({
                text: subParts.join(' · '),
                style_class: pos.inRange === false ? 'pact-pool-sub pact-warning' : 'pact-pool-sub',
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
