#!/bin/bash
set -euo pipefail

npx tsc -p tsconfig.build.json --watch --preserveWatchOutput
