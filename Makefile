UUID := pact-pools@pxke.me
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUNDLE := $(UUID).shell-extension.zip

.PHONY: compile-schemas install uninstall pack test clean

compile-schemas:
	glib-compile-schemas schemas/

install: compile-schemas
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)/lib" "$(INSTALL_DIR)/schemas"
	cp metadata.json extension.js prefs.js stylesheet.css LICENSE "$(INSTALL_DIR)/"
	cp lib/pact.js "$(INSTALL_DIR)/lib/"
	cp schemas/org.gnome.shell.extensions.pact-pools.gschema.xml schemas/gschemas.compiled "$(INSTALL_DIR)/schemas/"
	@echo "Installed to $(INSTALL_DIR)"
	@echo "Enable with: gnome-extensions enable $(UUID)"

uninstall:
	-gnome-extensions disable $(UUID)
	rm -rf "$(INSTALL_DIR)"

pack: compile-schemas
	rm -f "$(BUNDLE)"
	zip -r "$(BUNDLE)" \
		metadata.json \
		extension.js \
		prefs.js \
		stylesheet.css \
		LICENSE \
		lib/pact.js \
		schemas/org.gnome.shell.extensions.pact-pools.gschema.xml \
		schemas/gschemas.compiled
	@echo "Created $(BUNDLE) (ready to upload to extensions.gnome.org)"

test:
	node --test tests/test_pact.mjs

clean:
	rm -f "$(BUNDLE)" schemas/gschemas.compiled
