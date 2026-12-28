import { beforeEach, expect, test } from 'bun:test';
import { KamuiSponsorError, sessionCall, sponsor, type Connection } from '@starknetfoundation/kamui-sdk';
import { RpcError, constants, ec, hash, type Call, type RpcProvider } from 'starknet';
import { explain } from './explain';
import { paymasterRoute, type PaymasterOptions } from './paymaster';

const ACTIONS = '0xb95737c09a85e8ac3cb3202d3137090d9602d0fe566952c2465500aa85d981';
const ACCOUNT = '0x5dfd1daa10b20cd7a50b1d321b435451e7685abf95f0fc668418c265f72f787';
const CLASS = '0x706fed1f6ab5400d24a70c76d6f0123a457109fd9a5fb31a896f0c0416067e7';
const move: Call = { contractAddress: ACTIONS, entrypoint: 'move', calldata: ['1'] };

const nodeError = (code: number, message: string) => new RpcError({ code, message, data: message } as never, 'starknet_call', {});
let sent: unknown[];
let options: PaymasterOptions;
let runs: () => Promise<string[]>;

beforeEach(() => {
  sent = [];
  runs = async () => [];
  options = {
    chainId: constants.StarknetChainId.SN_MAIN,
    provider: { getClassHashAt: async () => CLASS, callContract: () => runs() } as never,
    paymaster: { executeTransaction: async (transaction: unknown) => { sent.push(transaction); return { transaction_hash: '0xabc', tracking_id: '0x0' }; } } as never,
    accountClasses: [CLASS],
    actions: ACTIONS,
    movesPerMinute: 60,
    movesPerDay: 500,
  };
});

/** A move signed by the SDK the way the page signs it, with the session's nonce at `offset`. */
async function signed(calls: Call[] = [move], offset = 0, account = ACCOUNT) {
  const privateKey = '0x1234';
  const connection = {
    account,
    chainId: constants.StarknetChainId.SN_MAIN,
    session: { privateKey, publicKey: ec.starkCurve.getStarkKey(privateKey), validUntil: Math.floor(Date.now() / 1000) + 7200, maxCalls: 200, nonces: { base: '0x1000', next: offset } },
  } as unknown as Connection;
  const provider = { callContract: async ({ entrypoint }: Call) => [entrypoint === 'get_session_nonce_base' ? '0x1000' : '0x1'] } as unknown as RpcProvider;
  const ready = await sessionCall(connection, calls, provider);
  return ready!.call;
}
const body = (call: Call) => JSON.stringify({ account: call.contractAddress, calldata: call.calldata });
/** What the page gets from the route: the hash, or the error the SDK throws. */
const play = (route: (body: string) => Promise<Response>, call: Call) => sponsor('/api/sponsor', call, (_url, init) => route(init.body));
const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error('it was paid for'); }, (error: KamuiSponsorError) => error);

test('a signed move is handed to the paymaster as it was signed', async () => {
  const call = await signed();
  expect(await play(paymasterRoute(options), call)).toBe('0xabc');
  const [transaction] = sent as [{ invoke: { userAddress: string; typedData: { message: { Calls: { To: string; Selector: string; Calldata: string[] }[] } } } }];
  expect(BigInt(transaction.invoke.userAddress)).toBe(BigInt(ACCOUNT));
  const [inner] = transaction.invoke.typedData.message.Calls;
  expect(BigInt(inner!.Selector)).toBe(BigInt(hash.getSelectorFromName('move')));
  expect(inner!.Calldata).toEqual(['0x1']);
});

test('nothing but one move of this game, signed by a session, is paid for', async () => {
  const route = paymasterRoute(options);
  const withdraw = await signed([{ ...move, entrypoint: 'withdraw' }]);
  const elsewhere = await signed([{ ...move, contractAddress: '0x123' }]);
  const two = await signed([move, move]);
  const owner = await signed();
  const calldata = owner.calldata as string[];
  // The signature is last, after its length: an owner's `[r, s]` in place of a session's four felts.
  const byOwner = { ...owner, calldata: [...calldata.slice(0, -5), '0x2', '0x1', '0x2'] };
  for (const call of [withdraw, elsewhere, two, byOwner]) expect((await failure(play(route, call))).code).toBe('CALL_NOT_SPONSORED');
  expect((await route('not json')).status).toBe(400);
  expect(sent).toHaveLength(0);
});

