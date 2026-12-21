#!/usr/bin/env bash
# Build one draft region: web search + SAMHSA + HRSA + NPI, then fill fields with Gemini.
# Inputs come from environment variables so odd characters cannot change the command.
#   PLACE STATE ZIPS LAT LON SEASON MILES USE_LLM   (and keys: BRAVE_API_KEY TAVILY_API_KEY GEMINI_API_KEY)
# Set DRY_RUN=1 to print the commands without running them.
set -euo pipefail
cd "$(dirname "$0")"

: "${PLACE:?place is required}"
STATE="${STATE:-}"; ZIPS="${ZIPS:-}"; LAT="${LAT:-}"; LON="${LON:-}"
SEASON="${SEASON:-none}"; MILES="${MILES:-15}"; USE_LLM="${USE_LLM:-true}"
OUT="${OUT:-out}"

num='^-?[0-9]+(\.[0-9]+)?$'
[[ -z "$LAT" || "$LAT" =~ $num ]] || { echo "lat must be a number"; exit 2; }
[[ -z "$LON" || "$LON" =~ $num ]] || { echo "lon must be a number"; exit 2; }
[[ "$MILES" =~ ^[0-9]+$ ]] || { echo "miles must be a whole number"; exit 2; }
[[ -z "$STATE" || "$STATE" =~ ^[A-Za-z]{2}$ ]] || { echo "state must be 2 letters"; exit 2; }
[[ -z "$ZIPS" || "$ZIPS" =~ ^[0-9]{5}(,[0-9]{5})*$ ]] || { echo "zips must be 5 digit codes separated by commas, no spaces"; exit 2; }
[[ "$SEASON" =~ ^(none|winter|summer)$ ]] || { echo "season must be none, winter or summer"; exit 2; }

args=("$PLACE" --out "$OUT/draft.json")
[[ -n "$ZIPS" ]] && args+=(--zips "$ZIPS")
if [[ -n "$LAT" && -n "$LON" ]]; then
  args+=(--lat "$LAT" --lon "$LON" --samhsa-miles "$MILES" --hrsa-miles "$MILES")
fi
[[ -n "$STATE" && -n "$ZIPS" ]] && args+=(--npi --state "$STATE")
[[ "$SEASON" != "none" ]] && args+=(--season "$SEASON")

run() { if [[ "${DRY_RUN:-}" == "1" ]]; then printf '%q ' "$@"; echo; else "$@"; fi; }
[[ "${DRY_RUN:-}" == "1" ]] || mkdir -p "$OUT"
run python3 -I draft_region.py "${args[@]}"
if [[ "$USE_LLM" == "true" ]]; then
  run python3 -I enrich_llm.py "$OUT/draft.json" --provider gemini --out "$OUT/enriched.json"
fi
