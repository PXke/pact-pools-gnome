UUID := pact-pools@pxke.me
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUNDLE := $(UUID).shell-extension.zip
SCHEMA := schemas/org.gnome.shell.extensions.pact-pools.gschema.xml
SOURCES := metadata.json extension.js prefs.js stylesheet.css LICENSE lib/pact.js lib/loader.js \
	icons/pact-external-link-symbolic.svg $(SCHEMA)

.PHONY: compile-schemas install uninstall pack test lint clean

compile-schemas:
	glib-compile-schemas schemas/

# Copies the sources and the compiled schema into the user's extension directory.
install: compile-schemas
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	cp --parents $(SOURCES) schemas/gschemas.compiled "$(INSTALL_DIR)/"
	@echo "Installed to $(INSTALL_DIR)"
	@echo "Enable with: gnome-extensions enable $(UUID)"

uninstall:
	-gnome-extensions disable $(UUID)
	rm -rf "$(INSTALL_DIR)"

# The bundle for extensions.gnome.org: sources only, GNOME Shell compiles the schema on install.
pack:
	rm -f "$(BUNDLE)"
	zip "$(BUNDLE)" $(SOURCES)
	@echo "Created $(BUNDLE)"

test:
	node --test tests/test_*.mjs

# Needs the development tools once: npm install
lint:
	npx eslint .

clean:
	rm -f "$(BUNDLE)" schemas/gschemas.compiled
