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
| scarb | 2.13.1 | `asdf plugin add scarb && asdf install scarb 2.13.1` |
| sozo | 1.8.7 | `asdf plugin add sozo https://github.com/dojoengine/asdf-sozo.git && asdf install sozo 1.8.7` |
| katana (local only) | 1.8.x | `asdf plugin add katana https://github.com/dojoengine/asdf-katana.git && asdf install katana latest` |
| [bun](https://bun.sh) | 1.2 or later | per its docs |
| [docker](https://docs.docker.com/get-docker/) (local keychain only) | any recent | per its docs |

`world/.tool-versions` pins scarb and sozo for that folder, so `asdf` picks them when you `cd` there. Dojo 1.8 builds with Cairo 2.13.1 (Sierra 1.7), which Starknet mainnet accepts. Kamui's own contracts use a newer Cairo; the two never share a build.

## 1. The world, locally

```sh
cd world
katana --dev --dev.no-fee          # terminal 1: a local Starknet
sozo build && sozo test            # the two world tests and the two model tests
sozo migrate                       # terminal 2: deploys the world to katana
sozo inspect                       # prints the `kamui_game-actions` address: that is ACTIONS_ADDRESS
sozo execute kamui_game-actions move -c 1 --wait   # the deployer moves Right once
```

The `move` entry point takes one felt, the `Direction` variant: `0` Left, `1` Right, `2` Up, `3` Down. `position(player)` returns `player, x, y, moves`; a player who never moved is at `(0, 0)`.

## 2. Kamui, locally

The keychain and the backend come from the Kamui repository and run against the same network as the world. Follow `services/backend/README.md`, `services/pepper/README.md` and the "Run" section of `keychain/README.md` there, with `RPC_URL=http://localhost:5050` for katana. The outline:

```sh
git clone https://github.com/starknet-innovation/kamui && cd kamui
(cd services/backend && bun install && cp .env.example .env.local)   # fill RPC_URL, the relayer and SPONSOR_BUDGETS_FILE
(cd services/backend && bun run service:api)                          # http://localhost:3000
(cd keychain && bun install && bun scripts/prover-assets.ts && bun run server.ts)   # http://localhost:5173
```

The keychain also needs the pepper service and a Google OAuth client that allows `http://localhost:5173/callback`; the keychain README lists both. Signing in with a passkey alone works without the prover.

Give the game its own budget so `/sponsor` pays for moves and nothing else: in the file named by `SPONSOR_BUDGETS_FILE`, add an app entry with `"preset": "game-starter"` (shape in `services/backend/sponsor-budgets.example.json`), and point `PRESETS_DIR` at a folder holding this repository's `preset.json` with the `actions` address of your deployment. The backend refuses to start if the preset is missing, and refuses with `403 CALL_NOT_SPONSORED` any call the preset does not mark as sponsored. The keychain serves the same folder: start it with `PRESETS_DIR` too, so the approval screen shows "Move: moves your piece one square" instead of a bare selector.

## 3. The client

```sh
cd client
cp .env.example .env               # RPC_URL, ACTIONS_ADDRESS, KEYCHAIN_URL, API_URL, and the sponsor credentials
bun install                        # @kamui/sdk comes from ../../kamui/sdk until it is on npm: build it first
(cd ../../kamui/sdk && bun install && bun run build)
bun run start                      # http://localhost:5177
```

Open the page, click "Play with Kamui", sign in at the keychain, approve the session. The approval names the game and the one function it may call. Back on the page, the arrow keys or the buttons move your piece; the log shows each transaction hash and how long it took to confirm.

Until the SDK is published, the client's `package.json` points at a sibling checkout of the Kamui repository (`file:../../kamui/sdk`); the quickstart in the Kamui docs describes the same workaround with `npm pack`. Once `@kamui/sdk` is on npm, replace the `file:` dependency with the version.

## 4. Sepolia

```sh
cd world
export DOJO_ACCOUNT_ADDRESS=0x...   # a funded Sepolia account
export DOJO_PRIVATE_KEY=0x...       # never in a file that is committed
sozo build && sozo migrate --profile sepolia
sozo inspect --profile sepolia      # the actions address on Sepolia
```

Then:

1. Put the Sepolia `actions` address in `preset.json` under `SN_SEPOLIA`, and your public origin (bare `https://...`, no path) in `origins`.
2. Submit the preset: open a pull request to the Kamui repository adding `presets/game-starter.json` (the review process is in `presets/README.md` there). Until it is merged and deployed, the hosted keychain shows the request's raw scope with a note that it is not reviewed; the game still works.
3. Ask the Kamui team for the game's app key and sponsor token (quickstart, step 2) and put them in the client's `.env`. The backend operator adds the budget with `"preset": "game-starter"`.
4. Run the client with `KEYCHAIN_URL` pointing at the hosted Sepolia keychain and `RPC_URL` at a Sepolia node.

## 5. Mainnet

The same steps against `--profile mainnet`, a mainnet RPC and the mainnet keychain, with these differences:

- `preset.json` gets an `SN_MAIN` entry with the mainnet `actions` address. One preset covers both networks; the keychain picks the chain the account is on.
- A declare costs real STRK: the world, the model and the actions contract are three classes. Fund the deployer accordingly and keep its key out of the repository.
- Sponsorship on mainnet needs a budget with a preset; the backend's `FUNDING.md` describes the funding policy.

## What is deliberately small

One model, one action, no spawn, no Torii indexer: the client reads the player's square with a single `call` to the `position` view. A real game adds models and actions to `world/src` and entries to `preset.json`; every new function a session may call gets a name and a description there, and `sponsored` says whether the game pays for it.

## License

MIT; see `LICENSE`. `THIRD_PARTY.md` records what came from dojo-starter and the Kamui demo app.
