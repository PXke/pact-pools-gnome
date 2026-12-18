UUID := pact-pools@pxke.me
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUNDLE := $(UUID).shell-extension.zip
SCHEMA := schemas/org.gnome.shell.extensions.pact-pools.gschema.xml
SOURCES := metadata.json extension.js prefs.js stylesheet.css LICENSE lib/pact.js lib/loader.js lib/tokenLogos.js \
	icons/pact-external-link-symbolic.svg $(wildcard icons/tokens/*.png) $(SCHEMA)
TRANSLATED := extension.js prefs.js lib/pact.js
POT := po/$(UUID).pot
# One compiled catalogue per po/<language>.po.
CATALOGUES := $(patsubst po/%.po,locale/%/LC_MESSAGES/$(UUID).mo,$(wildcard po/*.po))

.PHONY: compile-schemas translations pot install uninstall pack test lint clean

locale/%/LC_MESSAGES/$(UUID).mo: po/%.po
	mkdir -p $(dir $@)
	msgfmt --check -o $@ $<

translations: $(CATALOGUES)

# Rewrites the template from the sources and brings every translation up to date with it.
pot:
	xgettext --from-code=UTF-8 --language=JavaScript --keyword=_ --keyword=N_ --keyword=ngettext:1,2 \
		`# The texts use {name} placeholders, never printf formats: a "%" in one is a plain percent sign.` \
		--flag=_:1:no-javascript-format --flag=N_:1:no-javascript-format \
		--flag=ngettext:1:no-javascript-format --flag=ngettext:2:no-javascript-format \
		--add-comments=Translators --package-name="Pact Pools Tracker" \
		-o $(POT) $(TRANSLATED)
	for po in $(wildcard po/*.po); do msgmerge --update --backup=none $$po $(POT); done

compile-schemas:
	glib-compile-schemas schemas/

# Copies the sources and the compiled schema into the user's extension directory.
install: compile-schemas translations
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	cp --parents $(SOURCES) $(CATALOGUES) schemas/gschemas.compiled "$(INSTALL_DIR)/"
	@echo "Installed to $(INSTALL_DIR)"
	@echo "Enable with: gnome-extensions enable $(UUID)"

uninstall:
	-gnome-extensions disable $(UUID)
	rm -rf "$(INSTALL_DIR)"

# The bundle for extensions.gnome.org and for a zip install: sources and compiled translations.
# GNOME Shell compiles the schema on install.
pack: translations
	rm -f "$(BUNDLE)"
	zip "$(BUNDLE)" $(SOURCES) $(CATALOGUES)
	@echo "Created $(BUNDLE)"

test:
	node --test tests/test_*.mjs

# Needs the development tools once: npm install
lint:
	npx eslint .

clean:
	rm -f "$(BUNDLE)" schemas/gschemas.compiled
	rm -rf locale
