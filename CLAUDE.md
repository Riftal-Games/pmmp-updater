# pmmp-updater

Tools that show what a new Minecraft Bedrock version changes, our own copies of the four Bedrock protocol and data packages, and the skills that produce a new version of them from Mojang's documents. Nasir started it on 2026-11-01 so that a Bedrock release need not wait for a maintainer outside RiftalGames.

The parent workspace's [CLAUDE.md](../CLAUDE.md) holds what every repository shares: the hard rules, who decides, git, comments, this PC, how to talk to Nasir. This file adds what is specific here.

**This repository is public.** No addresses, local paths, account names, player details or secrets in any file, commit or pull request. CI runs on our own machine, so never approve a workflow run for an outsider's pull request.

## What it is for now

**The server does not run these packages.** Since 2026-12-11 `pmmp-core` takes its Bedrock libraries from Packagist, as upstream `axolotl-pm` resolves them (Nasir's decision, for 1.26.70). Whether later versions come from upstream or from here is open. Do not decide it in passing, and do not write as if it were decided.

| Part | State |
|---|---|
| `tools/watch`, `tools/docs-diff`, `tools/client-scan` | In use. They say when a version is coming, what it changes, and what the client on this PC speaks |
| `packages/` on `main` | Bedrock 1.26.60, protocol 2225, behind the server's 2259 |
| `bedrock-1.26.70` | Our own 1.26.70 build, protocol 2259. Never shipped. The client check that seemed to fail it ran an old image, so it is neither proven nor disproven (#10, #110, #115) |
| `bedrock-1.27.0` | Preview work for the next version (#80) |
| `/protocol-update`, `/verify` | Written for a core that builds from these packages. Today's core does not, and `/verify` refuses it |

So "BEHIND" from a tool here means behind **these packages**. For what the server speaks, read `pmmp-core`.

## Rules

1. **Mojang's protocol documents are read, never committed.** They are all rights reserved. Tools fetch them into a cache outside the repository. We commit our own code and short summaries, never their JSON.
2. **Mojang's server (BDS) is never committed or passed on.** Nasir accepted the Minecraft EULA for this pipeline on 2026-11-02, so tools may download it into a cache or a container layer, for protocol work only.
3. **Packages keep their upstream names** (`axolotl-pm/*`), because the core's `src/CoreConstants.php` holds their paths. Each keeps its licence: BedrockProtocol is LGPL-3.0, the other three are CC0.
4. **Unreleased versions stay off `main`**, on `bedrock-<version>`, until Mojang releases them.
5. **Bytes are exact.** In a Windows clone run `git config core.autocrlf false` and `git config core.eol lf` first. The packages set `text=auto` themselves, and without this their files change on checkout.
6. **Every tool has tests** in its own `test/`, on fixtures. A fix comes with the test that would have caught the problem.
7. **Never regenerate only some of the data.** A new version regenerates every file in `packages/bedrock-data`, or records proof that it did not change. Data left at the old version loads without an error and draws the wrong blocks.

## Layout

| Path | What |
|---|---|
| `packages/<name>/` | Our copy, imported with `git subtree --squash`. The import commit names the upstream commit |
| `tools/<tool>/` | Node 22 or later, no dependencies unless the tool says so |
| `.claude/skills/<skill>/SKILL.md` | Procedures. Each ends with the block in `FAILURE-BLOCK.md`, word for word |
| `docs/lessons.md` | One line per lesson. Every skill reads it first |
| `docs/incidents/` | One file per failure, `YYYY-MM-DD-<slug>.md` |
| `docs/versions/` | One runbook per Bedrock version |
| `docs/decisions/` | Structural decisions, such as where each data file comes from |

## Check

```bash
node tools/skills-lint/lint.js
node --test "tools/**/*.test.js"
```

`RIFTAL_LIVE=1` adds the checks against Mojang's published documents. PHP checks of the packages run in CI, or in a container with the core's PHP, never on Windows.

## When a skill or tool fails

Stop and follow `/skill-incident`. The incident is recorded, the run is fixed, and a separate `lesson` pull request changes the skill or script, adds a line to `docs/lessons.md` and adds a regression test. A fresh reviewer approves it, never the author.

No lesson may touch `CLAUDE.md`, `.claude/settings.json`, hooks or agent files, widen anyone's permissions, or delete a test. CI's `lesson bounds` check enforces it. The same incident twice goes to `steward` instead of a second patch.

## Branches

Work on `updater/<issue>-<slug>`, lessons on `updater/<issue>-lesson-<slug>`, a version on `bedrock-<version>`. CI treats any branch with `-lesson-` in its name as a lesson, so keep that word out of other names.
