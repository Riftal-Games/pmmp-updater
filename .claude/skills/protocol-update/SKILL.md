---
name: protocol-update
description: The whole Bedrock protocol update, done by RiftalGames alone - from Mojang's first preview through docs diff, packet code, BDS data, upgrade schemas, core changes, verification and the version runbook. Use whenever a new Bedrock preview or release exists.
when_to_use: tools/watch filed an update issue, /client-scan says BEHIND, /docs-diff shows a protocol change, or Nasir asks to update to a Bedrock version.
argument-hint: <bedrock version, for example 1.26.70>
---

# Protocol update

**Check the route first.** The server took 1.26.70 by merging upstream, and today's core reads its Bedrock libraries from Packagist, not from here. Nasir has not settled where later versions come from. Stages 1 to 3 work as written and change only this repository. Stage 4 onward needs a core that builds from these packages, so start it only when the parent workspace's `/bedrock-update` has chosen this route for the version, with a `steward` ruling on how the core gets them.

We support one protocol version at a time. When Mojang releases a version, every player who updates is locked out until the server speaks it. The budget is 1 day from Mojang's release to a merged, verified image. That only holds if the work starts at the first preview, so this skill runs twice per version: once during previews, once on release day.

On this route upstream is a signal, never a source. No upstream code or data decides what we write at any stage. If you find yourself reading axolotl-pm or pmmp code to decide what to write, use Mojang's docs and BDS instead, and record why in the runbook. Two reads of upstream are allowed, both checks on output we already made and never inputs to it: the names of the data files an independent project's update touched (Stage 7), and the state count of an independently published palette (Stage 3, step 7). Nothing is copied from either.

Protocol updates are priority one (hard rule 3). Nothing in this procedure is a reason to add game logic, in this repository or in pmmp-core.

## Stage 0: Prepare

