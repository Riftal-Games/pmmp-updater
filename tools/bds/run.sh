#!/usr/bin/env bash
# Runs inside the container tools/bds/record.js starts, alone on an isolated network.
# Usage: run.sh <bds zip> <node tarball> <node sha256> <nethernet|raknet> [blocks]
# Checks and unpacks the pinned Node from the read-only /node mount with the container's
# own tools, unpacks BDS from the read-only cache onto the container's disk with it,
# starts BDS offline on the given transport and runs tracer.js against it on the same one.
set -euo pipefail

# Node looks in these before NODE_PATH, so a package installed there would be loaded in
# place of the hash-checked one.
for d in /tool/node_modules /node_modules; do
	if [ -e "$d" ]; then
		echo "$d exists, and would be loaded before the locked packages" >&2
		exit 1
	fi
done

cd "$(mktemp -d)"
echo "$3  /node/$2" | sha256sum --check --quiet
mkdir node bds deps
tar -xzf "/node/$2" -C node --strip-components=1
node=$PWD/node/bin/node

# The locked packages are checked again here and unpacked at their lockfile paths. No npm
# and no install script runs, and no native addon is accepted: it is a binary built
# elsewhere, which we can neither review nor rebuild.
"$node" -e 'for (const [k, e] of Object.entries(require(process.argv[1]).packages)) if (k) console.log(Buffer.from(e.integrity.slice(7), "base64").toString("hex"), k)' /tool/package-lock.json |
	while read -r hex dir; do
		echo "$hex  /npm/$hex.tgz" | sha512sum --check --quiet
		mkdir -p "deps/$dir"
		tar -xzf "/npm/$hex.tgz" -C "deps/$dir" --strip-components=1
	done
if find deps -name '*.node' | grep .; then
	echo "a native .node file is in the locked packages" >&2
	exit 1
fi
"$node" -e 'const l = require(process.argv[1]).packages; const ks = Object.keys(l).filter(Boolean); for (const k of ks) if (require(`${process.cwd()}/deps/${k}/package.json`).version !== l[k].version) throw new Error(`${k} is not ${l[k].version}`); console.error(`unpacked ${ks.length} locked packages`)' /tool/package-lock.json
export NODE_PATH=$PWD/deps/node_modules

"$node" /tool/unzip.js "/bds/$1" bds
cd bds

# BDS still listens with transport=raknet, though it logs that only NetherNet takes logins.
# A key Mojang renames would otherwise leave its default in place, online mode included.
# From 1.26.70 the file has no transport key and describes NetherNet alone, so only a
# NetherNet session runs without one.
# Hashed block network IDs name a state with no palette of BDS's, which decode.js needs.
# With "blocks", the IDs are sequential, each a state's index, and the level blocks-run.sh
# saved, at /level, is loaded with blocks-pack; tick-distance=4 is the radius the chunks
# the pack sets blocks in lie within, since the Script API reads no block outside it.
blocks=${5:-}
[[ -z $blocks || $blocks = blocks ]] || { echo "run.sh: the fifth argument is blocks or nothing" >&2; exit 1; }
hashes=true
[ -z "$blocks" ] || hashes=false
transport="transport=$4"
if ! grep -q '^transport=' server.properties; then
	[ "$4" = nethernet ] || { echo "server.properties has no transport key, so BDS runs NetherNet only" >&2; exit 1; }
	transport=
fi
for kv in online-mode=false allow-list=false ${transport:+"$transport"} enable-lan-visibility=false "block-network-ids-are-hashes=$hashes" ${blocks:+level-name=riftal_blocks tick-distance=4 content-log-console-output-enabled=true}; do
	sed -i "s/^${kv%%=*}=.*/$kv/" server.properties
	grep -qx "$kv" server.properties || { echo "server.properties has no ${kv%%=*} key" >&2; exit 1; }
done
# With blocks, BDS reads its console from a fifo, so that its own stop ends the session and
# saves the level, with blocks-pack's copy of each state it read in BDS's own NBT.
console=/dev/null
if [ -n "$blocks" ]; then
	mkdir -p worlds
	cp -r /level worlds/riftal_blocks
	cp -r /tool/blocks-pack behavior_packs/riftal_blocks
	mkfifo console
	console=console
fi

sockets() {
	echo "== sockets $1" >&2
	awk 'FNR > 1 { print FILENAME, $2, $3, $4 }' /proc/net/tcp /proc/net/tcp6 /proc/net/udp /proc/net/udp6 >&2
}

# bds.log is Mojang's output. It stays in this container, which is removed with it, and
# only the version BDS reports and its errors are printed, for the run's report.
bds_log() {
	echo "== bds.log: $(wc -l <bds.log) lines, its version and errors only" >&2
	grep -aE 'Version: |ERROR\]' bds.log >&2 || true
}

# A RIFTAL_ERROR line's message can name BDS's blocks, so of the pack's first three only
# the error's name and the chunk it waited on are printed.
pack_errors() {
	echo "== the pack's errors, their names and chunks only" >&2
	grep -a 'RIFTAL_ERROR' "$1" | head -n 3 | grep -oE '"name":"[A-Za-z][A-Za-z0-9_]{0,63}"|chunk -?[0-9]{1,3},-?[0-9]{1,3} never loaded' >&2 || true
}

LD_LIBRARY_PATH=. ./bedrock_server <"$console" >bds.log 2>&1 &
bds=$!
[ -z "$blocks" ] || exec 3>console
if ! timeout 180 bash -c 'until grep -q "Server started" bds.log; do sleep 1; done'; then
	bds_log
	exit 1
fi
sockets "after Server started"
# The rest of ADR 003's P3. Any way off the network stops BDS, job 1, before the session.
refuse() { echo "== $1, so no session" >&2; kill %1; exit 1; }
grep -qx 1 /proc/sys/net/ipv6/conf/eth0/disable_ipv6 && echo "== eth0 disable_ipv6=1" >&2 || refuse "eth0 has IPv6"
! timeout 5 bash -c ': >/dev/tcp/1.1.1.1/443' && echo "== a TCP connect to 1.1.1.1:443 failed" >&2 || refuse "a TCP connect to 1.1.1.1:443 succeeded"
! timeout 10 getent ahosts example.com >&2 && echo "== example.com resolves to no address" >&2 || refuse "example.com resolves"

status=0
seconds=120
[ -z "$blocks" ] || seconds=300
timeout "$seconds" "$node" /tool/tracer.js --protocol-info /proto/protocol_info.json --out /out --transport "$4" ${blocks:+--blocks --deadline 280} || status=$?
sockets "after the session"
# The saved level goes to /out/session-level, apart from the level /out may already hold,
# the one the session loaded. A stop written after BDS has exited is a failed write.
if [ -n "$blocks" ]; then
	trap '' PIPE
	echo stop >&3 || status=1
	timeout 60 bash -c 'while kill -0 "$1" 2>/dev/null; do sleep 1; done' _ "$bds" || status=1
	cp -r worlds/riftal_blocks /out/session-level || status=1
fi
# The pack's lines name BDS's blocks and states, so they go to /out, and of a failed
# session's only what pack_errors keeps is printed.
[ -z "$blocks" ] || grep -a 'RIFTAL_' bds.log >/out/placed.log || status=1
[ -z "$blocks" ] || [ "$status" = 0 ] || pack_errors /out/placed.log
bds_log
exit "$status"
