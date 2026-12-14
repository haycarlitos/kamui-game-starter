// Declares and deploys the world, doing by hand what `sozo migrate` does, on mainnet or on a local
// starknet-devnet.
//
// Why not sozo: mainnet 0.14.4 declares only Sierra 1.10 classes (Cairo 2.22). Dojo 1.8 builds on
// Cairo 2.22, but sozo 1.8.7 carries a Sierra 1.7 compiler and cannot produce the CASM hash a
// declare needs ("Cannot compile Sierra version 1.10.0 with the current compiler"), on any chain.
// Scarb writes the CASM itself (`casm = true` in world/Scarb.toml), so this script declares with it.
//
// Environment (export them in the shell that runs this, never in a file of the repo):
//   DEPLOYER_ADDRESS, DEPLOYER_PRIVATE_KEY   a funded account (mainnet: the reference deployment cost 102 STRK;
//                                            devnet: one of its prefunded accounts)
//   STARKNET_RPC_URL                         a JSON-RPC v0.9 or v0.10 endpoint of that chain
//   ESTIMATE_RPC_URL (optional)              an endpoint that estimates declares, if yours refuses
//
// Progress is kept in deployments/<chain>.json (mainnet.json for SN_MAIN); a rerun skips what is
// done and resumes. Delete the devnet file (sn_sepolia.json) after restarting devnet.
import { Account, CallData, RpcProvider, byteArray, ec, hash, json, num, shortString, type Call } from 'starknet';

const RPC = process.env.STARKNET_RPC_URL;
const DEPLOYER = process.env.DEPLOYER_ADDRESS;
const DEPLOYER_KEY = process.env.DEPLOYER_PRIVATE_KEY;
if (!RPC || !DEPLOYER || !DEPLOYER_KEY) throw new Error('set STARKNET_RPC_URL, DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY');

const ARTIFACTS = `${import.meta.dir}/../world/target/${process.env.SCARB_PROFILE ?? 'mainnet'}`;
const NAMESPACE = 'kamui_game';
const SEED = 'kamui_game';

const provider = new RpcProvider({ nodeUrl: RPC });
const chain = shortString.decodeShortString(await provider.getChainId());
const STATE = `${import.meta.dir}/../deployments/${chain === 'SN_MAIN' ? 'mainnet' : chain.toLowerCase()}.json`;
const deployer = new Account({ provider, address: DEPLOYER, signer: DEPLOYER_KEY });
type State = { classes: Record<string, string>; world?: string; actions?: string; registered?: boolean; txs: { what: string; tx: string; feeStrk: string }[] };
const state: State = (await Bun.file(STATE).exists()) ? json.parse(await Bun.file(STATE).text()) : { classes: {}, txs: [] };
const save = () => Bun.write(STATE, JSON.stringify(state, null, 2) + '\n');
console.log(`${chain}: artifacts ${ARTIFACTS}, state ${STATE}`);
const estimator = process.env.ESTIMATE_RPC_URL
  ? new Account({ provider: new RpcProvider({ nodeUrl: process.env.ESTIMATE_RPC_URL }), address: DEPLOYER, signer: DEPLOYER_KEY })
  : deployer;

const felt = (x: bigint | number | string) => num.toHex(BigInt(x));
const poseidon = (xs: (bigint | string | number)[]) => felt(ec.starkCurve.poseidonHashMany(xs.map((x) => BigInt(x))));
// dojo::utils::bytearray_hash: poseidon over the Serde form of the ByteArray.
const serializedByteArray = (s: string) => CallData.compile([byteArray.byteArrayFromString(s)]);
const bytearrayHash = (s: string) => poseidon(serializedByteArray(s));
// dojo::utils::selector_from_names: poseidon(namespace_hash, name_hash).
const selectorFromNames = (namespace: string, name: string) => poseidon([bytearrayHash(namespace), bytearrayHash(name)]);

async function record(what: string, tx: string) {
  const receipt = (await provider.waitForTransaction(tx)) as any;
  if (receipt.execution_status && receipt.execution_status !== 'SUCCEEDED') throw new Error(`${what}: ${receipt.execution_status} ${receipt.revert_reason ?? ''}`);
  const feeStrk = (Number(BigInt(receipt.actual_fee.amount)) / 1e18).toFixed(6);
  state.txs.push({ what, tx, feeStrk });
  await save();
  console.log(`${what}: ${tx} (${feeStrk} STRK)`);
}

