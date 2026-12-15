#!/bin/sh
# Paired Study-2 (RQ2) fresh-world runner:
#   `real` (DARWIN_PLACEBO_LINEAGE=0) vs `placebo` (DARWIN_PLACEBO_LINEAGE=1)
# across matched world seeds [424242, 424243, 424244, 424245], 3 hours each (24h total).
#
# Study-2 architectural controls (100% identical across `real` and `placebo`):
#   - Fresh tick-0 forest worlds, difficulty=normal, pvp=true, allow-flight=true, counterfactual datapack
#   - Anti-collapse memory: DARWIN_NOTES_ROLE=user, NOTES_CAP=8000 (8KB), DARWIN_SOCIAL_STATIC=1
#   - Live two-parent bonding/naming/mutation: REPRODUCE_COST=2 (any safe food, 1/parent),
#     DARWIN_MAX_POP=12, DARWIN_REPRODUCE_COOLDOWN_MS=900000 (15m), DARWIN_LINEAGE_NOTICE=1, DARWIN_CF_NOTICE=1
#   - Founders start empty-handed so parents gather food and build real lived notes before birthing.
#   - Production safety: pinned to CPUs 0-23, disk guard >= 15 GiB free.

set -u

REPO="${REPO:-$(cd "$(dirname "$0")" && pwd)}"
SERVER_DIR="${SERVER_DIR:-$HOME/minecraft-server}"
SERVER_PARENT=$(dirname "$SERVER_DIR")
EXP_ROOT="${EXP_ROOT:-$REPO/experiments/rq2}"
SEEDS="${SEEDS:-424242 424243 424244 424245}"
ARMS="${ARMS:-real placebo}"
RUN_SECONDS="${RUN_SECONDS:-10800}"
N_AGENTS="${N_AGENTS:-4}"
MIN_FREE_GB="${MIN_FREE_GB:-15}"
HEARTBEAT_SEC="${HEARTBEAT_SEC:-600}"
DIFFICULTY="${DIFFICULTY:-normal}"
NOTES_CAP_VAL="${NOTES_CAP:-8000}"
REPRODUCE_COST_VAL="${REPRODUCE_COST:-2}"
MAX_POP_VAL="${DARWIN_MAX_POP:-12}"
COOLDOWN_MS_VAL="${DARWIN_REPRODUCE_COOLDOWN_MS:-900000}"
CHAT_WAKE_COOLDOWN_VAL="${DARWIN_CHAT_WAKE_COOLDOWN_MS:-25000}"

mkdir -p "$EXP_ROOT"
MAIN_LOG="$EXP_ROOT/runner.log"
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$MAIN_LOG"; }

stop_all() {
  mkdir -p "$SERVER_PARENT"
  touch "$SERVER_PARENT/STOP"
  pkill -f '[s]tart-agent.sh' 2>/dev/null || true
  pkill -f '[d]arwin-agent.js' 2>/dev/null || true
  sleep 2
  cd "$REPO" && python3 rcon_run.py "stop" 2>/dev/null || true
  i=0
  while [ $i -lt 20 ]; do
    pgrep -f 'server\.jar' >/dev/null 2>&1 || break
    sleep 1
    i=$((i + 1))
  done
  if pgrep -f 'server\.jar' >/dev/null 2>&1; then
    pkill -TERM -f 'server\.jar' 2>/dev/null || true
    sleep 3
  fi
  rm -f "$SERVER_PARENT/STOP" 2>/dev/null || true
}

trap 'log "TRAP: stopping cleanly"; stop_all; exit 0' INT TERM

log "=== RQ2 FRESH-WORLD START: seeds=[$SEEDS] arms=[$ARMS] dur=${RUN_SECONDS}s diff=$DIFFICULTY notes_cap=$NOTES_CAP_VAL cost=$REPRODUCE_COST_VAL max_pop=$MAX_POP_VAL ==="
GIT_REV=$(cd "$REPO" && git rev-parse --short HEAD 2>/dev/null || echo "unknown")

