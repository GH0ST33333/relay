#!/bin/sh
# Double-click in Finder, or run ./start-relay.command in Terminal.
cd "$(dirname "$0")" && exec python3 tools/serve.py --open
