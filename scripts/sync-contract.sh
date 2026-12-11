#!/bin/sh
# Maintainers only: copies the part of the gateway's contract that the CLIENT depends on into contract/chat-options.json.
# Usage: MGATE_DIR=../m-gate scripts/sync-contract.sh
set -eu
SRC="${MGATE_DIR:-../m-gate}/docs/contracts/chat-options.json"
[ -f "$SRC" ] || { echo "not found: $SRC (set MGATE_DIR)" >&2; exit 1; }
node -e '
const fs = require("fs"); const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const out = {
  metadata_keys: c.metadata_keys,
  first_token_secs: { min: c.first_token_secs.min, max: c.first_token_secs.max },
  tools_turn: { total_budget_s: c.tools_turn.total_budget_s, gateway_failure_code: c.tools_turn.gateway_failure_code, gateway_failure_status: c.tools_turn.gateway_failure_status },
  response_format: { types: c.response_format.types, schema_max_chars: c.response_format.schema_max_chars, gateway_failure_code: c.response_format.gateway_failure_code },
  context_files: { max_files: c.context_files.max_files, max_file_bytes: c.context_files.max_file_bytes, mime_types: c.context_files.mime_types },
  gateway_chat_total_timeout_s: c.gateway_chat_total_timeout_s,
};
fs.writeFileSync("contract/chat-options.json", JSON.stringify(out, null, 2) + "\n");' "$SRC"
echo "synced contract/chat-options.json"