async function declareClass(name: string): Promise<string> {
  const contract = json.parse(await Bun.file(`${ARTIFACTS}/kamui_game_${name}.contract_class.json`).text());
  const casm = json.parse(await Bun.file(`${ARTIFACTS}/kamui_game_${name}.compiled_contract_class.json`).text());
  const classHash = hash.computeContractClassHash(contract);
  const already = await provider.getClassByHash(classHash).then(() => true, () => false);
  if (!already) {
    let resourceBounds: any;
    try {
      resourceBounds = (await estimator.estimateDeclareFee({ contract, casm })).resourceBounds;
    } catch {
      // Public endpoints that accept declares tend to refuse estimating them. Bound by class size:
      // a mainnet declare used about 1.05M L2 gas per KB of Sierra JSON in October 2026, the
      // bound is 4M per KB, and the chain charges what it uses.
      const block = (await provider.getBlockWithTxHashes('latest')) as any;
      const price = (p: { price_in_fri: string }) => (BigInt(p.price_in_fri) * 3n) / 2n;
      const kb = BigInt(Math.ceil(JSON.stringify(contract).length / 1024));
      resourceBounds = {
        l1_gas: { max_amount: 100_000n, max_price_per_unit: price(block.l1_gas_price) },
        l2_gas: { max_amount: kb * 4_000_000n, max_price_per_unit: price(block.l2_gas_price) },
        l1_data_gas: { max_amount: 200_000n, max_price_per_unit: price(block.l1_data_gas_price) },
      };
      console.log(`${name}: ${kb} KB, declare bounded at ${Number(kb * 4_000_000n * BigInt(block.l2_gas_price.price_in_fri) * 3n / 2n) / 1e18} STRK`);
    }
    const { transaction_hash } = await deployer.declare({ contract, casm }, { resourceBounds });
    await record(`declare ${name} (class ${classHash})`, transaction_hash);
  } else {
    console.log(`${name} already declared: ${classHash}`);
  }
  state.classes[name] = classHash;
  await save();
  return classHash;
}

// 1. Classes.
const worldClass = await declareClass('world');
const actionsClass = await declareClass('actions');
const positionClass = await declareClass('m_Position');
const movedClass = await declareClass('e_Moved');

// 2. The world. Its constructor takes nothing; the deployer becomes its owner. The address does not
// depend on who deploys (UDC with unique = false deploys from zero), so a run that sent the deploy
// and died before writing the state file finds the world on chain and goes on.
const salt = shortString.encodeShortString(SEED);
const predictedWorld = hash.calculateContractAddressFromHash(salt, worldClass, [], 0);
if (!state.world && (await provider.getClassHashAt(predictedWorld).then(() => true, () => false))) {
  state.world = predictedWorld;
  await save();
  console.log(`world already at ${predictedWorld}`);
}
if (!state.world) {
  const { contract_address, transaction_hash } = await deployer.deployContract({ classHash: worldClass, salt, unique: false, constructorCalldata: [] });
  state.world = contract_address;
  await record(`deploy world at ${contract_address}`, transaction_hash);
}
const world = state.world!;

// 3. Resources, in one transaction: the namespace, the model, the event, the contract, its init
// and the writer grant the dojo profile asks for ("kamui_game" = ["kamui_game-actions"]).
const ns = serializedByteArray(NAMESPACE);
const nsSelector = bytearrayHash(NAMESPACE);
const actionsSelector = selectorFromNames(NAMESPACE, 'actions');
const contractSalt = poseidon([shortString.encodeShortString(SEED), actionsSelector]);
// The world deploys the contract itself: deploy_syscall(class, salt, [], deploy_from_zero=false).
const actions = hash.calculateContractAddressFromHash(contractSalt, actionsClass, [], world);
// Same recovery for the registration batch: if the grant is already on chain, it landed.
if (!state.registered && (await provider.callContract({ contractAddress: world, entrypoint: 'is_writer', calldata: [nsSelector, actions] }).then((r) => BigInt(r[0]!) === 1n, () => false))) {
  state.registered = true;
  state.actions = actions;
  await save();
  console.log('resources already registered');
}
if (!state.registered) {
  const calls: Call[] = [
    { contractAddress: world, entrypoint: 'register_namespace', calldata: ns },
    { contractAddress: world, entrypoint: 'register_model', calldata: [...ns, positionClass] },
    { contractAddress: world, entrypoint: 'register_event', calldata: [...ns, movedClass] },
    { contractAddress: world, entrypoint: 'register_contract', calldata: [contractSalt, ...ns, actionsClass] },
    { contractAddress: world, entrypoint: 'init_contract', calldata: [actionsSelector, '0x0'] },
    { contractAddress: world, entrypoint: 'grant_writer', calldata: [nsSelector, actions] },
  ];
  const { transaction_hash } = await deployer.execute(calls);
  await record('register namespace, model, event and actions; init; grant actions the namespace', transaction_hash);
  state.registered = true;
  state.actions = actions;
  await save();
}

// 4. Check the world agrees.
const writer = await provider.callContract({ contractAddress: world, entrypoint: 'is_writer', calldata: [nsSelector, actions] });
const name = await provider.callContract({ contractAddress: actions, entrypoint: 'dojo_name', calldata: [] });
if (BigInt(writer[0]!) !== 1n) throw new Error(`actions ${actions} is not a writer of ${NAMESPACE}`);
console.log(`actions reports its name as ${JSON.stringify(name)}`);
console.log(JSON.stringify({ world, actions, classes: state.classes }, null, 2));
