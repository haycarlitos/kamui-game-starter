# Kamui game starter

A small on-chain game that shows what a game on [Kamui](https://github.com/starknet-innovation/kamui) feels like: the player signs in once with a passkey or a Google account, approves a session that may only call `move()` on the game, and then plays. Each move is a Starknet transaction signed by the session key and paid by the game's sponsor. Nothing to confirm, no gas to buy.

- `world/`: a [Dojo](https://dojoengine.org) world with one model (`Position`) and one action (`move`). Players stand on a 16 by 16 board.
- `client/`: a web page on the Kamui SDK. It connects with the game's reviewed preset and sends moves as sponsored session calls.
- `preset.json`: the game's [session preset](https://github.com/starknet-innovation/kamui/tree/main/presets), submitted to the Kamui repository so the keychain can show the request in words.

This README goes from an empty machine to a game on mainnet. Each step says what it needs; nothing is assumed from an earlier project.

## 0. Tools

| Tool | Version | Install |
|---|---|---|
| [asdf](https://asdf-vm.com) | any recent | per its docs |
| scarb | 2.22.0 | `asdf plugin add scarb && asdf install scarb 2.22.0` |
| sozo | 1.8.7 | `asdf plugin add sozo https://github.com/dojoengine/asdf-sozo.git && asdf install sozo 1.8.7` |
| [starknet-devnet](https://github.com/0xSpaceShard/starknet-devnet) (local only, optional) | 0.12 | `docker run --rm -p 127.0.0.1:5050:5050 shardlabs/starknet-devnet-rs:latest --seed 0` |
| [bun](https://bun.sh) | 1.2 or later | per its docs |
| [docker](https://docs.docker.com/get-docker/) (local devnet and keychain only) | any recent | per its docs |

`world/.tool-versions` pins scarb and sozo for that folder, so `asdf` picks them when you `cd` there. Starknet mainnet 0.14.4 declares only Sierra 1.10 classes, which is what Cairo 2.22 emits; Dojo 1.8 was released against Cairo 2.13 but builds unchanged on 2.22, and `world/Scarb.toml` asks for `starknet = "2.22.0"` for that reason. A build on 2.13 (Sierra 1.7) is refused by the mainnet gateway.

## 1. The world, locally

```sh
cd world
sozo build && sozo test            # the two world tests and the two model tests
```

To run the world locally, start starknet-devnet (section 0) in another terminal and deploy with the same script mainnet uses (section 4), pointed at it. Devnet prints its prefunded accounts at start, and `devnet_getPredeployedAccounts` returns them with their private keys:

```sh
cd scripts && bun install
export STARKNET_RPC_URL=http://127.0.0.1:5050
export DEPLOYER_ADDRESS=0x...       # one of the prefunded accounts (devnet_getPredeployedAccounts)
export DEPLOYER_PRIVATE_KEY=0x...
SCARB_PROFILE=dev bun run deploy    # prints the actions address: that is ACTIONS_ADDRESS
bun run move                        # moves the deployer's piece once and reads it back
```

Devnet identifies itself as `SN_SEPOLIA`, so the script keeps its progress in `deployments/sn_sepolia.json` (ignored by git); delete that file after restarting devnet. Verified on 10 December 2026 with starknet-devnet 0.12.0: four declares, the deploy, the registration and a move, about 5 STRK of devnet funds.

Katana does not work with this world: a Sierra 1.10 declare makes Katana 1.7.1 and 1.8.0-rc.9 panic (`crates/executor/src/blockifier/utils.rs`), reported as [dojoengine/katana#662](https://github.com/dojoengine/katana/issues/662), so there is no Katana or Slot step in this README until a Katana release accepts Sierra 1.10. `sozo migrate` and `sozo inspect` do not work with this world on any chain either: the build is Sierra 1.10 (see section 0) and sozo 1.8.7 cannot compile that to CASM; this repository was proven on mainnet and on devnet. The `move` entry point takes one felt, the `Direction` variant: `0` Left, `1` Right, `2` Up, `3` Down. `position(player)` returns `player, x, y, moves`; a player who never moved is at `(0, 0)`.

## 2. Kamui, locally

The keychain and the backend come from the Kamui repository and run against the same network as the world. Follow `services/backend/README.md`, `services/pepper/README.md` and the "Run" section of `keychain/README.md` there, with `RPC_URL=http://127.0.0.1:5050` for devnet. The outline:

```sh
git clone https://github.com/starknet-innovation/kamui && cd kamui
(cd services/backend && bun install && cp .env.example .env.local)   # fill RPC_URL, the relayer and SPONSOR_BUDGETS_FILE
(cd services/backend && bun run service:api)                          # http://localhost:3000
(cd sdk && bun install)                                               # the keychain imports the SDK's source, so its dependencies come first
(cd keychain && bun install && bun scripts/prover-assets.ts && bun run server.ts)   # http://localhost:5173
```

The keychain also needs the pepper service and a Google OAuth client that allows `http://localhost:5173/callback`; the keychain README lists both. Signing in with a passkey alone works without the prover.

Give the game its own budget so `/sponsor` pays for moves and nothing else: in the file named by `SPONSOR_BUDGETS_FILE`, add an app entry with `"preset": "game-starter"` (shape in `services/backend/sponsor-budgets.example.json`), and point `PRESETS_DIR` at a folder holding this repository's `preset.json` with the `actions` address of your deployment. The backend refuses to start if the preset is missing, and refuses with `403 CALL_NOT_SPONSORED` any call the preset does not mark as sponsored. The keychain serves the same folder: start it with `PRESETS_DIR` too, so the approval screen shows "Move: moves your piece one square" instead of a bare selector.

## 3. The client

```sh
cd client
cp .env.example .env               # RPC_URL, ACTIONS_ADDRESS, KEYCHAIN_URL, API_URL, and the sponsor credentials
bun install                        # @starknetfoundation/kamui-sdk 0.2.0 and starknet 11.12.0 from npm
bun run start                      # http://localhost:5177
```

Open the page, click "Play with Kamui", sign in at the keychain, approve the session. The approval names the game and the one function it may call. Back on the page, the arrow keys or the pad move your piece; the status line says what happened in words and the History keeps each transaction hash, linked to the explorer, with how long it took to confirm. The session is kept in the browser's `localStorage` and checked against the account at every load, so closing the tab does not ask for a new approval; "Disconnect" forgets it. The server refuses to start when `preset.json` does not name `ACTIONS_ADDRESS`, because the sponsor would then refuse every move.

A session covers two hours and 200 moves by default (`SESSION_HOURS` and `SESSION_MOVES` in `client/.env`). When under a tenth of either is left, the session chip says so ("session running out, 14 moves left") and a Renew button appears: one approval at the keychain, through `beginExtend`, gives the same session key fresh moves and time, and the game goes on. A denied renewal changes nothing; the current session runs to its end, and the page then offers Connect again.

The client depends on the published SDK, `@starknetfoundation/kamui-sdk` 0.2.0 (on npm since 10 December 2026), with `starknet` 11.12.0 as its peer. The scripts in `scripts/` keep `starknet` 10.8.0: they never import the SDK, and they were verified with that version. Verified on 10 December 2026 against the Kamui `main` branch (keychain and backend at commit `968c348`): one session grant and six sponsored moves on mainnet, 7.2 to 7.5 seconds each.

### Make it yours

The client is three layers, so a studio can restyle it without touching the Kamui integration:

| File | What it is | Change it when |
|---|---|---|
| `client/theme.css` | Every colour, size and motion token, with dark, light and `auto` themes. Same names and values as the keychain's `keychain/theme/tokens.css`, so the game and the keychain it opens look like one product. | You want your own palette, type or board size. Most restyles end here. |
| `client/game.css` | Layout and effects, written against the tokens only. | You want another layout. |
| `client/fx.ts` | What the player sees happen: the piece sliding with a spring, the trail of visited cells, the burst and the floating "+1 in 7.2 s" on each confirmation, the HUD numbers counting up, the streak (consecutive moves confirmed in under 15 s), the status line, short synthesised sounds with a mute switch, haptics on phones. `main.ts` only calls `sent`, `confirmed`, `failed`, `notice`, `status`, `budget`, `place` and `session`; implement the `GameFx` interface to replace all of it (`QuietFx` is the no-effects version). | You want different feedback, or none. |
| `client/explain.ts` | The sentence the player reads for each thing that can go wrong (a sponsor refusal, a session that ended, a node that cannot be reached). The raw text stays in the History. | You want other words, or another language. |

Open `http://localhost:5177/?preview` to work on the look without a session: the board, a piece and the pad are there, moves are pretend and nothing is sent. Keys are not blocked while a move is in flight: each key press is its own transaction, prepared in order (session nonces are handed out one at a time) and confirmed a few seconds later, so a player can press five arrows in a second and watch them land one by one. Up to six moves can be in flight; a held key counts once; a step off the board is refused on the page and costs nothing.

`KAMUI_THEME=dark` or `light` pins a theme (default `auto`, the device's setting), `EXPLORER_URL` changes where transaction hashes in the log link to, and every animation stops under the device's reduce-motion setting. No fonts are loaded; Inter is used where installed.

## 4. Mainnet

The game runs on mainnet from the start; there is no Sepolia step.

```sh
cd scripts && bun install
export DEPLOYER_ADDRESS=0x...       # a funded mainnet account (about 120 STRK of declares)
export DEPLOYER_PRIVATE_KEY=0x...   # never in a file that is committed
export STARKNET_RPC_URL=https://...  # a mainnet JSON-RPC endpoint
bun run deploy
```

`scripts/deploy.ts` does what `sozo migrate` does: it declares the four classes (world, actions, the model and the event), deploys the world, registers the namespace and the resources, initialises `actions` and grants it the namespace, then checks the world agrees. Progress is written to `deployments/mainnet.json`, so a rerun resumes. `bun run move` then moves the deployer's own piece once and reads it back, a smoke test of the deployment. The reference deployment is in that file: world `0x248ea2bc...12b8c2`, actions `0xb95737c0...5d981`, four declares and two transactions, about 102 STRK on 10 December 2026. `sozo migrate` itself cannot reach mainnet today: it embeds a Sierra 1.7 compiler and mainnet 0.14.4 accepts only Sierra 1.10 classes, so it stops at "Cannot compile Sierra version 1.10.0". Keep using `sozo build` and `sozo test`; the local devnet flow in section 1 uses the same script.

Then:

1. Put the mainnet `actions` address (printed at the end, also in `deployments/mainnet.json`) in `preset.json` under `SN_MAIN`, and your public origin (bare `https://...`, no path) in `origins`.
2. Submit the preset: open a pull request to the Kamui repository adding `presets/game-starter.json` (the review process is in `presets/README.md` there). Until it is merged and deployed, the hosted keychain shows the request's raw scope with a note that it is not reviewed; the game still works.
3. Ask the Kamui team for the game's app key and sponsor token (quickstart, step 2) and put them in the client's `.env`. The backend operator adds the budget with `"preset": "game-starter"`; the sponsor's relayer pays for every move the preset marks sponsored.
4. Run the client with `KEYCHAIN_URL` pointing at the hosted keychain and `RPC_URL` at a mainnet node.
5. On the backend that serves this game's `/sponsor`, set `TRUSTED_PROXY_HOPS=1` and raise the sponsor route's per-client limit, for example `RATE_LIMITS=sponsor=60/600`. The game server proxies every player's call and appends their address to `X-Forwarded-For`; without the hop count the backend keys its limit on the game server's own address, so every player shares one bucket of 30 calls per minute. And one player alone can make about 50 per minute (six moves in flight, each about 7.5 s), so the default 30 per client would refuse moves in normal play.

### Reference run: ten moves through a session

On 10 December 2026 the client played on mainnet end to end: a Kamui account signed in to the keychain, approved the `game-starter` preset's session, and sent ten moves with the arrow keys. Each move was a session call paid by this game's budget through `/sponsor`, confirmed 7 to 8 seconds after the key press, about 0.09 STRK each. The session grant and the ten transaction hashes are in the Kamui docs, "Build a game on Kamui", section "On mainnet".

That run had the keychain and the backend on one machine against mainnet. The backend ran in PostgreSQL mode with a funding policy whose app entry names this preset, and `client/.env` carried the matching `SPONSOR_APP_KEY` and `SPONSOR_SERVER_TOKEN` (FUNDING.md in the Kamui repository). Against the hosted keychain the client is the same; only `KEYCHAIN_URL`, `API_URL` and the credentials change.

## What is deliberately small

One model, one action, no spawn, no Torii indexer: the client reads the player's square with a single `call` to the `position` view. A real game adds models and actions to `world/src` and entries to `preset.json`; every new function a session may call gets a name and a description there, and `sponsored` says whether the game pays for it.

## License

MIT; see `LICENSE`. `THIRD_PARTY.md` records what came from dojo-starter and the Kamui demo app.
