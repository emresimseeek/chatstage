#!/usr/bin/env bash
# Fetches Meta's public specification repositories into the local reference folder.
# Never committed to git; override the destination with CHATSTAGE_REFERENCE.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REF_DIR=${CHATSTAGE_REFERENCE:-"$SCRIPT_DIR/../reference"}
SPEC_DIR="$REF_DIR/spec"

mkdir -p "$SPEC_DIR"

if [ ! -d "$SPEC_DIR/facebook-business-sdk-codegen/.git" ]; then
  git clone --depth 1 https://github.com/facebook/facebook-business-sdk-codegen.git "$SPEC_DIR/facebook-business-sdk-codegen"
else
  git -C "$SPEC_DIR/facebook-business-sdk-codegen" pull --ff-only
fi

if [ ! -d "$SPEC_DIR/openapi/.git" ]; then
  git clone --depth 1 https://github.com/facebook/openapi.git "$SPEC_DIR/openapi"
else
  git -C "$SPEC_DIR/openapi" pull --ff-only
fi

printf 'Reference specifications updated in %s\n' "$SPEC_DIR"
printf 'Run `npm run build-spec` to compile spec/*.json.\n'
