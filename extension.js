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
    disguisePortfolio,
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
    trackClaimable,
    trackRangeChanges,
    trackRangeEdges,
    walletSetId,
} from './lib/pact.js';
import {TOKEN_LOGO_IDS} from './lib/tokenLogos.js';

const NETWORK_SETTLE_S = 5;
const MENU_STALE_REFRESH_S = 60;
const USER_AGENT = 'gnome-pact-pools/1.0';
const N_ = text => text;
const LOGO_SIZE = 18;
const PACT_APP_URL = 'https://app.pact.fi/';
// How long the drawings take to appear when the menu opens, and one beat of the title's pulse.
const REVEAL_MS = 450;
const PULSE_MS = 700;
// Colours of the parts of the total: in the ring, in its legend and on the section headers.
const PART_COLORS = {wallet: '#62a0ea', liquidity: '#5bc8af', farms: '#c061cb', rewards: '#ffa348'};
// The part of the total that each section of the menu lists.
const SECTION_PARTS = {liquidity: 'liquidity', farm: 'farms', wallet: 'wallet'};
const PART_TITLES = {wallet: N_('Wallet'), liquidity: N_('Liquidity'), farms: N_('Farms'), rewards: N_('Rewards')};
// Colours drawn on a dark and on a light menu; the warning matches the stylesheet's warning text for each.
const DRAWN_COLORS = {
    dark: {good: '#57e389', warning: '#f5c211', loss: '#ff7b63'},
    light: {good: '#26a269', warning: '#9c6e03', loss: '#c01c28'},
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
    const light = hasLightBackground(actor);
    // Changing a class restyles the actor: only do it when the answer changed, or it would never settle.
    if (light === actor.has_style_class_name('pact-light'))
        return;
    if (light)
        actor.add_style_class_name('pact-light');
    else
        actor.remove_style_class_name('pact-light');
}

