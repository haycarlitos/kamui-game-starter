// Pays for the players' moves through a SNIP-29 paymaster of your own (PAYMASTER_URL), instead of a
// Kamui backend's /sponsor. It answers the same request: { account, calldata } in, and
// { transaction_hash } or { error } out, so the browser does not know which one is behind it.
//
// Anyone can post here, and the paymaster sees only your key. So this pays for one thing: a single
// `move` on this game's contract, signed by a live session of a Kamui account.
import { OutsideExecutionError, paymasterInvoke, type PaymasterInvoke } from '@starknetfoundation/kamui-sdk';
import { RpcError, hash, type PaymasterRpc, type ProviderInterface } from 'starknet';

export type PaymasterOptions = {
  chainId: string;
  provider: Pick<ProviderInterface, 'getClassHashAt' | 'callContract'>;
  paymaster: Pick<PaymasterRpc, 'executeTransaction'>;
  /** The Kamui account classes to pay for. Another contract could do anything in the same entry point. */
  accountClasses: string[];
  /** The game's `actions` contract. */
  actions: string;
  /** Moves paid for one account in a minute. */
  movesPerMinute: number;
  /** Moves paid for everybody in a UTC day: the most this server can spend. */
  movesPerDay: number;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The SDK signs a move for 600 seconds. Nothing much longer is paid for, so the record below stays short. */
const MAX_VALID_SECONDS = 900;
/** `[session key, r, s, valid until]`. An owner's signature has another length: a passkey's costs 25 times a move. */
const SESSION_SIGNATURE = 4;

const refuse = (status: number, error: string, headers?: Record<string, string>) => Response.json({ error }, { status, headers });
const sameFelt = (a: string, b: string) => BigInt(a) === BigInt(b);

/** Who was paid for, kept in this process: one server, and a restart forgets. Use a shared store for more. */
function limits({ movesPerMinute, movesPerDay }: PaymasterOptions) {
  const paid = new Map<string, number>(); // account and nonce, until the signed move expires
  const recent = new Map<string, number[]>(); // account, and when each of the last minute's moves came
  let day = 0;
  let today = 0;
  /** Null after writing the move down, or the refusal. No `await` inside: two requests cannot both pass. */
  return ({ account, nonce, executeBefore }: PaymasterInvoke): Response | null => {
    const now = Date.now();
    // Asking the node takes time: the move may have expired since, and with it the record of a first copy.
    if (executeBefore * 1000 <= now) return refuse(400, 'BAD_OUTSIDE_WINDOW');
    for (const [move, expires] of paid) if (expires <= now) paid.delete(move);
    for (const [who, times] of recent) if (times.every((time) => now - time >= MINUTE)) recent.delete(who);
    if (Math.floor(now / DAY) !== day) { day = Math.floor(now / DAY); today = 0; }

    const who = String(BigInt(account));
    const move = `${who}:${BigInt(nonce)}`;
    if (paid.has(move)) return refuse(409, 'SPONSOR_NONCE_IN_FLIGHT');
    const times = (recent.get(who) ?? []).filter((time) => now - time < MINUTE);
    if (times.length >= movesPerMinute) return refuse(429, 'RATE_LIMITED', { 'retry-after': '60' });
    if (today >= movesPerDay) return refuse(429, 'FUNDING_CAP');
    recent.set(who, [...times, now]);
    paid.set(move, executeBefore * 1000);
    today += 1;
    return null;
  };
}

/** The account's own words for refusing a move, which explain.ts turns into a sentence. */
const REASONS = ['duplicated nonce', 'now >= execute_before', 'invalid session'];
/** Nodes write a reason as text, as the felt that holds it, or as both. */
const reasonIn = (message: string) => REASONS.find((text) => message.includes(text) || message.includes(Buffer.from(text).toString('hex')));

export function paymasterRoute(options: PaymasterOptions): (body: string) => Promise<Response> {
  const { chainId, provider, paymaster, accountClasses, actions } = options;
  const move = hash.getSelectorFromName('move');
  const allow = limits(options);

  /** Null when the account is a Kamui account that would run this move now. Nothing is sent. */
  async function refuseOnChain({ account }: PaymasterInvoke, calldata: string[]): Promise<Response | null> {
    // The account checks the signature, the session and the nonce, as it will in the transaction. Without
    // this, anybody could use up another player's moves, or the day's, with signatures made up.
    const run = provider.callContract({ contractAddress: account, entrypoint: 'execute_from_outside_v2', calldata }, 'pre_confirmed');
    const [classHash, ran] = await Promise.allSettled([provider.getClassHashAt(account, 'pre_confirmed'), run]);
    if (classHash.status === 'rejected') {
      const missing = classHash.reason instanceof RpcError && classHash.reason.isType('CONTRACT_NOT_FOUND');
      return missing ? refuse(400, 'ACCOUNT_NOT_DEPLOYED') : refuse(503, 'RPC_UNAVAILABLE');
    }
    if (!accountClasses.some((known) => sameFelt(known, classHash.value))) return refuse(400, 'WRONG_CLASS');
    if (ran.status === 'fulfilled') return null;
    if (!(ran.reason instanceof RpcError) || !ran.reason.isType('CONTRACT_ERROR')) return refuse(503, 'RPC_UNAVAILABLE');
    return refuse(400, `REVERTED: ${reasonIn(ran.reason.message) ?? 'the account refused the move'}`);
  }

  return async (body) => {
    let invoke: PaymasterInvoke;
    let calldata: string[];
    try {
      const posted = JSON.parse(body) as { account: string; calldata: string[] };
      calldata = posted.calldata;
      invoke = paymasterInvoke({ contractAddress: posted.account, entrypoint: 'execute_from_outside_v2', calldata }, chainId);
    } catch (error) {
      return refuse(400, error instanceof OutsideExecutionError ? error.code : 'BAD_REQUEST');
    }
    const [call] = invoke.calls;
    const isMove = invoke.calls.length === 1 && sameFelt(call!.contractAddress, actions) && sameFelt(call!.selector, move);
    if (!isMove || invoke.signature.length !== SESSION_SIGNATURE) return refuse(403, 'CALL_NOT_SPONSORED');
    if (invoke.executeBefore > Date.now() / 1000 + MAX_VALID_SECONDS) return refuse(400, 'BAD_OUTSIDE_WINDOW');

    const refused = (await refuseOnChain(invoke, calldata)) ?? allow(invoke);
    if (refused) return refused;
    try {
      const sent = await paymaster.executeTransaction(invoke.transaction, { version: '0x1', feeMode: { mode: 'sponsored' } });
      if (sent?.transaction_hash) return Response.json({ transaction_hash: sent.transaction_hash });
    } catch (error) {
      // The error's text repeats the request: only its code is logged, and the browser gets neither.
      console.error('the paymaster refused or did not answer', error instanceof RpcError ? error.code : '');
    }
    // It may have been sent all the same, so it is never retried here: the page reads the board again.
    return refuse(502, 'PAYMASTER_SUBMISSION_UNCERTAIN');
  };
}
