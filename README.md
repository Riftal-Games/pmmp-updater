# pmmp-updater

The Bedrock protocol pipeline for the RiftalGames server: tools that show what a new Bedrock version changes, and our own copies of the protocol and data packages in `packages/`. The server does not build from these packages today; `CLAUDE.md` says what is in use.

Start with `CLAUDE.md`, then the skill for the job.

| Skill | Use |
|---|---|
| `/client-scan` | What the installed client says: version, gap, new packets, changed content |
| `/docs-diff` | What Mojang's protocol docs say changed between two versions |
| `/watch` | Whether a new Bedrock preview or release is out, and its issue |
| `/protocol-update` | Producing a version of the packages, from a Mojang preview to a verified core build |
| `/codegen` | Drafting the packet classes a version adds |
| `/verify` | Building and booting the core with these packages |
| `/skill-incident` | What every skill does when it fails |
