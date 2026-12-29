# Kamui game starter

A small on-chain game that shows what a game on [Kamui](https://github.com/starknet-innovation/kamui) feels like: the player signs in once with a passkey or a Google account, approves a session that may only call `move()` on the game, and then plays. Each move is a Starknet transaction signed by the session key and paid by the game. Nothing to confirm, no gas to buy.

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
| [starknet-devnet](https://github.com/0xSpaceShard/starknet-devnet) (local only, optional) | 0.12 | `docker run --rm -p 127.0.0.1:5050:5050 shardlabs/starknet-devnet-rs:0.12.0 --seed 0` |
| [Bun](https://bun.sh) | 1.2 or later | per its docs |
| [Docker](https://docs.docker.com/get-docker/) (local devnet and keychain only) | any recent | per its docs |

`world/.tool-versions` pins scarb and sozo for that folder, so `asdf` picks them when you `cd` there. Starknet mainnet 0.14.4 declares only Sierra 1.10 classes, which is what Cairo 2.22 emits; Dojo 1.8 was released against Cairo 2.13 but builds unchanged on 2.22, and `world/Scarb.toml` asks for `starknet = "2.22.0"` for that reason. A build on 2.13 (Sierra 1.7) is refused by the mainnet gateway.

## 1. The world, locally

```sh
# from the repository root
cd world
sozo build && sozo test            # the two world tests and the two model tests
```

To run the world locally, start starknet-devnet (section 0) in another terminal and deploy with the same script mainnet uses (section 4), pointed at it. Devnet prints its prefunded accounts at start, and `devnet_getPredeployedAccounts` returns them with their private keys:

```sh
# from the repository root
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

The keychain and the backend come from the Kamui repository. They need the Kamui account class and the registry on the chain they serve; Kamui's own READMEs set that up for Sepolia, and the runs in this README used them on mainnet. A bare devnet also needs `declare:account` and `deploy:registry` from `services/backend`, which this README does not cover. Follow `services/backend/README.md`, `services/pepper/README.md` and the "Run" section of `keychain/README.md` there. The outline:

```sh
git clone https://github.com/starknet-innovation/kamui && cd kamui
bun install                                                            # one install for the workspace: sdk, keychain, backend, shared
(cd services/backend && cp .env.example .env.local)                    # fill RPC_URL and the relayer; leave FUNDING_POLICY_FILE empty for the development budget
(cd services/backend && bun run service:api)                           # http://localhost:3000
(cd keychain && bun scripts/prover-assets.ts && bun run server.ts)     # http://localhost:5173
```

The keychain also needs the pepper service and a Google OAuth client that allows `http://localhost:5173/callback`; the keychain README lists both. Signing in with a passkey alone works without the prover.

Without a funding policy the backend sponsors any call from its anonymous development budget (120 an hour on a testnet, off on mainnet) and does not enforce the preset; that is enough to play locally. To make `/sponsor` pay for moves and nothing else, give the game an app entry in the file named by `FUNDING_POLICY_FILE` (shape in `services/backend/funding-policy.example.json`, fields in `services/backend/FUNDING.md`) with `"preset": "game-starter"` and a `credentialHash`, and put the matching key and token in `client/.env` as `SPONSOR_APP_KEY` and `SPONSOR_SERVER_TOKEN`. Point `PRESETS_DIR` at a folder that holds a copy of this repository's `preset.json` saved as `game-starter.json` (the id is the file name) with the `actions` address of your deployment. For a testnet deployment add an `SN_SEPOLIA` entry under `chains` with the address from `deployments/sn_sepolia.json`, and keep the `SN_MAIN` entry: CI compares it with `deployments/mainnet.json`, and `presets/schema.json` allows those two chains only. The backend refuses to start if the preset is missing or has no scope for its chain (`PRESET_MISSING`), and the keychain shows a request's raw scope with a note that it is unverified when the preset does not cover the network.

## 3. The client

```sh
# from the repository root
cd client
cp .env.example .env               # RPC_URL, ACTIONS_ADDRESS, KEYCHAIN_URL, and who pays: PAYMASTER_URL or API_URL
bun install                        # @starknetfoundation/kamui-sdk 0.5.1 and starknet 11.12.0 from npm
bun run start                      # http://localhost:5177
```

Open the page, click "Play with Kamui", sign in at the keychain, approve the session. The approval names the game and the one function it may call. Back on the page, the arrow keys or the pad move your piece; the status line says what happened in words and the History keeps each transaction hash, linked to the explorer, with how long it took to confirm. The session is kept in the browser's `localStorage` and checked against the account at every load, so closing the tab does not ask for a new approval; "Forget this session" (two clicks) forgets it on this device. The server refuses to start when `preset.json` does not name `ACTIONS_ADDRESS`, because the sponsor would then refuse every move.

A session covers two hours and 200 moves by default (`SESSION_HOURS` and `SESSION_MOVES` in `client/.env`). When under a tenth of either is left, the session chip says so ("session running out, 14 moves left") and a Renew button appears: one approval at the keychain, through `beginExtend`, gives the same session key fresh moves and time, and the game goes on. A denied renewal changes nothing; the current session runs on. When its moves are spent the pad rests and Renew stays; when it expires, or the account stops accepting it, the page says why and offers Start a new session.

The client depends on the published SDK, `@starknetfoundation/kamui-sdk` 0.5.1 (on npm since 29 December 2026), with `starknet` 11.12.0 as its peer. The scripts in `scripts/` keep `starknet` 10.8.0: they never import the SDK, and they were verified with that version. Verified on 10 December 2026 against the Kamui `main` branch of that day (keychain and backend at commit `968c348`; section 2 above describes `main` as of 12 December, after the funding policy replaced the budgets file): one session grant and ten sponsored moves on mainnet, 7.2 to 7.8 seconds each (the table is in the Kamui docs, `docs/guide/games.md`, "On mainnet").

### Make it yours

The client is three layers, so a studio can restyle it without touching the Kamui integration:

| File | What it is | Change it when |
|---|---|---|
| `client/theme.css` | Every colour, size and motion token, with dark, light and `auto` themes. Same names and values as the keychain's `keychain/theme/tokens.css`, so the game and the keychain it opens look like one product. | You want your own palette, type or board size. Most restyles end here. |
| `client/game.css` | Layout and effects, written against the tokens only. | You want another layout. |
| `client/fx.ts` | What the player sees happen: the piece sliding with a spring, the trail of visited cells, the burst and the floating "+1 in 7.2 s" on each confirmation, the HUD numbers counting up, the streak (consecutive moves confirmed in under 15 s), the status line, short synthesised sounds with a mute switch, haptics on phones. `main.ts` only calls `mount`, `sent`, `confirmed`, `failed`, `notice`, `status`, `budget`, `place` and `session`; implement the `GameFx` interface to replace all of it (`QuietFx` is the no-effects version). | You want different feedback, or none. |
| `client/explain.ts` | The sentence the player reads for each thing that can go wrong (a sponsor refusal, a session that ended, a node that cannot be reached). The raw text stays in the History. | You want other words, or another language. |

Open `http://localhost:5177/?preview` to work on the look without a session: the board, a piece and the pad are there, moves are pretend and nothing is sent. Keys are not blocked while a move is in flight: each key press is its own transaction, prepared in order (session nonces are handed out one at a time) and confirmed a few seconds later, so a player can press five arrows in a second and watch them land one by one. Up to six moves can be in flight; a held key counts once; a step off the board is refused on the page and costs nothing.

`KAMUI_THEME=dark` or `light` pins a theme (default `auto`, the device's setting), `EXPLORER_URL` changes where transaction hashes in the log link to, `PORT` moves the server off 5177, and every animation stops under the device's reduce-motion setting. No fonts are loaded; Inter is used where installed. `GAME_PANEL=compact` hides the pad (arrow keys still move) and opens the History, so a 9:16 viewport shows the board and the log together; it is for recordings and demos. The browser reads the chain through the server's `/rpc` relay, so `RPC_URL` may carry a key; `RPC_PUBLIC_URL` names a keyless node the browser may call directly instead. A page refresh re-reads the position once and starts an empty History: moves that were in flight still land, but are not shown landing.

## 4. Mainnet

The game runs on mainnet from the start; there is no Sepolia step.

```sh
# from the repository root
(cd world && sozo build --profile mainnet)   # writes world/target/mainnet, which deploy.ts reads by default
cd scripts && bun install
export DEPLOYER_ADDRESS=0x...       # a funded mainnet account (the reference deployment cost 102 STRK, almost all declares; fund 120 for headroom)
export DEPLOYER_PRIVATE_KEY=0x...   # never in a file that is committed
export STARKNET_RPC_URL=https://...  # a mainnet JSON-RPC endpoint (ESTIMATE_RPC_URL names another one for fee estimates, if yours refuses them)
bun run deploy
```

`scripts/deploy.ts` does what `sozo migrate` does: it declares the four classes (world, actions, the model and the event), deploys the world, registers the namespace and the resources, initialises `actions` and grants it the namespace, then checks the world agrees. Progress is written to `deployments/mainnet.json`, so a rerun resumes. `bun run move` then moves the deployer's own piece once and reads it back, a smoke test of the deployment. The reference deployment is in that file: world `0x248ea2bc...12b8c2`, actions `0xb95737c0...5d981`, four declares and two transactions, about 102 STRK on 10 December 2026. `sozo migrate` itself cannot reach mainnet today: it embeds a Sierra 1.7 compiler and mainnet 0.14.4 accepts only Sierra 1.10 classes, so it stops at "Cannot compile Sierra version 1.10.0". Keep using `sozo build` and `sozo test`; the local devnet flow in section 1 uses the same script.

Then:

1. Put the mainnet `actions` address (printed at the end, also in `deployments/mainnet.json`) in `preset.json` under `SN_MAIN`, and your public origin (bare `https://...`, no path) in `origins`.
2. This game's preset is merged as `presets/game-starter.json` in the Kamui repository. For your own game, open a pull request adding `presets/<your-id>.json` (the review process is in `presets/README.md` there). Until it is merged and deployed, the hosted keychain shows the request's raw scope with a note that it is not reviewed; the game still works.
3. Get an API key from a paymaster that sponsors calls, and put it in `client/.env` with its address (`PAYMASTER_URL`, `PAYMASTER_API_KEY`). On mainnet the game pays for its own moves this way; Kamui's hosted backend has no budget for apps there.
4. Set `KEYCHAIN_URL=https://keychain.kamui.page` and `RPC_URL` to a mainnet node, and run the client.

### Who can spend your paymaster's balance

This game has no login, so anyone can post to `/api/sponsor`. `client/paymaster.ts` pays for one thing only: a single `move` on `ACTIONS_ADDRESS`, signed by a session, from an account of a class the keychain uses. Before it pays, it runs the move against the node without sending it, so the account itself checks the signature, the session and the nonce. Then come the limits: once per signed move, 60 moves a minute for one account (`PAYMASTER_MOVES_PER_MINUTE`) and 500 a day for everybody (`PAYMASTER_MOVES_PER_DAY`). A move cost 0.07 to 0.11 STRK on 28 December 2026 and 0.22 to 0.28 on 29 December, when the paymaster added a tip to each transaction. At those prices 500 moves are 35 to 140 STRK.

- **The counts are kept in memory.** A restart forgets them, and two servers would count apart. For more than one server, move them to a shared store.
- **The daily limit counts moves, not STRK.** A sponsored request carries no fee limit, so set one with your paymaster too.
- **One person with many accounts can use up the day.** If that matters, put a login in front of the route.
- **Kamui pays for the session's approval.** The keychain sends it, so your paymaster only pays for moves.

### With a Kamui backend instead

Leave `PAYMASTER_URL` empty and the moves go to `API_URL`'s `/sponsor` with `SPONSOR_APP_KEY` and `SPONSOR_SERVER_TOKEN`. The backend's operator adds the budget with `"preset": "game-starter"`. On that backend set `TRUSTED_PROXY_HOPS=1` and raise the per-client limit, for example `RATE_LIMITS=sponsor=60/600`: this server appends each player's address to `X-Forwarded-For`, and without the hop count every player shares one bucket of 30 calls a minute, while one player alone can make about 50. If the game server sits behind a load balancer, count that hop too (`TRUSTED_PROXY_HOPS=2`).

### Reference run: moves paid by the game's own paymaster

On 28 December 2026 a player signed in at the hosted mainnet keychain in a browser, approved the session and made eight moves, paid by Chipi Pay's paymaster through this server. All eight landed, for 0.58 STRK in total: 0.083 for the first, 0.076 for the second and 0.070 for each of the rest. The first is `0x55d4acfed05281387020327848b9ee67d6b46c022a861eb5d51efd4745cf23c` and the last `0x43a0df4cd33b39d47be691c272861872e50f58af258333485d7e3428a593e50`.

On 29 December 2026 the client played again in a browser, on SDK 0.5.1: eleven moves, all landed, for 2.53 STRK in total. Each used the same gas as the day before (4,228,240 L2 gas), and about 1.84 STRK of the total was the tip the paymaster chose, 36 to 51 gfri per unit of L2 gas; on 28 December it chose none. The first is `0x4a61147010b3b45bb955fab79133c5c0488f144ee1c4faf12782d5a6711b895` and the last `0x10e2bcf7a12214e101d376bcd5a595c1f42d661ca9ff23b323c6e5f9bcd076c`.

On 28 December, before the browser run, a script played three moves on mainnet through this server, with the same paymaster. They were started together and all landed:

| Move | Transaction | Fee (STRK) |
|---|---|---:|
| Right | `0x52ca22c6d220a8711bf2831e03d2442f17c523c43eaa83468b73304d3482318` | 0.084 |
| Down | `0x7b0bcda54e8f134d0c988a4fb4627159ec8cfb7b3568d50d5f3257cac13be9c` | 0.077 |
| Right | `0x46cd0e9ebbd6187f38fb680dc467f3c866f010e593856f5b41da8553f335071` | 0.070 |

The server refused a forged signature, a call to another function, a move posted twice and a move that had already landed, and paid for none of them. The account was a test account of an older class, named in `KAMUI_ACCOUNT_CLASSES` for that run, and its session was approved by a script.

### Reference run: ten moves through a session

On 10 December 2026 the client played on mainnet end to end: a Kamui account signed in to the keychain, approved the `game-starter` preset's session, and sent ten moves with the arrow keys. Each move was a session call paid by this game's budget through `/sponsor`, confirmed 7 to 8 seconds after the key press, about 0.09 STRK each. The session grant and the ten transaction hashes are in the Kamui docs, ["Build a game on Kamui", section "On mainnet"](https://github.com/starknet-innovation/kamui/blob/main/docs/guide/games.md#on-mainnet).

That run had the keychain and the backend on one machine against mainnet. The backend ran in PostgreSQL mode with a funding policy whose app entry names this preset, and `client/.env` carried the matching `SPONSOR_APP_KEY` and `SPONSOR_SERVER_TOKEN` (`services/backend/FUNDING.md` in the Kamui repository). Against the hosted keychain the client is the same; only `KEYCHAIN_URL`, `API_URL` and the credentials change.

### Reference run: a passkey, a session that runs out, a renewal

On 12 December 2026 the same account played again with no device key at all. Every step after the first was signed by a passkey in the browser's authenticator (a WebAuthn P-256 credential, owner kind `WEBAUTHN_P256`), and the session was short on purpose: the client ran with `SESSION_MOVES=10`, so the renewal path was exercised too. The keychain and the backend ran on one machine against mainnet, as above. Timings are from the key press or the click to the client's `confirmed` line.

| Step | Signed by | Transaction | Seconds | Fee (STRK) |
|---|---|---|---|---|
| Add the passkey as an owner | device key | `0x1d5d4703ae9ad7a0cf493dac34374cd13d9e253e19e7778dd1486943de729a1` | 12 | 2.176 |
| Forget the device, sign in with the passkey, approve the session | passkey | `0xfb78d4123879738a209e81794779ae39b988bd78ab526a3474b4ae316b824b` | 11 | 2.108 |
| Move 1, Down | session key | `0x6ef9361f0c2434a6a778045fb6f04b2a1a5bbd58207c9b64a64ba4aa09cac0b` | 7.6 | 0.097 |
| Move 2, Down | session key | `0x5c81a89683fda0c62897b85f7f5a5bbdebaa3567fae79ff780a970d1f276074` | 3.9 | 0.097 |
| Move 3, Left | session key | `0x62f0ef6f7c0da62698e83ff94d3a6a7c6b2b4d1099f49871d26ac7a20d633bd` | 3.8 | 0.097 |
| Move 4, Up | session key | `0x2936938c87c37c48bc712ede52e69d85e7b7a55dd99e0a3a8bcbe04ac293b25` | 6.3 | 0.097 |
| Move 5, Right | session key | `0x3e5f1d0c97cf388b13f6f80fc5e7fa236433cb0d75801ab6aeda5f77e3204d3` | 5.0 | 0.097 |
| Move 6, Down | session key | `0x4aed34e0f5e4abeb31f79c41c16fdffb36429730b125523b0dfac5467f6665b` | 6.3 | 0.097 |
| Move 7, Left | session key | `0x4a23a0bf3e94e713b138a24133259aedab68e13cd64edd90ec493ef885b05ba` | 3.8 | 0.097 |
| Move 8, Up | session key | `0x4f145e7b09c501b8a55fc22a4d984c839de79731903b819ae1c1074e7d71000` | 6.3 | 0.097 |
| Move 9, Right (the chip says "session running out", Renew appears) | session key | `0x51ced8cf5ec08ee9af5f0ab4bd214fdc1c8ccce80e8131ad2a0f298ee421611` | 5.1 | 0.097 |
| Renew the session | passkey | `0xb5e0f9dbf1d975e6ed4559bc84883f105862caff801176703402f39d6e6f14` | 12 | 2.081 |
| Move 10, Down, on the renewed session | session key | `0x75ee46f4687363089919ef8c44c9efee08126fe522962d887ea686ec7737739` | 5.0 | 0.097 |
| Move 11, Left | session key | `0x1a094dbb62703a3aafbd1c85f619845a27b84e3ede22814105d285772254a94` | 6.4 | 0.097 |

Two things the numbers show. A move costs about 0.1 STRK because the session key is a Stark key and the account validates it with the native curve; the three transactions that verified a WebAuthn signature (adding the passkey, which signs its own acceptance; the sign-in; the renewal) cost about 2.1 STRK each, because a WebAuthn assertion is two SHA-256 passes over the authenticator data and the client data, then a secp256r1 check through the syscall. Long sessions are what keep a game cheap: the 200-move, two-hour default means one passkey signature per couple of hours of play. And a backend that caps the fee it will pay per transaction has to leave room for those passkey transactions, not only for moves; this run needed a `wallet` ceiling above 2 STRK in the funding policy, and "Starknet fees are higher right now than Kamui will pay for one transaction. Try again when the network is quieter" is what the keychain shows when it is too low.

### Verified again on 14 December, after the audit

With the audited client (PR #7 and #8), the same account played three more sessions on mainnet, each approved with the device key and each of ten moves: at 1280x720 (first move `0x32c019d1ffc31d33a355137e7c22cce83d0fcba11431fc3f82e6824c734b77b`), at 540x960 (`0x42d73e9f1e4794ff3bb1c47c144f286fb6b74159087c996b57671f4a7accc92`) and at 1280x720 again with the board capped to the viewport (`0x73ebbf9f077d8d222dc90668e1b7e299a79c1a0b777ea7aebd32442d884b059`). The thirty moves confirmed in 4.1 to 9.3 s, none needed a second press. An earlier take that day lost one move for 4 min 13 s: the relayer's nonce had got one ahead of a gap after a gateway refusal that the backend could not classify (kamui issue #143, fixed in PR #144), and the client of the time gave up after two minutes. That is why the client now keeps watching a slow move for ten minutes before it reports it unconfirmed.

## 5. Build your own game with a coding agent

Most Kamui integrations are now written with a coding agent in the loop. The Kamui repository ships a skill for that, [`build-on-kamui`](https://github.com/starknet-innovation/kamui/tree/main/skills/build-on-kamui), reviewed and merged by the Kamui maintainers on 14 December 2026 (kamui PR #123): the facts agents get wrong, the browser flow, the sponsor route, renewals, the error codes and what to do for each, the words to show players, and a checklist to run before saying it works. A test in the SDK keeps it honest: every function the skill names is one the SDK exports. This repository is the finished example the skill points at, and the ["Coding agents"](https://starknet-innovation.github.io/kamui/guide/agents) page of the docs is the long version of this section.

### Install the skill

```sh
npx skills add starknet-innovation/kamui --skill build-on-kamui   # writes it where your agent looks
```

Or copy `skills/build-on-kamui/` from the Kamui repository into `.claude/skills/` (Claude Code) or the folder your agent names in its docs. For an agent without skills, the whole docs site is one file: `https://starknet-innovation.github.io/kamui/llms-full.txt`.

### Prompt: a new game from this starter

Copy, fill in the angle brackets, paste:

```text
Build a game on Kamui, starting from the reference game at https://github.com/haycarlitos/kamui-game-starter: clone it and read README.md and AGENTS.md first. Use the build-on-kamui skill; if it is not installed, read https://github.com/starknet-innovation/kamui/blob/main/skills/build-on-kamui/SKILL.md and the two files under its references/.

The game: <one paragraph: the board or world, what a player does, what lives on chain>.

Keep the starter's shape. A Dojo world in world/ (scarb 2.22.0 and sozo 1.8.7, pinned in world/.tool-versions; deploy with scripts/deploy.ts, since sozo migrate cannot reach mainnet with this build). A client in client/ on @starknetfoundation/kamui-sdk that connects with the game's preset and sends every action as a sponsored session call. A preset.json that names every function a session may call, with a name, a description and whether the game pays for it.

Only I know these. Use them as given; the private one never goes in a file that is committed.
- Keychain: <https://... and its network, SN_MAIN or SN_SEPOLIA>.
- Who pays: my SNIP-29 paymaster, <https://...>. This server reads its address and key as PAYMASTER_URL and PAYMASTER_API_KEY in client/.env.
- Preset id: <my-game>, to be submitted as presets/<my-game>.json in the Kamui repository.

Every sentence a player reads follows the skill's references/vocabulary.md; raw errors go to the History, never to the status line. English, no em dashes or en dashes anywhere. Before you say it works, run the checks in AGENTS.md and the skill's references/checklist.md, and tell me which items you ran and which you could not.
```

### Prompt: add to this game

```text
In this repository (the Kamui game starter: read AGENTS.md and README.md first, and use the build-on-kamui skill), add <the feature: a model, an action, a screen>.

The world change goes in world/src with a test next to the existing ones. Every new function a session may call gets an entry in preset.json (entrypoint, name, description, sponsored); without it the keychain shows the request as not reviewed and the sponsor refuses the call with CALL_NOT_SPONSORED. The client change stays within the three layers of "Make it yours" in the README: theme.css for tokens, game.css for layout, fx.ts and explain.ts for what the player sees and reads; main.ts changes only for the new calls.

Run the checks in AGENTS.md. If a step, a version or an address changed, update README.md in the same change. English, no em dashes.
```

### What the agent cannot do for you

Fund the deployer (section 4), get a paymaster account and its API key, open the pull request that submits the preset (it can write the file and the description), and approve a session at the keychain: that click is the player's.

## What is deliberately small

One model, one action, no spawn, no Torii indexer: the client reads the player's square with a single `call` to the `position` view. A real game adds models and actions to `world/src` and entries to `preset.json`; every new function a session may call gets a name and a description there, and `sponsored` says whether the game pays for it.

## License

MIT; see `LICENSE`. `THIRD_PARTY.md` records what came from dojo-starter and the Kamui demo app.
