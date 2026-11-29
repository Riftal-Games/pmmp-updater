#!/usr/bin/env bash
# Runs inside the container record.js --blocks starts first, on --network none, with no
# client. Unpacks Node and BDS as run.sh does, loads blocks-pack into a fresh level, and
# once the pack reports, stops BDS by its own stop command, so the level is saved whole.
# The pack's lines go to /out/blocks.log and the level, which still loads the pack, to
# /out/level, for run.sh's session.
# Usage: blocks-run.sh <bds zip> <node tarball> <node sha256>
set -euo pipefail

if [ "$(ls /sys/class/net)" != lo ]; then
	echo "== a network interface other than lo, so no BDS" >&2
	exit 1
fi

cd "$(mktemp -d)"
echo "$3  /node/$2" | sha256sum --check --quiet
mkdir node bds
tar -xzf "/node/$2" -C node --strip-components=1
node/bin/node /tool/unzip.js "/bds/$1" bds
cd bds

for kv in online-mode=false allow-list=false enable-lan-visibility=false level-name=riftal_blocks content-log-console-output-enabled=true; do
	sed -i "s/^${kv%%=*}=.*/$kv/" server.properties
	grep -qx "$kv" server.properties || { echo "server.properties has no ${kv%%=*} key" >&2; exit 1; }
done

cp -r /tool/blocks-pack behavior_packs/riftal_blocks
mkdir -p worlds/riftal_blocks
../node/bin/node -e 'const h = require(process.argv[1]).header; console.log(JSON.stringify([{ pack_id: h.uuid, version: h.version }]))' /tool/blocks-pack/manifest.json >worlds/riftal_blocks/world_behavior_packs.json

# bds.log is Mojang's output, and the pack's lines name BDS's blocks and states. Both stay
# in this container or in /out, and only the log's line count, the version BDS reports
# and its errors are printed, as run.sh does.
bds_log() {
	echo "== bds.log: $(wc -l <bds.log) lines, its version and errors only" >&2
	grep -aE 'Version: |ERROR\]' bds.log >&2 || true
}

# A stop written after BDS has exited is a failed write, never the end of this script.
trap '' PIPE
mkfifo console
LD_LIBRARY_PATH=. ./bedrock_server <console >bds.log 2>&1 &
pid=$!
exec 3>console
status=0
timeout 300 bash -c 'until grep -qE "RIFTAL_(SAVED|ERROR)" bds.log; do kill -0 "$1" 2>/dev/null || exit 1; sleep 1; done' _ "$pid" || status=$?
grep -q RIFTAL_SAVED bds.log && ! grep -q RIFTAL_ERROR bds.log || status=1
echo stop >&3 || status=1
timeout 60 bash -c 'while kill -0 "$1" 2>/dev/null; do sleep 1; done' _ "$pid" || status=1
grep -a 'RIFTAL_' bds.log >/out/blocks.log || true
bds_log
cp -r worlds/riftal_blocks /out/level
exit "$status"
