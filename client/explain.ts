// What the player reads when something goes wrong: one sentence per cause, in their words. The
// raw text (a backend code, a node error, a keychain answer) stays in the History for support;
// this module decides the sentence. A studio keeps it as it is or translates the strings.
import { KamuiSponsorError } from '@starknetfoundation/kamui-sdk';
import { RpcError } from 'starknet';

export type Explained = {
  sentence: string;
  /** The session cannot send another move: it expired or the account no longer accepts it. */
  ended: boolean;
  /** The move may have reached the network even though the answer was an error: read the board again before trusting it. */
  maybeSent?: boolean;
  /** The account saw this move's nonce already: another copy of the session used it. The session itself is fine. */
  collided?: boolean;
  /** The sponsor holds this move's nonce for a move that may still land: the next move takes the nonce after it. */
  taken?: boolean;
  /** The sponsor asks for the same call again after this many milliseconds; nothing was sent. */
  retryAfter?: number;
};

const NOT_SET_UP = ['CALL_NOT_SPONSORED', 'UNKNOWN_APP_KEY', 'WRONG_CLASS', 'PRESETS_UNAVAILABLE', 'APP_AUTH_REQUIRED', 'SPONSOR_DISABLED', 'ACCOUNT_NOT_DEPLOYED'];
/** The sponsor cannot pay right now for a reason only its operator can fix. */
const OPERATOR = ['RELAYER_UNFUNDED', 'RELAYER_VALIDATION_FAILED', 'SIGNED_FEE_BOUNDS_REQUIRED', 'EXTERNAL_SPENDING_CONTROLS_REQUIRED', 'FUNDING_DISABLED', 'SPENDING_PAUSED', 'RESTORE_RECONCILIATION_REQUIRED'];
/** Too many calls in a short window; the same call is welcome again in a minute. */
const RATE = ['RATE_LIMITED'];
/** The sponsor's budget for the period is spent; the period can be an hour or a day. */
const BUDGET = ['FUNDING_CAP', 'ACCOUNT_FUNDING_CAP'];
/** Starknet's fee for this transaction is above what the sponsor pays per transaction. */
const FEE = ['FEE_ABOVE_CEILING', 'FUNDING_FEE_CEILING'];
/** The sponsor answered after it may have sent the transaction: the board decides. */
const MAYBE_SENT = ['NETWORK', 'INTERNAL', 'RPC_ERROR', 'UPSTREAM_UNAVAILABLE', 'PAYMASTER_SUBMISSION_UNCERTAIN', 'FUNDING_ALREADY_DEBITED', 'PROVER_FAILED', 'no transaction hash in the answer'];
/** The sponsor has this move's nonce already, in flight or landed. */
const NONCE_TAKEN = ['SPONSOR_NONCE_IN_FLIGHT', 'SPONSOR_NONCE_USED'];
/** The node could not be asked, before anything was sent. */
const NODE = ['RPC_UNAVAILABLE'];
/** The reverts that mean the session itself is over: expired, or no longer accepted by the account. */
const SESSION_OVER = ['now >= execute_before', 'invalid session'];
const FETCH_FAILED = /^(Failed to fetch|Load failed|NetworkError)/;

/** `sessionCall` returned null: every one of the session's calls has been used. */
export const EXHAUSTED = 'the session has used all its moves';

/** The sentence for an error raised while sending or confirming a move. */
export function explain(error: unknown): Explained {
  const message = error instanceof Error ? error.message : String(error);
  const fromSponsor = message.startsWith('sponsor: ');
  // A revert's reason is only in the message; every other sponsor error is told by its code, since the
  // message can carry a detail after it (`sponsor: NETWORK: Failed to fetch`).
  const code = error instanceof KamuiSponsorError && !['REVERTED', 'HTTP_ERROR', 'NO_TRANSACTION_HASH'].includes(error.code) ? error.code : message.replace(/^sponsor: /, '');
  const name = error instanceof Error ? error.name : '';
  const ended = (sentence: string) => ({ sentence, ended: true });
  const failed = (sentence: string) => ({ sentence, ended: false });
  if (message === EXHAUSTED || SESSION_OVER.some((text) => code.includes(text))) return ended('Your session has ended');
  if (NONCE_TAKEN.includes(code)) return { sentence: 'That move collided with one from another tab. Press again', ended: false, taken: true };
  if (code.includes('duplicated nonce')) return { sentence: 'That move collided with one from another tab. Press again', ended: false, collided: true };
  if (code === 'RELAYER_BUSY') return { sentence: 'The game is busy for a second. Press again', ended: false, retryAfter: 1000 };
  if (NODE.includes(code)) return failed('Could not reach Starknet. Press again');
  if (RATE.includes(code)) return { sentence: 'Too many moves right now. Wait a minute and try again', ended: false, retryAfter: 60_000 };
  if (BUDGET.includes(code)) return failed('The game has reached its spending limit for now. Try again later');
  if (FEE.includes(code)) return failed('Starknet fees are higher right now than the game will pay. Try again in a few minutes');
  if (NOT_SET_UP.includes(code)) return failed('The game is not set up to pay for this move yet');
  if (OPERATOR.includes(code)) return failed('The game cannot pay for moves right now. Tell whoever runs it');
  if (MAYBE_SENT.includes(code)) return { sentence: 'The game could not confirm that move. The board will be checked', ended: false, maybeSent: true };
  if (code.startsWith('REVERTED')) return failed('The move was refused');
  if (name === 'TimeoutError' || name === 'AbortError') return { sentence: fromSponsor ? 'The game did not answer in time. Press again' : 'Starknet did not answer in time. The board will be checked', ended: false, maybeSent: !fromSponsor };
  if (fromSponsor && FETCH_FAILED.test(code)) return { sentence: 'Could not reach the game. The board will be checked', ended: false, maybeSent: true };
  if (error instanceof RpcError || FETCH_FAILED.test(message) || name === 'SyntaxError') return { sentence: 'Could not reach Starknet. The board will be checked', ended: false, maybeSent: true };
  if (/^\d{3}$/.test(code)) return failed("The game's server is having trouble. Try again in a moment");
  if (/timed-out|TTL|evicted/.test(message)) return failed('The move did not confirm in ten minutes. Check History for its link');
  return failed('The move did not go through');
}

/** The sentence for the keychain's answer when the player comes back without a session. */
export function explainKeychain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('denied by the user')) return 'You did not approve the session';
  if (message.includes('cancelled by the user')) return 'You cancelled the sign-in';
  if (message.includes('refused by the keychain')) return 'The keychain could not approve this session';
  if (message.includes('could not complete')) return 'The keychain could not complete the request. Try again';
  if (message.includes('not for this request')) return 'The keychain answered an older request. Try again';
  if (message.includes('nothing was asked')) return 'The keychain answered a request this page no longer remembers. Play with Kamui to start again';
  return 'The keychain did not return a session';
}
