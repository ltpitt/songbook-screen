# Songbook Screen — common tasks. Run `make help` (or just `make`) to list them.
PORT ?= 8000
HOST ?= 127.0.0.1
LOG  ?= server.log
URL  := http://localhost:$(PORT)/
# The ids of processes listening on PORT: lsof on macOS, ss on Linux (Raspberry Pi OS has no lsof).
LISTENERS := { lsof -nP -t -iTCP:$(PORT) -sTCP:LISTEN 2>/dev/null || ss -Hltnp "sport = :$(PORT)" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2; } | sort -u | tr '\n' ' ' | sed 's/ $$//'

.PHONY: help install start lan stop restart status logs open test build release deploy rollback

help: ## Show this help
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

install: ## Install dependencies
	npm ci

start: stop ## Start (or restart) the server in the background
	@HOST=$(HOST) nohup node server.mjs > $(LOG) 2>&1 & pid=$$!; \
	for i in $$(seq 50); do \
	  sleep 0.3; \
	  kill -0 $$pid 2>/dev/null || break; \
	  curl -sf $(URL)api/status > /dev/null && { grep "http://" $(LOG); echo "(logs: make logs)"; exit 0; }; \
	done; \
	echo "The server did not start; recent log:"; tail -20 $(LOG); exit 1

lan: ## Start the server for phones/tablets on your network too
	@$(MAKE) start HOST=0.0.0.0

stop: ## Stop the server if it is running
	@pids=$$($(LISTENERS)); \
	if [ -n "$$pids" ]; then kill $$pids && echo "Stopped (pid $$pids)"; \
	else echo "Not running on port $(PORT)"; fi

restart: start ## Same as start: stops first if needed

status: ## Show whether the server is running
	@pids=$$($(LISTENERS)); \
	if [ -n "$$pids" ]; then printf 'Running at $(URL) (pid %s) · ' "$$pids"; curl -s $(URL)api/status; echo; \
	else echo "Not running on port $(PORT)"; fi

logs: ## Follow the server log (Ctrl-C to leave)
	tail -f $(LOG)

open: ## Open the app in the browser, starting the server if needed
	@curl -sf $(URL)api/status > /dev/null || $(MAKE) start
	open $(URL)

test: ## Run the test suite
	npm test

build: ## Build the static GitHub Pages site in dist/
	npm run build

release: ## Tag latest origin/main and deploy it: make release VERSION=1.2.3 (requires gh)
	@printf '%s\n' '$(VERSION)' | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$$' || { echo "Use VERSION=MAJOR.MINOR.PATCH (e.g. 1.2.3)"; exit 1; }
	git fetch origin main
	git tag -a 'v$(VERSION)' origin/main -m 'Release v$(VERSION)'
	git push origin 'refs/tags/v$(VERSION)'
	@$(MAKE) deploy VERSION=$(VERSION)

deploy: ## Manually deploy a release: make deploy VERSION=1.2.3 (requires gh)
	@printf '%s\n' '$(VERSION)' | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$$' || { echo "Use VERSION=MAJOR.MINOR.PATCH (e.g. 1.2.3)"; exit 1; }
	gh workflow run pages.yml --ref main -f 'ref=v$(VERSION)'

rollback: deploy ## Redeploy an older release: make rollback VERSION=1.2.3