// A number to multiply every amount by for a screenshot: between a fifth and five times, and never close
// to 1, where the scaled figures would still be about the real ones.
function disguiseFactor() {
    const factor = 5 ** (Math.random() * 2 - 1);
    return factor > 0.7 && factor < 1.4 ? disguiseFactor() : factor;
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
        const foreground = () => cr.setSourceRGBA(text.red / 255, text.green / 255, text.blue / 255, 1);
        draw(cr, width, height, track, colors, foreground);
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
        this._nearEdgeByPool = new Map();
        this._claimable = {};
        // Above 0 while the menu shows scaled amounts: what every amount is multiplied by. Kept in memory
        // only, so a restart always shows the real figures again.
        this._disguise = 0;
        // The drawings of the open menu, how far they are drawn (0 to 1), and where each range dot stood the
        // last time the menu was shown, so it can slide from there.
        this._revealAreas = [];
        this._reveal = 1;
        this._revealTimeline = null;
        this._markerTargets = new Map();
        this._markersShown = new Map();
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
            this._playReveal();
            const age = GLib.get_monotonic_time() / 1_000_000 - this._lastUpdatedAt;
            if (!this._fetching && this._getWallets().length > 0 && age >= MENU_STALE_REFRESH_S)
                this._refresh('menu');
        });

        // A middle click opens Pact's app, on the pinned pool or farm if there is one, instead of the menu.
        this._button.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_MIDDLE)
                return Clutter.EVENT_PROPAGATE;
            const pinned = this._settings.get_string('pinned-target');
            this._openUri(this._portfolio?.positions.find(pos => pos.poolId === pinned)?.url ?? PACT_APP_URL);
            return Clutter.EVENT_STOP;
        });

        Main.panel.addToStatusArea(this.uuid, this._button, 1, 'right');

        // The shell can switch between light and dark while the extension runs: follow it at once. Both
        // actors are destroyed with the button, and their handlers with them.
        for (const actor of [this._titleLabel.get_parent(), this._button.menu.box])
            actor.connect('style-changed', () => markBackground(actor));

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
        this._nearEdgeByPool = null;
        this._claimable = null;
        this._revealTimeline?.stop();
        this._revealTimeline = null;
        this._revealAreas = null;
        this._markerTargets = null;
        this._markersShown = null;
    }

    _connectSettings() {
        const onDisplayChange = () => this._renderAll();
        const onDataChange = () => {
            this._portfolio = null;
            this._rangeByPool.clear();
            this._nearEdgeByPool.clear();
            this._claimable = {};
            this._lastError = '';
            this._renderAll();
            if (this._getWallets().length > 0)
                this._refresh('settings');
        };
        const onIntervalChange = () => this._resetTimer();

        for (const key of ['pinned-target', 'show-apr-in-panel', 'compact-panel-usd', 'privacy-mode', 'wallet-row-min-usd', 'show-token-logos', 'value-history']) {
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
        // The same wallets and services, read again with or without the deposit records.
        this._settingsIds.push(
            this._settings.connect('changed::fees-from-pact', () => this._refresh('settings'))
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
                feesFromPact: this._settings.get_boolean('fees-from-pact'),
            });
            if (cancellable.is_cancelled() || !this._settings)
                return;

            this._portfolio = portfolio;
            // With part of the data missing, a position can look out of range only because a read failed.
            const leftRange = portfolio.partial ? [] : trackRangeChanges(this._rangeByPool, portfolio);
            if (leftRange.length > 0)
                this._pulseTitle();
            if (leftRange.length > 0 && this._settings.get_boolean('notify-out-of-range')) {
                Main.notify(
                    fill(_('Pact: {pools} out of range'), {pools: leftRange.join(', ')}),
                    _('The position has stopped earning trading fees until the price returns to its range.')
                );
            }
            const edgePercent = this._settings.get_double('range-edge-alert-percent');
            const nearEdge = portfolio.partial ? [] : trackRangeEdges(this._nearEdgeByPool, portfolio, edgePercent / 100);
            if (nearEdge.length > 0) {
                Main.notify(
                    fill(_('Pact: {pools} close to the edge of its range'), {
                        pools: nearEdge.map(position => position.pairLabel).join(', '),
                    }),
                    fill(_('A price move of {percent}% or less would take the position out of range, where it stops earning.'), {
                        percent: edgePercent,
                    })
                );
            }
            const claimUsd = this._settings.get_int('claim-reminder-usd');
            if (!portfolio.partial && trackClaimable(this._claimable, portfolio, claimUsd)) {
                // The text names the amount set in the preferences, not what the wallets hold.
                Main.notify(
                    _('Pact: rewards to claim'),
                    fill(_('Your farm rewards are now worth more than {amount}.'), {amount: formatUsd(claimUsd)})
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

    // Draws the ring in, and slides the range dots from where they last stood. With the
    // system's animations off everything is simply shown.
    _playReveal() {
        this._revealTimeline?.stop();
        if (!St.Settings.get().enable_animations) {
            this._finishReveal();
            return;
        }
        this._reveal = 0;
        const timeline = new Clutter.Timeline({actor: this._button.menu.actor, duration: REVEAL_MS});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_CUBIC);
        timeline.connect('new-frame', () => {
            this._reveal = timeline.get_progress();
            for (const area of this._revealAreas)
                area.queue_repaint();
        });
        // Also runs when the timeline is cut short, by a second opening or by disable().
        timeline.connect('stopped', () => {
            this._revealTimeline = null;
            if (this._revealAreas)
                this._finishReveal();
        });
        this._revealTimeline = timeline;
        timeline.start();
    }

    _finishReveal() {
        this._reveal = 1;
        for (const [poolId, marker] of this._markerTargets)
            this._markersShown.set(poolId, marker);
        for (const area of this._revealAreas)
            area.queue_repaint();
    }

    // Three slow beats on the top bar title when a position has just left its range. It then stays amber
    // without moving: a title that pulsed for hours would redraw the panel all that time.
    _pulseTitle() {
        if (!St.Settings.get().enable_animations)
            return;
        this._titleLabel.ease({
            opacity: 90,
            duration: PULSE_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeatCount: 5,
            autoReverse: true,
            onStopped: () => this._titleLabel?.set_opacity(255),
        });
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

    // The portfolio the panel and the menu draw: the real one, or its amounts scaled for a screenshot.
    get _drawn() {
        return this._portfolio && this._disguise > 0
            ? disguisePortfolio(this._portfolio, this._disguise)
            : this._portfolio;
    }

    // Opens a page of Pact's app in the default browser.
    _openUri(uri) {
        try {
            Gio.AppInfo.launch_default_for_uri(uri, null);
        } catch (e) {
            console.warn(`[pact-pools] failed to open ${uri}: ${e.message}`);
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
        if (this._drawn?.positions.some(pos => pos.inRange === false))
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

        if (!this._drawn) {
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
        const panel = resolvePanelDisplay(this._drawn, pinnedTarget, {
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
        this._revealAreas = [];
        this._markerTargets.clear();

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
        const resolved = this._drawn
            ? resolvePanelDisplay(this._drawn, pinnedTarget).resolvedTarget
            : 'total';

        if (!this._drawn) {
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
            const hintText = this._drawn.partial
                ? _('Click a pool or farm to pin it in the top bar · partial total')
                : _('Click a pool or farm to pin it in the top bar');
            const hint = new PopupMenu.PopupMenuItem(hintText, {reactive: false});
            hint.label.add_style_class_name('pact-menu-section-hint');
            menu.addMenuItem(hint);

            // Total portfolio row (clickable to pin 'total')
            menu.addMenuItem(this._buildTotalRow(resolved === 'total'));

            if (this._drawn.positions.length === 0) {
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
                const ofKind = this._drawn.positions.filter(pos => pos.kind === kind);
                if (ofKind.length === 0)
                    continue;
                const sectionHeader = new PopupMenu.PopupSeparatorMenuItem(_(title));
                sectionHeader.insert_child_below(new St.Widget({
                    style_class: 'pact-legend-dot',
                    style: `background-color: ${PART_COLORS[SECTION_PARTS[kind]]};`,
                    y_align: Clutter.ActorAlign.CENTER,
                }), sectionHeader.label);
                menu.addMenuItem(sectionHeader);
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
        if (this._drawn) {
            const count = this._drawn.poolCount;
            statusParts.push(fill(ngettext('{count} pool', '{count} pools', count), {count}));
        }
        if (this._drawn?.unpricedCount > 0) {
            statusParts.push(fill(
                ngettext('{count} holding unpriced', '{count} holdings unpriced', this._drawn.unpricedCount),
                {count: this._drawn.unpricedCount}
            ));
        }
        if (wallets.length > 1)
            statusParts.push(fill(ngettext('{count} wallet', '{count} wallets', wallets.length), {count: wallets.length}));
        if (this._stale && this._lastError)
            statusParts.push(_('stale'));
        if (this._disguise > 0)
            statusParts.push(_('amounts scaled, not real'));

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

        // For a screenshot to share: every amount is multiplied by a number drawn now and never shown.
        const disguiseSwitch = new PopupMenu.PopupSwitchMenuItem(_('Scale amounts for a screenshot'), this._disguise > 0);
        disguiseSwitch.connect('toggled', (_item, state) => {
            this._disguise = state ? disguiseFactor() : 0;
            this._renderAll();
        });
        menu.addMenuItem(disguiseSwitch);

        menu.addAction(_('Refresh now'), () => this._refresh('manual'));
        menu.addAction(_('Preferences'), () => this.openPreferences());
        // Rebuilt while open and at rest (a refresh came in): the dots are seen where they now stand.
        if (menu.isOpen && !this._revealTimeline)
            this._finishReveal();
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
            text: formatUsd(this._drawn.totalUsd),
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
        // The history holds real totals: the change is worked out on them, then scaled like the rest.
        if (change && this._disguise > 0)
            change.usd *= this._disguise;
        if (change) {
            header.add_child(new St.Label({
                text: formatChange(change, _),
                style_class: change.usd < 0 ? 'pact-chip pact-chip-loss' : 'pact-chip pact-chip-gain',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        vbox.add_child(header);

        const totals = this._drawn.totals;
        const shares = portfolioShares(totals);
        if (shares.length > 0) {
            // The parts of the total: a ring, and beside it one line per part with its amount and share.
            const parts = new St.BoxLayout({style_class: 'pact-parts', x_expand: true});
            const ring = drawnBar('pact-parts-ring', (cr, width, height) => {
                const thickness = 9;
                const radius = (Math.min(width, height) - thickness) / 2;
                // With one part the ring is whole; otherwise a small gap separates the parts.
                const gap = shares.length > 1 ? 0.07 : 0;
                cr.setLineWidth(thickness);
                // Drawn clockwise from the top, as far as the opening of the menu has got.
                const limit = -Math.PI / 2 + this._reveal * 2 * Math.PI;
                let from = -Math.PI / 2;
                for (const part of shares) {
                    const sweep = part.share * 2 * Math.PI;
                    const start = from + gap / 2;
                    const end = Math.min(limit, from + Math.max(gap / 2 + 0.01, sweep - gap / 2));
                    if (end > start) {
                        setColor(cr, PART_COLORS[part.key]);
                        cr.arc(width / 2, height / 2, radius, start, end);
                        cr.stroke();
                    }
                    from += sweep;
                }
            }, {expand: false});
            this._revealAreas.push(ring);
            // What the pools and farms earn in a day goes in the middle of the ring; under a cent it would
            // read as "$0.00", so the ring stays empty.
            const daily = dailyEarningsUsd(this._drawn);
            const ringBox = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
            ringBox.add_child(ring);
            if (daily >= 0.01) {
                const centre = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true,
                    y_expand: true,
                });
                centre.add_child(new St.Label({
                    // From a thousand dollars the full figure would not fit inside the ring.
                    text: formatUsd(daily, {cents: true, compact: daily >= 1000}),
                    style_class: 'pact-ring-value',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                centre.add_child(new St.Label({
                    text: _('a day'),
                    style_class: 'pact-ring-label',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                ringBox.add_child(centre);
            }
            parts.add_child(ringBox);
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
                    text: formatPct(part.share, part.share < 0.1 ? 1 : 0),
                    style_class: 'pact-legend-share',
                }));
                legend.add_child(entry);
            }
            parts.add_child(legend);
            vbox.add_child(parts);
        }

        // The APR is earned on the liquidity and farm positions only, so the line says so.
        const apr = formatPct(this._drawn.weightedApr);
        if (apr) {
            vbox.add_child(new St.Label({
                text: fill(_('{apr} APR on pools and farms'), {apr}),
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
        row.add_child(vbox);

        // Logos get a column of their own, so every line of the row starts under the name. They ship with the
        // extension, for the tokens behind most of Pact's liquidity.
        const logoIds = this._settings.get_boolean('show-token-logos')
            ? pos.logoAssetIds.filter(id => TOKEN_LOGO_IDS.has(id))
            : [];
        if (logoIds.length > 0) {
            const logos = new St.BoxLayout({style_class: 'pact-logos', y_align: Clutter.ActorAlign.START});
            for (const assetId of logoIds) {
                logos.add_child(new St.Icon({
                    gicon: Gio.FileIcon.new(this.dir.get_child(`icons/tokens/${assetId}.png`)),
                    icon_size: LOGO_SIZE,
                }));
            }
            row.insert_child_below(logos, vbox);
        }

        // Every value ends at the row's right edge, so the amounts read as one column.
        const amountText = `${formatTokenAmount(pos.amountA)} ${pos.symbolA}`;
        const header = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
        // A wallet holding is one line: its amount and its value.
        header.add_child(new St.Label({
            text: pos.kind === 'wallet' ? amountText : pos.pairLabel,
            style_class: 'pact-pool-pair',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const metaParts = [pos.protocolShort && _(pos.protocolShort), pos.feeLabel].filter(Boolean);
        if (metaParts.length > 0) {
            header.add_child(new St.Label({
                text: metaParts.join(' · '),
                style_class: 'pact-chip',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        if (pos.url) {
            // Opens the pool or farm on app.pact.fi without changing the pinned target.
            const openBtn = new St.Button({
                style_class: 'pact-open-btn',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
                // Shipped with the extension: icon themes do not agree on a name for this icon.
                child: new St.Icon({
                    gicon: Gio.FileIcon.new(this.dir.get_child('icons/pact-external-link-symbolic.svg')),
                    icon_size: 12,
                }),
            });
            openBtn.connect('clicked', () => {
                this._openUri(pos.url);
                this._button?.menu.close();
            });
            header.add_child(openBtn);
        }
        header.add_child(new St.Widget({x_expand: true}));
        // An old farm row only carries rewards: its stake is valued with the pool.
        if (pos.usdValue > 0) {
            header.add_child(new St.Label({
                text: formatUsd(pos.usdValue),
                style_class: 'pact-pool-usd',
            }));
        }
        vbox.add_child(header);

        // Second line of a pool or farm: what the position holds, and at the right what it earns.
        if (pos.kind !== 'wallet') {
            const holdings = pos.kind === 'liquidity'
                ? `${amountText}  +  ${formatTokenAmount(pos.amountB)} ${pos.symbolB}`
                : amountText;
            const aprStr = formatPct(pos.aprFraction);
            const earning = aprStr
                ? new St.Label({text: fill(_('{apr} APR'), {apr: aprStr}), style_class: 'pact-pool-sub'})
                : pos.inRange === false
                    ? new St.Label({text: _('Not earning'), style_class: 'pact-pool-sub pact-warning'})
                    : null;
            const held = pos.amountA > 0 || pos.amountB > 0;
            if (held || earning) {
                const second = new St.BoxLayout({style_class: 'pact-pool-header', x_expand: true});
                second.add_child(new St.Label({
                    text: held ? holdings : '',
                    style_class: 'pact-pool-comp',
                    x_expand: true,
                }));
                if (earning)
                    second.add_child(earning);
                vbox.add_child(second);
            }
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
            // With a gap in the liquidity the two prices do not bound one range, so there is no bar to draw.
            const marker = pos.rangeUnbroken
                ? rangeBarMarker({low: pos.priceLow, high: pos.priceHigh, now: pos.priceNow})
                : null;
            if (marker !== null) {
                this._markerTargets.set(pos.poolId, marker);
                const bar = drawnBar('pact-range-bar', (cr, width, height, track, colors, foreground) => {
                    const from = this._markersShown.get(pos.poolId) ?? marker;
                    const shown = from + (marker - from) * this._reveal;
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
                    cr.arc(shown * width, height / 2, height / 2 - 1, 0, 2 * Math.PI);
                    foreground();
                    cr.fillPreserve();
                    cr.setLineWidth(2);
                    setColor(cr, color);
                    cr.stroke();
                });
                this._revealAreas.push(bar);
                vbox.add_child(bar);
            }
        }

        if (pos.rewards?.length > 0) {
            vbox.add_child(new St.Label({
                text: formatFarmRewards(pos.rewards, _),
                style_class: 'pact-pool-sub',
            }));
        }

        if (pos.feesUsd !== undefined) {
            // What the position has earned: since when, both tokens in the gain colour, and the dollar value
            // as a tag at the right edge, under the position's own value.
            const since = GLib.DateTime.new_from_unix_local(pos.feesSince);
            const fees = new St.BoxLayout({style_class: 'pact-fees', x_expand: true});
            fees.add_child(new St.Label({
                // The year only when it is not this one.
                text: fill(_('Fees since {date}'), {
                    date: since.format(since.get_year() === GLib.DateTime.new_now_local().get_year() ? '%e %b' : '%e %b %Y').trim(),
                }),
                style_class: 'pact-pool-sub',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            fees.add_child(new St.Label({
                text: `${formatTokenAmount(pos.feesA)} ${pos.symbolA}  +  ${formatTokenAmount(pos.feesB)} ${pos.symbolB}`,
                style_class: 'pact-fees-amounts',
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            }));
            fees.add_child(new St.Label({
                text: `+${formatUsd(pos.feesUsd, {cents: true})}`,
                style_class: 'pact-chip pact-chip-gain',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            vbox.add_child(fees);
        }

        // Pool share / TVL / staked metadata line (liquidity only)
        if (pos.kind === 'liquidity') {
            const poolParts = [`TVL ${formatUsd(pos.tvlUsd, {compact: true})}`];
            // Without a share while the amounts are scaled: with the TVL it would give the real value.
            if (pos.share !== null) {
                poolParts.unshift(fill(_('{share}% of pool'), {
                    share: (pos.share * 100).toFixed((pos.share * 100) >= 0.01 ? 2 : 4),
                }));
            }
            const subParts = [];
            if (pos.inRange !== undefined) {
                subParts.push(pos.inRange ? _('in range') : _('out of range'));
                const distance = pos.rangeUnbroken
                    ? rangeEdgeDistance({low: pos.priceLow, high: pos.priceHigh, now: pos.priceNow})
                    : null;
                // In range is read from the pool's active tick, the distance from prices: say it only when both agree.
                if (distance && pos.inRange === ['lower', 'upper'].includes(distance.side)) {
                    subParts.push(fill(_(RANGE_DISTANCE_TEXTS[distance.side]), {
                        distance: (distance.fraction * 100).toFixed(1),
                    }));
                }
            }
            if (pos.hasStakedLp)
                poolParts.push(pos.stakedFraction >= 0.999 ? _('staked in farm') : _('incl. farm stake'));
            // Out of range is what needs reading first; in range it follows the pool figures.
            const ordered = pos.inRange === false ? [...subParts, ...poolParts] : [...poolParts, ...subParts];
            vbox.add_child(new St.Label({
                text: ordered.join(' · '),
                style_class: pos.inRange === false ? 'pact-pool-sub pact-warning' : 'pact-pool-sub',
            }));
        }

        item.add_child(row);
        if (pinnable)
            item.connect('activate', () => this._setPinnedTarget(pos.poolId));
        return item;
    }
}
