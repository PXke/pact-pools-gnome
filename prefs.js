// Preferences dialog for Pact Pools Tracker (GTK4 + Libadwaita, GNOME 48–50).

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fill, parseWalletAddresses} from './lib/pact.js';

export default class PactPoolsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const _ = this.gettext.bind(this);
        const ngettext = this.ngettext.bind(this);
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: _('Pact Pools'),
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // --- Wallets group ---
        const walletGroup = new Adw.PreferencesGroup({
            title: _('Algorand Wallets (Read-Only)'),
            description: _('Enter one or more public Algorand MainNet addresses (one per line). Only public on-chain balances are read; private keys are never needed.'),
        });
        page.add(walletGroup);

        const textView = new Gtk.TextView({
            monospace: true,
            wrap_mode: Gtk.WrapMode.CHAR,
            top_margin: 8,
            bottom_margin: 8,
            left_margin: 8,
            right_margin: 8,
        });
        const currentWallets = settings.get_strv('wallet-addresses') || [];
        textView.buffer.set_text(currentWallets.join('\n'), -1);

        const scrolled = new Gtk.ScrolledWindow({
            min_content_height: 90,
            max_content_height: 180,
            hexpand: true,
            has_frame: true,
            child: textView,
        });

        const statusLabel = new Gtk.Label({
            xalign: 0,
            wrap: true,
            css_classes: ['dim-label', 'caption'],
            margin_top: 6,
        });

        const saveBtn = new Gtk.Button({
            label: _('Save Wallets'),
            halign: Gtk.Align.END,
            margin_top: 8,
            css_classes: ['suggested-action'],
        });

        const updateStatus = (text, isError = false) => {
            statusLabel.set_text(text);
            if (isError)
                statusLabel.add_css_class('error');
            else
                statusLabel.remove_css_class('error');
        };

        const validateAndSave = () => {
            const [start, end] = textView.buffer.get_bounds();
            const raw = textView.buffer.get_text(start, end, false);
            const {valid, invalid} = parseWalletAddresses(raw);
            const saved = fill(
                ngettext('Saved {count} address.', 'Saved {count} addresses.', valid.length),
                {count: valid.length}
            );
            if (invalid.length > 0) {
                // The text stays as typed, so a mistyped address can be corrected.
                const refused = fill(
                    ngettext(
                        '{count} address not saved: an Algorand address has 58 characters and a built-in checksum, so check for a typing mistake.',
                        '{count} addresses not saved: an Algorand address has 58 characters and a built-in checksum, so check for a typing mistake.',
                        invalid.length
                    ),
                    {count: invalid.length}
                );
                updateStatus(`${refused} ${saved}`, true);
            } else if (valid.length === 0) {
                updateStatus(_('Cleared saved wallets.'));
            } else {
                updateStatus(saved);
            }
            settings.set_strv('wallet-addresses', valid);
            if (invalid.length === 0)
                textView.buffer.set_text(valid.join('\n'), -1);
        };

        saveBtn.connect('clicked', validateAndSave);
        updateStatus(
            currentWallets.length > 0
                ? fill(
                    ngettext('{count} wallet address configured.', '{count} wallet addresses configured.', currentWallets.length),
                    {count: currentWallets.length}
                )
                : _('No wallets configured yet.')
        );

        const walletBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            margin_top: 8,
            margin_bottom: 8,
            margin_start: 12,
            margin_end: 12,
        });
        walletBox.append(scrolled);
        walletBox.append(statusLabel);
        walletBox.append(saveBtn);

        const walletRow = new Adw.PreferencesRow({
            activatable: false,
            selectable: false,
            child: walletBox,
        });
        walletGroup.add(walletRow);

        // --- Display group ---
        const displayGroup = new Adw.PreferencesGroup({
            title: _('Top Bar and Refresh'),
            description: _('Tip: click a pool or farm in the top-bar menu to pin it instead of the total portfolio.'),
        });
        page.add(displayGroup);

        const intervalRow = new Adw.SpinRow({
            title: _('Refresh interval (minutes)'),
            subtitle: _('How often to fetch balances, pool reserves and prices'),
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 60,
                step_increment: 1,
                page_increment: 5,
                value: settings.get_int('refresh-interval-minutes'),
            }),
        });
        settings.bind(
            'refresh-interval-minutes',
            intervalRow,
            'value',
            Gio.SettingsBindFlags.DEFAULT
        );
        displayGroup.add(intervalRow);

        const aprRow = new Adw.SwitchRow({
            title: _('Show APR in top bar'),
            subtitle: _('Display the APR of the pinned pool or farm, or the weighted APR of all of them, next to the USD value'),
        });
        settings.bind('show-apr-in-panel', aprRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(aprRow);

        const compactRow = new Adw.SwitchRow({
            title: _('Compact USD notation in top bar'),
            subtitle: _('Format large totals as $4.28k instead of $4,280.12'),
        });
        settings.bind('compact-panel-usd', compactRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(compactRow);

        const privacyRow = new Adw.SwitchRow({
            title: _('Privacy mode (show only pact.fi)'),
            subtitle: _('Hide all balances and APR in the top bar until you click the menu'),
        });
        settings.bind('privacy-mode', privacyRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(privacyRow);

        const minUsdRow = new Adw.SpinRow({
            title: _('Smallest wallet holding listed (USD)'),
            subtitle: _('Smaller holdings share one line in the menu and still count in the total'),
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 100000,
                step_increment: 1,
                page_increment: 10,
                value: settings.get_int('wallet-row-min-usd'),
            }),
        });
        settings.bind('wallet-row-min-usd', minUsdRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(minUsdRow);

        const logosRow = new Adw.SwitchRow({
            title: _('Show token logos'),
            subtitle: _('Logos ship with the extension, for the most used tokens; nothing is downloaded'),
        });
        settings.bind('show-token-logos', logosRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(logosRow);

        const rangeRow = new Adw.SwitchRow({
            title: _('Notify when a position leaves its range'),
            subtitle: _('A concentrated-liquidity position stops earning fees outside its price range'),
        });
        settings.bind('notify-out-of-range', rangeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(rangeRow);

        const feesRow = new Adw.SwitchRow({
            title: _('Show the fees earned'),
            subtitle: _('For concentrated-liquidity positions, since they were opened. This sends your wallet addresses to the Pact API, which otherwise never receives them'),
        });
        settings.bind('fees-from-pact', feesRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(feesRow);

        const edgeRow = new Adw.SpinRow({
            title: _('Alert before a position leaves its range (%)'),
            subtitle: _('A notification when a price move this small would take it out of range; 0 for none'),
            digits: 1,
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 50,
                step_increment: 0.5,
                page_increment: 5,
                value: settings.get_double('range-edge-alert-percent'),
            }),
        });
        settings.bind('range-edge-alert-percent', edgeRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(edgeRow);

        const claimRow = new Adw.SpinRow({
            title: _('Remind me to claim rewards (USD)'),
            subtitle: _('A notification when the rewards to claim are worth this much; 0 for none'),
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 1000000,
                step_increment: 5,
                page_increment: 50,
                value: settings.get_int('claim-reminder-usd'),
            }),
        });
        settings.bind('claim-reminder-usd', claimRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(claimRow);

        const historyRow = new Adw.ActionRow({
            title: _('Stored hourly totals'),
            subtitle: _('Up to two days of portfolio totals are kept to show the change over a day'),
        });
        const historyBtn = new Gtk.Button({
            label: _('Clear'),
            valign: Gtk.Align.CENTER,
        });
        historyBtn.connect('clicked', () => settings.reset('value-history'));
        historyRow.add_suffix(historyBtn);
        displayGroup.add(historyRow);

        const resetPinRow = new Adw.ActionRow({
            title: _('Top-bar pinned target'),
            subtitle: fill(_('Current: {target}'), {target: settings.get_string('pinned-target')}),
        });
        const resetPinBtn = new Gtk.Button({
            label: _('Reset to Total'),
            valign: Gtk.Align.CENTER,
        });
        resetPinBtn.connect('clicked', () => settings.set_string('pinned-target', 'total'));
        // The pin also changes from the top-bar menu while this window is open.
        settings.connect('changed::pinned-target', () => {
            resetPinRow.set_subtitle(fill(_('Current: {target}'), {target: settings.get_string('pinned-target')}));
        });
        resetPinRow.add_suffix(resetPinBtn);
        displayGroup.add(resetPinRow);

        // --- Endpoints group ---
        const apiGroup = new Adw.PreferencesGroup({
            title: _('API Endpoints (Advanced)'),
            description: _('Change these to use your own Algorand node. Your addresses are sent to the algod node.'),
        });
        page.add(apiGroup);

        // Saved with the row's apply button, so a half-typed URL is never used for a refresh.
        for (const [key, title] of [['algod-url', _('Algod REST URL')], ['pact-api-url', _('Pact API v1 URL')]]) {
            const row = new Adw.EntryRow({
                title,
                text: settings.get_string(key),
                show_apply_button: true,
            });
            row.connect('apply', () => settings.set_string(key, row.get_text().trim()));
            apiGroup.add(row);
        }
    }
}
