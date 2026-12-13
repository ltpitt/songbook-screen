# Songbook Screen — common tasks. Run `make help` (or just `make`) to list them.
PORT ?= 8000
HOST ?= 127.0.0.1
LOG  ?= server.log
URL  := http://localhost:$(PORT)/

.PHONY: help install start lan stop restart status logs open test

help: ## Show this help
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

install: ## Install dependencies
	npm ci

start: stop ## Start (or restart) the server in the background
	@HOST=$(HOST) nohup node server.mjs > $(LOG) 2>&1 & \
	for i in 1 2 3 4 5 6 7 8 9 10; do \
	  sleep 0.3; \
	  curl -sf $(URL)api/status > /dev/null && { grep "http://" $(LOG); echo "(logs: make logs)"; exit 0; }; \
	done; \
	echo "The server did not start; recent log:"; tail -20 $(LOG); exit 1

lan: ## Start the server for phones/tablets on your network too
	@$(MAKE) start HOST=0.0.0.0

stop: ## Stop the server if it is running
	@pids=$$(lsof -nP -t -iTCP:$(PORT) -sTCP:LISTEN 2>/dev/null); \
	if [ -n "$$pids" ]; then kill $$pids && echo "Stopped (pid $$pids)"; \
	else echo "Not running on port $(PORT)"; fi

restart: start ## Same as start: stops first if needed

status: ## Show whether the server is running
	@pids=$$(lsof -nP -t -iTCP:$(PORT) -sTCP:LISTEN 2>/dev/null); \
	if [ -n "$$pids" ]; then printf 'Running at $(URL) (pid %s) · ' "$$pids"; curl -s $(URL)api/status; echo; \
	else echo "Not running on port $(PORT)"; fi

logs: ## Follow the server log (Ctrl-C to leave)
	tail -f $(LOG)

open: ## Open the app in the browser, starting the server if needed
	@curl -sf $(URL)api/status > /dev/null || $(MAKE) start
	open $(URL)

test: ## Run the test suite
	npm test
