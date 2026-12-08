#!/bin/bash
set -euo pipefail

bash scripts/build.sh
rm -rf dist-test
npx tsc -p tsconfig.test.json --pretty
