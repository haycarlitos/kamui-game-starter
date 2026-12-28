# Working in this repository

For coding agents and people new to the repo. `README.md` goes from an empty machine to the game
on mainnet; this file is how to change the code without breaking what the README promises.

## Layout

| Path | What | Toolchain |
|---|---|---|
| `world/` | A Dojo world: one model (`Position`), one action (`move`) | scarb 2.22.0, sozo 1.8.7 (pinned in `world/.tool-versions`) |
| `client/` | The web page: Kamui SDK, session calls, the look | Bun, TypeScript, no bundler |
| `scripts/` | `deploy.ts` (what `sozo migrate` does, on mainnet) and `move.ts` | Bun, starknet 10.8.0 |
| `preset.json` | The game's session preset, as submitted to the Kamui repository | |
| `deployments/mainnet.json` | The committed record of the mainnet deployment | |

## Check your change

```sh
(cd world && sozo build && sozo test)        # the world: two world tests, two model tests
(cd client && bun install && bun run typecheck && bun test)
(cd scripts && bun install)                 # deploy and move need a chain and the env in README sections 1 and 4
```

Run the client against a local keychain and backend (README section 2) or against the hosted
ones with `client/.env`, and play a few moves. `http://localhost:5177/?preview` shows the board
without a session, for look-and-feel work.

## Conventions

- **The client is three layers** (`theme.css` tokens, `game.css` layout, `fx.ts` and `explain.ts`
  behaviour and words). Restyle in the first two; the Kamui integration in `main.ts` stays as it
  is unless the SDK changes.
- **Every sentence the player reads** goes through `explain.ts` and follows the vocabulary in the
  Kamui repository's `skills/build-on-kamui/references/vocabulary.md`. Raw errors go to the
  History, never to the status line.
- **Accessible by default.** Status changes are announced through the live regions in
  `index.html`; controls are at least 44 px; every animation stops under reduced motion. Keep it
  that way when adding to the HUD.
- **English**, no em dashes or en dashes anywhere.
- **Secrets** (`DEPLOYER_PRIVATE_KEY`, the sponsor token, the paymaster key, the RPC URL with a key) come from the
  environment or `client/.env`, which git ignores. Never print them, never commit them.
- **The README is the test.** A change that alters a step, a version or an address updates the
  README in the same commit.

## For agents building their own game on Kamui

That is a different task from working on this repo. Install the skill from the Kamui repository
(`npx skills add starknet-innovation/kamui --skill build-on-kamui`, or copy `skills/build-on-kamui/`
into `.claude/skills/`) and start from README section 5, which has the prompts to paste. This
repository is the finished example the skill and the "Build a game" guide walk through.
