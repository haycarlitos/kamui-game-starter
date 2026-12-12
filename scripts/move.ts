// The deployer moves its own piece once and reads it back: a smoke test of a deployed world.
// Same environment as deploy.ts; the addresses come from deployments/<chain>.json.
//   bun run move            Right (the default)
//   bun run move 3          Down: 0 Left, 1 Right, 2 Up, 3 Down
import { Account, RpcProvider, shortString } from 'starknet';

const RPC = process.env.STARKNET_RPC_URL;
const DEPLOYER = process.env.DEPLOYER_ADDRESS;
const DEPLOYER_KEY = process.env.DEPLOYER_PRIVATE_KEY;
if (!RPC || !DEPLOYER || !DEPLOYER_KEY) throw new Error('set STARKNET_RPC_URL, DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY');
const direction = process.argv[2] ?? '1';
if (!['0', '1', '2', '3'].includes(direction)) throw new Error('direction must be 0 Left, 1 Right, 2 Up or 3 Down');

const provider = new RpcProvider({ nodeUrl: RPC });
const chain = shortString.decodeShortString(await provider.getChainId());
const file = `${chain === 'SN_MAIN' ? 'mainnet' : chain.toLowerCase()}.json`;
const state = await Bun.file(`${import.meta.dir}/../deployments/${file}`).json().catch(() => null);
if (!state?.actions) throw new Error(`deployments/${file} has no actions address yet: run bun run deploy first`);
const account = new Account({ provider, address: DEPLOYER, signer: DEPLOYER_KEY });

const { transaction_hash } = await account.execute({ contractAddress: state.actions, entrypoint: 'move', calldata: [direction] });
const receipt = (await provider.waitForTransaction(transaction_hash)) as any;
console.log(`move ${direction}: ${transaction_hash} (${(Number(BigInt(receipt.actual_fee.amount)) / 1e18).toFixed(6)} STRK, ${receipt.execution_status})`);
const [player, x, y, moves] = await provider.callContract({ contractAddress: state.actions, entrypoint: 'position', calldata: [DEPLOYER] });
console.log(`position: x=${Number(x)} y=${Number(y)} moves=${Number(moves)} (player ${player})`);
