#!/bin/bash
set -euo pipefail

bash scripts/test.sh

if [[ "${1:-}" == "--dev" ]]; then
  npm publish --tag dev
else
  npm publish
fi
