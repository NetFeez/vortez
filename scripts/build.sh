#!/bin/bash
set -euo pipefail

rm -rf dist
npx tsc -p tsconfig.build.json --pretty
