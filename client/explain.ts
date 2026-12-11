// What the player reads when something goes wrong: one sentence per cause, in their words. The
// raw text (a backend code, a node error, a keychain answer) stays in the History for support;
// this module decides the sentence. A studio keeps it as it is or translates the strings.
import { RpcError } from 'starknet';

export type Explained = {
  sentence: string;
  /** The session cannot send another move: connect again. */
  ended: boolean;
};

const NOT_SET_UP = ['CALL_NOT_SPONSORED', 'UNKNOWN_APP_KEY', 'WRONG_CLASS', 'PRESETS_UNAVAILABLE', 'APP_AUTH_REQUIRED', 'SPONSOR_DISABLED', 'ACCOUNT_NOT_DEPLOYED'];
const TOO_MANY = ['RATE_LIMITED', 'SPONSOR_CAP', 'FUNDING_CAP', 'ACCOUNT_BUDGET_SPENT', 'ACCOUNT_FUNDING_CAP', 'BUDGET_SPENT', 'FEE_ABOVE_CEILING'];
const SERVER = ['INTERNAL', 'RPC_ERROR', 'UPSTREAM_UNAVAILABLE', 'PROVER_FAILED', 'no transaction hash in the answer'];
/** The reverts that mean the session itself is over: expired, revoked, or its nonce range used by another copy. */
const SESSION_OVER = ['now >= execute_before', 'invalid session', 'duplicated nonce'];
const FETCH_FAILED = /^(Failed to fetch|Load failed|NetworkError)/;

/** `sessionCall` returned null: every one of the session's calls has been used. */
export const EXHAUSTED = 'the session has used all its moves';

/** The sentence for an error raised while sending or confirming a move. */
export function explain(error: unknown): Explained {
  const message = error instanceof Error ? error.message : String(error);
  const code = message.replace(/^sponsor: /, '');
  const ended = (sentence: string) => ({ sentence, ended: true });
  const failed = (sentence: string) => ({ sentence, ended: false });
  if (message === EXHAUSTED || SESSION_OVER.some((text) => code.includes(text))) return ended('Your session has ended');
  if (NOT_SET_UP.includes(code)) return failed('The game is not set up to pay for this move yet');
  if (TOO_MANY.includes(code)) return failed('Too many moves right now. Wait a minute and try again');
  if (code.startsWith('REVERTED')) return failed('The move was refused');
  if (error instanceof RpcError || FETCH_FAILED.test(message)) return failed('Could not reach Starknet. Trying again');
  if (SERVER.includes(code) || /^\d{3}$/.test(code)) return failed("The game's server is having trouble. Try again in a moment");
  if (/timed-out|TTL|evicted/.test(message)) return failed('The move did not confirm in time. Check History for its link');
  return failed('The move did not go through');
}

/** The sentence for the keychain's answer when the player comes back without a session. */
export function explainKeychain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('denied by the user')) return 'You did not approve the session';
  if (message.includes('cancelled by the user')) return 'You cancelled the sign-in';
  if (message.includes('refused by the keychain')) return 'The keychain could not approve this session';
  if (message.includes('nothing was asked')) return 'The keychain answered a request this page no longer remembers. Play with Kamui to start again';
  return 'The keychain did not return a session';
}
