// The deployer moves its own piece once and reads it back: a smoke test of a deployed world.
// Same environment as deploy.ts; the addresses come from deployments/<chain>.json.
//   bun run move            Right (the default)
//   bun run move 3          Down: 0 Left, 1 Right, 2 Up, 3 Down
import { Account, RpcProvider, json, shortString } from 'starknet';

const RPC = process.env.STARKNET_RPC_URL;
const DEPLOYER = process.env.DEPLOYER_ADDRESS;
const DEPLOYER_KEY = process.env.DEPLOYER_PRIVATE_KEY;
if (!RPC || !DEPLOYER || !DEPLOYER_KEY) throw new Error('set STARKNET_RPC_URL, DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY');
const direction = process.argv[2] ?? '1';

const provider = new RpcProvider({ nodeUrl: RPC });
const chain = shortString.decodeShortString(await provider.getChainId());
const state = json.parse(await Bun.file(`${import.meta.dir}/../deployments/${chain === 'SN_MAIN' ? 'mainnet' : chain.toLowerCase()}.json`).text());
const account = new Account({ provider, address: DEPLOYER, signer: DEPLOYER_KEY });

const { transaction_hash } = await account.execute({ contractAddress: state.actions, entrypoint: 'move', calldata: [direction] });
const receipt = (await provider.waitForTransaction(transaction_hash)) as any;
console.log(`move ${direction}: ${transaction_hash} (${(Number(BigInt(receipt.actual_fee.amount)) / 1e18).toFixed(6)} STRK, ${receipt.execution_status})`);
const [player, x, y, moves] = await provider.callContract({ contractAddress: state.actions, entrypoint: 'position', calldata: [DEPLOYER] });
console.log(`position: x=${Number(x)} y=${Number(y)} moves=${Number(moves)} (player ${player})`);
