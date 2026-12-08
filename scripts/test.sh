#!/bin/bash
set -euo pipefail

bash scripts/build-test.sh
node dist-test/test.js