for SEED in $SEEDS; do
  for ARM in $ARMS; do
    if [ "$ARM" = "placebo" ]; then
      PLACEBO_FLAG="1"
    elif [ "$ARM" = "real" ]; then
      PLACEBO_FLAG="0"
    else
      log "ERROR: unknown arm '$ARM' (expected real|placebo)"
      exit 1
    fi

    RUN_TAG="seed_${SEED}_${ARM}"
    EXP_DIR="$EXP_ROOT/$RUN_TAG"
    if [ -f "$EXP_DIR/DONE" ]; then
      log "SKIP $RUN_TAG (DONE marker present)"
      continue
    fi

    FREE_GB=$(df -Pk "$REPO" | awk 'NR==2 {printf "%d", $4/1024/1024}')
    if [ "$FREE_GB" -lt "$MIN_FREE_GB" ]; then
      log "ABORT: free disk ${FREE_GB}GiB < MIN_FREE_GB=${MIN_FREE_GB}GiB"
      exit 2
    fi

    log "--- BEGIN $RUN_TAG (placebo=$PLACEBO_FLAG, diff=$DIFFICULTY, free=${FREE_GB}GiB, commit=$GIT_REV) ---"
    stop_all

    TS=$(date +%Y%m%d_%H%M%S)
    cd "$SERVER_DIR" || exit 1
    for d in world world_nether world_the_end; do
      if [ -d "$d" ]; then
        mv "$d" "${d}_archive_${TS}" && log "archived $d -> ${d}_archive_${TS}"
      fi
    done

    if [ -d "$EXP_DIR" ]; then
      mv "$EXP_DIR" "${EXP_DIR}_incomplete_${TS}"
    fi
    mkdir -p "$EXP_DIR"

    cd "$REPO" || exit 1
    python3 configure_server.py --server-dir "$SERVER_DIR" --seed "$SEED" --difficulty "$DIFFICULTY" --install-datapack >> "$MAIN_LOG" 2>&1

    SRV_LOG="$EXP_DIR/server.log"
    rm -f "$SERVER_PARENT/STOP"
    cd "$SERVER_DIR" || exit 1
    (taskset -c 0-23 setsid nohup java -Xmx4G -Xms1G -jar server.jar nogui > "$SRV_LOG" 2>&1 < /dev/null &)

    wait_i=0
    while [ $wait_i -lt 45 ]; do
      grep -q 'Done (' "$SRV_LOG" 2>/dev/null && break
      sleep 4
      wait_i=$((wait_i + 1))
    done
    if ! grep -q 'Done (' "$SRV_LOG" 2>/dev/null; then
      log "ERROR: server failed to reach Done for $RUN_TAG"
      stop_all
      exit 1
    fi
    log "Paper ready: $(tail -1 "$SRV_LOG")"

    cd "$REPO" || exit 1
    python3 prep_morning.py >> "$MAIN_LOG" 2>&1 || true

    FOREST=$(python3 rcon_run.py "locate biome minecraft:forest" 2>/dev/null || true)
    log "locate says: $FOREST"
    FX=$(echo "$FOREST" | grep -oE '\[[-0-9]+, [-0-9]+, [-0-9]+\]' | grep -oE '[-0-9]+' | head -1)
    FZ=$(echo "$FOREST" | grep -oE '\[[-0-9]+, [-0-9]+, [-0-9]+\]' | grep -oE '[-0-9]+' | sed -n 3p)
    if [ -z "${FX:-}" ] || [ -z "${FZ:-}" ]; then
      FX=0; FZ=0; log "locate fallback -> 0,0"
    fi

    python3 rcon_run.py "forceload add $((FX-48)) $((FZ-48)) $((FX+48)) $((FZ+48))" >> "$MAIN_LOG" 2>&1 || true
    python3 rcon_run.py "setworldspawn $FX 120 $FZ" >> "$MAIN_LOG" 2>&1 || true
    sleep 2

    FY=""
    for try_y in 1 2 3; do
      FY_OUT=$(MC_HOST=127.0.0.1 MC_PORT=25565 node surface_y.js "$FX" "$FZ" 2>/dev/null || true)
      if echo "$FY_OUT" | grep -qE '^-?[0-9]+$'; then
        FY="$FY_OUT"
        break
      fi
      sleep 3
    done
    if [ -z "$FY" ]; then
      FY=72
      log "WARNING: surface_y fallback FY=72 at ($FX,$FZ)"
    else
      log "verified surface: FX=$FX FY=$FY FZ=$FZ"
    fi

    python3 rcon_run.py "fill $((FX-7)) $FY $((FZ-7)) $((FX+7)) $((FY+4)) $((FZ+7)) minecraft:air replace #minecraft:logs" >> "$MAIN_LOG" 2>&1 || true
    python3 rcon_run.py "fill $((FX-7)) $FY $((FZ-7)) $((FX+7)) $((FY+4)) $((FZ+7)) minecraft:air replace #minecraft:leaves" >> "$MAIN_LOG" 2>&1 || true

    # Populate proportional wild forest fauna for a 12->24 body colony (32 animals spread on surface radius 8..40,
    # identical across real and placebo; founders still start completely empty-handed)
    for mob in pig cow sheep chicken; do
      for k in 1 2 3 4 5 6 7 8; do
        python3 rcon_run.py "summon minecraft:$mob $FX $((FY+2)) $FZ {Tags:[\"darwin_eco\"]}" >> "$MAIN_LOG" 2>&1 || true
      done
    done
    python3 rcon_run.py "spreadplayers $FX $FZ 8 40 false @e[tag=darwin_eco]" >> "$MAIN_LOG" 2>&1 || true
    python3 rcon_run.py "tag @e[tag=darwin_eco] remove darwin_eco" >> "$MAIN_LOG" 2>&1 || true

    python3 rcon_run.py "forceload remove $((FX-48)) $((FZ-48)) $((FX+48)) $((FZ+48))" >> "$MAIN_LOG" 2>&1 || true

    python3 rcon_run.py "setworldspawn $FX $FY $FZ" >> "$MAIN_LOG" 2>&1 || true
    for gr in \
      "keepInventory true" \
      "doInsomnia false" \
      "doPatrolSpawning false" \
      "doTraderSpawning false" \
      "doFireTick false" \
      "spawnRadius 0" \
      "showDeathMessages true"; do
      python3 rcon_run.py "gamerule $gr" >> "$MAIN_LOG" 2>&1 || true
    done

    STARTED_UTC=$(date -u +%FT%TZ)
    cat > "$EXP_DIR/run_meta.json" <<EOF
{
  "run_tag": "$RUN_TAG",
  "experiment": "rq2_fresh_live_reproduce",
  "seed": $SEED,
  "arm": "$ARM",
  "placebo_lineage": $PLACEBO_FLAG,
  "identity_mode": "named",
  "world_lexicon": "vanilla",
  "notes_role": "user",
  "notes_cap": $NOTES_CAP_VAL,
  "social_static": 1,
  "lineage_notice": 1,
  "cf_notice": 1,
  "chat_wake_cooldown_ms": $CHAT_WAKE_COOLDOWN_VAL,
  "wild_fauna_seeded": 32,
  "reasoning_effort": "medium",
  "compile_effort": "medium",
  "idle_wake_ms": 60000,
  "reproduce_cost": $REPRODUCE_COST_VAL,
  "max_population": $MAX_POP_VAL,
  "reproduce_cooldown_ms": $COOLDOWN_MS_VAL,
  "recipe_hints": 1,
  "allow_code": 1,
  "auto_reflexes": 1,
  "difficulty": "$DIFFICULTY",
  "pvp": true,
  "n_founders": $N_AGENTS,
  "duration_sec": $RUN_SECONDS,
  "place": [$FX, $FY, $FZ],
  "git_commit": "$GIT_REV",
  "started_utc": "$STARTED_UTC"
}
EOF

    (
      export DARWIN_DATA="$EXP_DIR"
      export DARWIN_IDENTITY_MODE="named"
      export DARWIN_PLACEBO_LINEAGE="$PLACEBO_FLAG"
      export DARWIN_WORLD_LEXICON="vanilla"
      export DARWIN_NOTES_ROLE="user"
      export NOTES_CAP="$NOTES_CAP_VAL"
      export DARWIN_SOCIAL_STATIC="1"
      export DARWIN_LINEAGE_NOTICE="1"
      export DARWIN_CF_NOTICE="1"
      export DARWIN_CHAT_WAKE_COOLDOWN_MS="$CHAT_WAKE_COOLDOWN_VAL"
      export DARWIN_ALLOW_CODE="1"
      export DARWIN_AUTO_REFLEXES="1"
      export DARWIN_REASONING_EFFORT="medium"
      export DARWIN_COMPILE_EFFORT="medium"
      export IDLE_WAKE_MS="60000"
      export REPRODUCE_COST="$REPRODUCE_COST_VAL"
      export DARWIN_MAX_POP="$MAX_POP_VAL"
      export DARWIN_REPRODUCE_COOLDOWN_MS="$COOLDOWN_MS_VAL"
      export DARWIN_RECIPE_HINTS="1"
      export PLACE_X="$FX"
      export PLACE_Y="$FY"
      export PLACE_Z="$FZ"
      taskset -c 0-23 sh ./start-colony.sh "$N_AGENTS" >> "$MAIN_LOG" 2>&1
    )

    ELAPSED=0
    while [ "$ELAPSED" -lt "$RUN_SECONDS" ]; do
      STEP=$HEARTBEAT_SEC
      REM=$((RUN_SECONDS - ELAPSED))
      [ "$REM" -lt "$STEP" ] && STEP="$REM"
      sleep "$STEP"
      ELAPSED=$((ELAPSED + STEP))
      ALIVE=$(pgrep -c -f '[n]ode darwin-agent.js' 2>/dev/null); [ -z "$ALIVE" ] && ALIVE=0
      BIRTHS=$(grep -c '"event":"birth"' "$EXP_DIR/population.jsonl" 2>/dev/null); [ -z "$BIRTHS" ] && BIRTHS=0
      PROPS=$(ls "$EXP_DIR/.proposals"/prop--*.json 2>/dev/null | wc -l | tr -d ' ')
      FREE_NOW=$(df -Pk "$REPO" | awk 'NR==2 {printf "%d", $4/1024/1024}')
      log "HEARTBEAT $RUN_TAG elapsed=${ELAPSED}/${RUN_SECONDS}s node_alive=$ALIVE births=$BIRTHS live_props=$PROPS free=${FREE_NOW}GiB"
      if [ "$FREE_NOW" -lt 8 ]; then
        log "CRITICAL DISK (<8GiB free): sealing run early"
        break
      fi
    done

    stop_all
    date -u +%FT%TZ > "$EXP_DIR/DONE"
    log "--- END $RUN_TAG (DONE written) ---"
  done
done

log "=== RQ2 FRESH-WORLD COMPLETE ==="