1. Read `docs/lessons.md`.
2. Open or create `docs/versions/<version>.md` from the previous runbook's headings. Write the start time of each stage as you begin it.
3. Find the issue for the version (from `tools/watch`, #4) or file one: `owner:updater`, `prep` for a preview, `critical-path` for a release.
4. Work on branch `bedrock-<version>` here, and `bedrock-<version>` in pmmp-core for core changes. Never merge either into a mainline before Mojang releases the version.

## Units and their order

A version run lands on `bedrock-<version>` as separate unit pull requests, each one reviewable alone and each with its own check. On release day they land in this order:

1. **Data**: every file in `packages/bedrock-data`, Stage 3 steps 1 to 3 and 6. Check: Stage 3's comparisons, and the coverage gate, which CI reports on the unit.
2. **Block upgrade schema**, Stage 3 step 4, with the item upgrade schema of step 5. Check: CI's schema checks.
3. **Palette snapshot**: the runbook entry of Stage 3 step 7. Check: the palette cross-check itself.
4. **Protocol**: Stage 2's release-day delta. Check: CI's bedrock-protocol PHP checks.
5. **Core**: pmmp-core's `bedrock-<version>`, Stage 4. Check: Stage 4's mapping check and pmmp-core's CI.

Decoding a trace can need the protocol delta in a local checkout before the data unit exists; the delta still lands after the data. Preview work lands earlier, as preview units on the same branch.

At the last preview, archive its palette: land the preview's `canonical_block_states.nbt` as a data unit of its own and record its state count and sha256 in the runbook. That commit on `bedrock-<version>` is the archive, so the release-day data unit is a diff against the preview, not against the previous release. There is no separate palette archive package here.

## Stage 1: Detect and scope

1. `/client-scan`. Note the verdict and the client's protocol.
2. `/docs-diff --from <our tag> --to <newest tag for the version>`. This is the work list. Paste its summary into the runbook.
3. Read every developer note in the diff. A note about block state permutations or hashed runtime IDs means Stage 3's data work is not optional this version.

## Stage 2: Packets (preview, then again on release day)

1. `packages/bedrock-protocol/src/ProtocolInfo.php`: `CURRENT_PROTOCOL`, `MINECRAFT_VERSION`, `MINECRAFT_VERSION_NETWORK`, and every added, removed or renumbered packet constant, from the diff.
2. Added packets: draft each class and its payload types with `/codegen` (`node tools/codegen/generate.js --all-new --from <ours> --to <target>`). Resolve every `TODO(codegen)` marker, compare each draft against any class the package already has, then apply it. Field order is `x-ordinal-index`. A `Compression` serialization option is a varint.
3. Add each new packet to `PacketPool.php` and `PacketHandlerInterface.php`. Then run `php tools/generate-create-static-methods.php` in `packages/bedrock-protocol`.
4. Changed packets: for each, read the `via` types in the Mojang schema and change encode and decode to match. Removed packets: delete the class, its pool entry and its handler method.
5. Run `php-cs-fixer`, then `vendor/bin/phpstan analyze` and `vendor/bin/phpunit` in the package. Use a container built from pmmp-core's PHP stage, never a host PHP.
6. Where a schema leaves behaviour unclear, for example which variant follows a flag, use `/packet-re` (#5) against BDS, then record the answer in the runbook.

On release day, rerun Stage 1's docs-diff from the last preview tag to the release tag. Only that delta is left.

## Stage 3: Data (release day, needs BDS)

BDS supplies what the schemas cannot: block states, item tables, recipes, creative inventory. `tools/bds` (#3) runs it in a container. Downloading BDS accepts Mojang's EULA. Nasir accepted it for this pipeline on 2026-11-02 (the parent's `docs/decision-log.md`), for protocol work only.

Each data file's source is its row in the Decision table of `docs/decisions/002-bedrock-data-sources.md`, which has a row for every file in the package. `packages/bedrock-data/README.md` is not a source list: it is upstream's table, its "BDS mod" hooks BDS functions by names the Linux binary does not carry (ADR 001), and it has no row for `voxel_shapes.json`, `data_driven_blocks.nbt` or `jigsaw_structures_data.nbt`. Every file whose row names a source is produced again from that source every version, whether or not a diff flagged it; `canonical_block_states.nbt`'s row names #10's delta route. A row that says `neither` with `#5` names no source a run can produce the file from, and a row that says the runbook carries or keeps the file (`#10`) names none either. Such a file is not regenerated: the run carries it and records that it did (step 6). 1.26.70 first changed 7 of the package's 33 data files and left `data_driven_blocks.nbt` and `voxel_shapes.json` at 1.26.60, though ADR 002 gives BDS packets as the source of both, and a 1.26.70 client on the core built on that data drew every block with one dark texture (#110); #112 regenerated both files from BDS 1.26.70.3.

1. Dump protocol info and mapping files from BDS into `packages/bedrock-data`. Copy files, not folders.
2. Capture a packet trace with the decrypting tracer from `tools/bds` (#3), which writes the `read:` and `write:` base64 lines the generator expects. Join BDS with the real client through the root workspace's `../devtools/relay.js --upstream 127.0.0.1:<bds port>` on its own `RELAY_PORT`; the relay only carries the client to BDS, forwards encrypted RakNet and writes no file. Then run `php tools/generate-bedrock-data-from-packets.php <trace> <packages/bedrock-data>` from pmmp-core.
3. In `packages/bedrock-protocol`, run `php tools/update-from-bedrock-data.php` and the other `tools/generate-*.php` scripts the new data needs.
4. Block upgrade schema: run pmmp-core's `tools/blockstate-upgrade-schema-utils.php` on the new `*_to_current_block_map.bin` and add the output to `packages/bedrock-block-upgrade-schema/nbt_upgrade_schema/` under the next number.
5. Item upgrade schema: run pmmp-core's `tools/generate-item-upgrade-schema.php` and add the output to `packages/bedrock-item-upgrade-schema/id_meta_upgrade_schema/` under the next number.
6. Coverage gate: `node tools/data-coverage/coverage.js --version <version> --base origin/main --head HEAD`. Each data file must differ from `main`, the previous version, or have an entry in `docs/versions/<version>.data.json`: `{ "version": "<version>", "unchanged": { "<file>": { "source": "...", "run": "...", "sha256": "..." } } }`. The gate checks only that the three fields are not empty and that `sha256` is the file's hash at the head, so each entry must say only what is true. An entry is one of two kinds:
   1. Regenerated: the file's ADR 002 row names a source, the run produced the file from it, and the output is byte-identical to ours. `source` names that source, `run` names the run that produced it (a CI run URL, or the runbook section that holds the command and its output), and `sha256` is that output's hash. A file left alone is not this kind.
   2. Carried: the file's ADR 002 row names no source, a `neither. #5` row such as `block_properties_table.json`, or the runbook carries or keeps it, a `#10` row such as `r12_to_current_block_map.bin` or `banner_patterns.json`. `source` quotes the row, for example `ADR 002 r12_to_current_block_map.bin row: neither, unused since PocketMine-MP 5, carried unchanged by the runbook. #10`; `run` names the runbook section that records the decision to carry it, for example `docs/versions/<version>.md, Stage 3: carried data files`; `sha256` is the carried file's hash. It records a file carried, not regenerated, and is no evidence that the file is right for the new version. A run that does produce such a file names the ruling it follows in the runbook, as 1.26.70 derived `block_state_meta_map.json` and `block_id_to_item_id_map.json` by section 2 of the steward's rulings on #10; the file then differs from `main`, or its entry's `source` names that ruling and its `run` the run that derived it.

   CI fails the release pull request from `bedrock-<version>` into `main` while any file neither differs from `main` nor has an entry the gate accepts, and only reports on unit pull requests into the branch.
7. Palette cross-check, before Stage 5. The recorded traffic does not carry a palette: the capture is what BDS sends `tools/bds/tracer.js`, our headless client, and with any client BDS's StartGamePacket holds only the custom block definitions (`data_driven_blocks.nbt`'s source), the hashed-IDs flag and a palette checksum whose algorithm is not published, while no client sends its palette at all. So a state count and a hash of the sorted state list cannot be read from the traffic. Check instead:
   1. BDS's own state list against ours: `node tools/bds/script.js` compares the states BDS's Script API resolves with `canonical_block_states.nbt`, by count and every state in both directions. It must say content MATCH, or the runbook names each difference and the projection it prints that explains it.
   2. The capture's block network IDs against ours: `node tools/bds/decode.js` resolves each hashed ID in CreativeContentPacket and CraftingDataPacket to one state of `canonical_block_states.nbt`. An ID it cannot resolve is a MISMATCH.
   3. The palette snapshot: the runbook records `canonical_block_states.nbt`'s state count and sha256, and both results above.
   4. An independently published palette for the same version may be compared, read-only, by state count. No tool here hashes a sorted state list, and step 1's comparison in both directions is the stronger check. It is never a source: a difference is settled with BDS, never by copying.

## Stage 4: Core (pmmp-core)

Core changes go in pmmp-core on `bedrock-<version>`. Its `src/`, `generated/` and `resources/` are not edited by hand without a ruling, so agree with `steward` first how the changes are made. In a session opened in the parent workspace, deny rules on the Edit tool in its `.claude/settings.json` refuse such an edit. Nothing refuses it in a session opened elsewhere.

1. Point pmmp-core at this branch's packages. It resolves the four `axolotl-pm/*` packages from Packagist, and nothing reads its `deps/pmmp-updater` submodule. Until Riftal-Games/PocketMine-MP#301 it built from that submodule: four composer `path` repositories under `deps/pmmp-updater/packages/`, with `options.symlink: false` and a version for each in `options.versions`; a `COPY` of that folder in `docker/Dockerfile` before `composer install`; and a checkout of the submodule in CI. Taking this route again means restoring those on `bedrock-<version>` as Riftal-Games/PocketMine-MP#281 had them, moving the submodule to this branch's head, and running `composer update` for the four packages in a PHP container, never on the host.
2. Block mappings, a step of their own:
   1. `composer update-codegen` regenerates the block, state and item name constants from the new `canonical_block_states.nbt` and `required_item_list.json`.
   2. Map every new block, and every new state of an existing block, in `src/data/bedrock/block`: its serializer, its deserializer and the block's own properties. A new state on an old block is the easy one to miss; 1.26.70's is the repeater's `locked`. New or changed items go in `src/data/bedrock/item`.
   3. Regenerate the block factory consistency fixture, `tests/phpunit/block/block_factory_consistency_check.json`, with `tests/phpunit/block/regenerate_consistency_check.php`, and read its diff: every change in it must be a block this version changed.
3. `src/data/bedrock/WorldDataVersions.php`: `LAST_OPENED_IN` and `NETWORK` change every version. `BLOCK_STATES` changes often. `CHUNK`, `SUBCHUNK` and `STORAGE` rarely do.
4. `vendor/bin/phpstan analyze` until clean, `vendor/bin/phpunit tests/phpunit` until green.
5. Mapping check, both directions. Every state in `canonical_block_states.nbt` must deserialize in the core, and every block state the core knows must serialize to a state in that file. A state missing in either direction fails Stage 4. pmmp-core's `BlockSerializerDeserializerTest::testAllKnownBlockStatesSerializableAndDeserializable` serializes each state the core knows and reads it back, but checks neither that the result is in the palette nor that every palette state deserializes. Until pmmp-core carries a test of both directions, the version run adds one on pmmp-core's `bedrock-<version>`, and Stage 4 is not done until it passes.

## Stage 5: Verify

Run `/verify` (`node tools/verify/verify.js --core <pmmp-core dir>`), on the core branch from Stage 4, for items 1 and 3, and for LOADS with no plugins; item 2, LOADS with every riftal-game plugin, is still a separate check. Each verdict is reported separately on the PR, never in chat:

1. BUILDS: the image builds from the working branches.
2. LOADS: Done with every riftal-game plugin, no exception in the log.
3. REACHABLE: the pong advertises the new protocol number.
4. SCRIPTED: a bot scenario passes, once the bots speak the new version.
5. CLIENT: a real client on this PC on the new version joins, renders chunks, moves, breaks and places a block, opens a chest, takes damage, respawns, and rejoins.
6. Restart the server and confirm the world reloads with no upgrade errors. This catches a wrong `WorldDataVersions` constant.
7. Daylight view of the pit, part of CLIENT: one outdoor screenshot of the pit in daylight, from the spot the previous version's runbook records (position, yaw and pitch), set side by side with that version's screenshot from the same spot. A block that renders differently fails CLIENT. A dark cell or a flyover is not enough: that is how #110 got past check B. Record the spot and both screenshots' paths in the runbook. If the previous version has no such screenshot, take it on the image still deployed, before the new one replaces it.

PLAYABLE is never claimed. That is Nasir on a device.

## Stage 6: Release

1. Open a PR from `bedrock-<version>` to `main` here with `Closes #<issue>`. CI enforces the coverage gate on it. You never merge it yourself. Tag `v<version>` on the merge commit after it lands, never `bedrock-<version>`, which would share its name with the branch. Never rebase.
2. In pmmp-core: bump the submodule to that tag, bump `BASE_VERSION` in `src/VersionInfo.php` by a **minor** step, and open its pull request. Record the image tag.
3. If block or item data changed, tell `riftal-game` which, for `/test-server` before rollout.

## Stage 7: Record and improve

1. Finish `docs/versions/<version>.md`: each stage's start and end, downtime from Mojang's release to the merged image, the BDS build, and every incident.
2. Any stage over its budget in `/skill-incident` is an incident, even though it passed.
3. Update `tools/client-scan` snapshots and commit them.
4. Upstream as a signal: once Mojang has tagged the release, note in the runbook whether independent projects have shipped it and which data files their update touched, read from the names of the changed files only. A file they touched that we recorded unchanged has its evidence checked again. A data file they have and our package lacks is a gap, raised through `/skill-incident`.
5. Report to the session that gave you the work: version, protocol, image tag, downtime, incidents.

<!-- failure-block:start -->
## When this fails

Stop and follow `/skill-incident`. Do not retry blindly or work around the failure. Read `docs/lessons.md` first: the fix may already be known. Every failure ends in an incident file, and every new one in a reviewed lesson PR with a regression test.
<!-- failure-block:end -->