test('an account of another class is refused', async () => {
  options.accountClasses = ['0x1'];
  expect((await failure(play(paymasterRoute(options), await signed()))).code).toBe('WRONG_CLASS');
  expect(sent).toHaveLength(0);
});

test('a move the account would refuse is not paid for, and does not count', async () => {
  options.movesPerDay = 1;
  const route = paymasterRoute(options);
  const call = await signed();
  runs = async () => { throw nodeError(40, 'execution failed: invalid session signature'); };
  const error = await failure(play(route, call));
  expect(explain(error).ended).toBe(true);
  runs = async () => { throw new TypeError('fetch failed'); };
  expect((await failure(play(route, call))).code).toBe('RPC_UNAVAILABLE');
  expect(sent).toHaveLength(0);
  runs = async () => [];
  expect(await play(route, call)).toBe('0xabc');
});

test("the account's reason is read as text and as a felt, the two ways mainnet nodes write it", async () => {
  const route = paymasterRoute(options);
  const call = await signed();
  const answer = async (data: string) => {
    runs = async () => { throw nodeError(40, data); };
    return explain(await failure(play(route, call)));
  };
  expect((await answer(`{"revert_error":{"error":"0x4b616d75693a20696e76616c69642073657373696f6e ('Kamui: invalid session')"}}`)).ended).toBe(true);
  expect((await answer('{"revert_error":"0x4b616d75693a206e6f77203e3d20657865637574655f6265666f7265"}')).ended).toBe(true);
  expect((await answer('{"revert_error":"0x4b616d75693a206475706c696361746564206e6f6e6365"}')).collided).toBe(true);
  expect((await answer('{"revert_error":"0x1234"}')).ended).toBe(false);
});

test('one signed move is paid for once, also when it is posted twice at the same moment', async () => {
  const route = paymasterRoute(options);
  const call = await signed();
  const answers = await Promise.allSettled([play(route, call), play(route, call)]);
  expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  const error = await failure(play(route, call));
  expect(error.code).toBe('SPONSOR_NONCE_IN_FLIGHT');
  // The page then goes past this nonce: it neither hands it back nor searches for it again.
  expect(explain(error)).toMatchObject({ taken: true, ended: false });
  expect(explain(error).collided).toBeUndefined();
  expect(sent).toHaveLength(1);
});

test('a move that expires while the node is asked is not paid for, also when a first copy was', async () => {
  const route = paymasterRoute(options);
  const call = await signed();
  const realNow = Date.now;
  let answer = () => {};
  runs = () => new Promise((resolve) => { answer = () => resolve([]); });
  const late = play(route, call);
  runs = async () => [];
  expect(await play(route, call)).toBe('0xabc');
  try {
    Date.now = () => realNow() + 601_000;
    answer();
    expect((await failure(late)).code).toBe('BAD_OUTSIDE_WINDOW');
  } finally {
    Date.now = realNow;
  }
  expect(sent).toHaveLength(1);
});

test('a player has a limit a minute, and the game one a day', async () => {
  options.movesPerMinute = 2;
  options.movesPerDay = 3;
  const route = paymasterRoute(options);
  await play(route, await signed([move], 0));
  await play(route, await signed([move], 1));
  const tooFast = await failure(play(route, await signed([move], 2)));
  expect(tooFast.code).toBe('RATE_LIMITED');
  expect(explain(tooFast).retryAfter).toBe(60_000);
  await play(route, await signed([move], 0, '0x77'));
  const spent = await failure(play(route, await signed([move], 1, '0x77')));
  expect(explain(spent).sentence).toContain('spending limit');
  expect(sent).toHaveLength(3);
});

test('no clear answer from the paymaster: the move may have been sent', async () => {
  options.paymaster = { executeTransaction: async () => { throw new Error('timed out'); } } as never;
  const error = await failure(play(paymasterRoute(options), await signed()));
  expect(error.code).toBe('PAYMASTER_SUBMISSION_UNCERTAIN');
  expect(explain(error).maybeSent).toBe(true);
});

test('a request that was cut off may have been sent, so its place in the session is not used again', async () => {
  const call = await signed();
  for (const cause of [new TypeError('Failed to fetch'), new DOMException('The operation timed out.', 'TimeoutError')]) {
    const error = await failure(sponsor('/api/sponsor', call, () => Promise.reject(cause)));
    expect(error.code).toBe('NETWORK');
    expect(explain(error).maybeSent).toBe(true);
  }
});
