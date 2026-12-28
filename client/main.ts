// The game client: connect through the Kamui keychain with the game's reviewed preset, then send
// each move as a sponsored session call. The session key lives in localStorage, checked against
// the account at every load. Everything the player sees happen (piece, trail, burst, HUD, status
// line, sounds) is fx.ts; the sentences for what went wrong are explain.ts; this file is the
// Kamui and world logic only.
import { RpcError, RpcProvider, type Call } from 'starknet';
import {
  beginConnect,
  beginExtend,
  checkSessionEnded,
  finishConnect,
  forgetConnection,
  isConnectionAlive,
  loadConnection,
  renewedConnection,
  saveConnection,
  sessionCall,
  sponsor,
  type Connection,
  type KeyValueStore,
} from '@starknetfoundation/kamui-sdk';
import { EXHAUSTED, explain, explainKeychain } from './explain';
import { DefaultFx, type GameFx, type Position } from './fx';

type Config = { keychainUrl: string; rpcUrl: string; actions: string; sponsorUrl: string; explorerUrl: string; sessionHours: number; sessionMoves: number };

const BOARD = 16;
/** The world's Direction enum: the variant index is the single calldata felt. */
const DIRECTIONS = { Left: 0, Right: 1, Up: 2, Down: 3 } as const;
type Direction = keyof typeof DIRECTIONS;
const KEYS: Record<string, Direction> = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };
const ARROWS: Record<Direction, string> = { Left: '←', Right: '→', Up: '↑', Down: '↓' };
const MAX_IN_FLIGHT = 6;
/** Where the connection and the pending request are kept: it survives closing the tab. A browser
 * that blocks site storage (third-party context, "block all cookies") gets a memory store instead,
 * so the page still works for as long as the tab is open. */
function siteStore(): KeyValueStore {
  try {
    localStorage.setItem('kamui-game-probe', '1');
    localStorage.removeItem('kamui-game-probe');
    return localStorage;
  } catch {
    const memory = new Map<string, string>();
    return { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => void memory.set(key, value), removeItem: (key) => void memory.delete(key) };
  }
}
const store = siteStore();
const STORAGE_BLOCKED = store !== localStorage;

const $ = (id: string) => document.getElementById(id)!;
const fx: GameFx = new DefaultFx();
const config = await fetch('/config.json')
  .then((response) => (response.ok ? (response.json() as Promise<Config>) : Promise.reject(new Error(String(response.status)))))
  .catch((error: Error) => {
    fx.status('The game could not load its settings. Reload the page, or tell whoever runs the game', 'bad');
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'primary';
    reload.textContent = 'Reload';
    reload.onclick = () => location.reload();
    $('actions').replaceChildren(reload);
    throw error;
  });
/** What one approval covers (the server's SESSION_HOURS and SESSION_MOVES; two hours and 200 moves by default). A renewal asks for the same again. */
const SESSION_HOURS = config.sessionHours;
const SESSION_MOVES = config.sessionMoves;
/** The session is "running out" under a tenth of either: the chip says so and Renew appears. */
const LOW_MOVES = Math.max(1, Math.floor(SESSION_MOVES / 10));
const LOW_SECONDS = (SESSION_HOURS * 3600) / 10;
/** Every request to the node or the game gives up after a while: a hung answer must not hold a move slot for minutes. */
const withDeadline = (ms: number) => (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(ms) });
// The server may hand out a path (its own /rpc relay) instead of a node URL.
const provider = new RpcProvider({ nodeUrl: new URL(config.rpcUrl, location.href).href, baseFetch: withDeadline(15_000) });
const sendToSponsor = withDeadline(20_000);
/** How long a move may take to confirm before it is given up on: 48 polls, 2.5 s apart. Six moves
 * in flight then ask the node about 2.5 times a second, which a public node allows. */
const CONFIRM: Parameters<RpcProvider['waitForTransaction']>[1] = { retryInterval: 2500, retries: 48, errorStates: ['REVERTED'] };
// Mainnet sometimes holds a transaction for minutes (a sequencer pause, a relayer nonce waiting on
// an earlier one): after the two minutes above, a slower watch for eight more before giving up.
const LATE: Parameters<RpcProvider['waitForTransaction']>[1] = { retryInterval: 10_000, retries: 48, errorStates: ['REVERTED'] };
const started = performance.now();
/** First 6 and last 4 of an address or a hash. */
const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A line in the History; with a hash, the shortened hash links to the explorer. */
function log(text: string, tx?: string) {
  const line = document.createElement('div');
  const time = document.createElement('time');
  time.textContent = `${((performance.now() - started) / 1000).toFixed(1).padStart(6)} s`;
  line.append(time, text);
  if (tx) {
    const link = document.createElement('a');
    link.href = `${config.explorerUrl}${tx}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = short(tx);
    link.title = tx;
    line.append(' ', link);
  }
  const box = $('log');
  box.append(line);
  // Scroll the History itself, never the page: on one column the board would jump out of view.
  box.scrollTop = box.scrollHeight;
}

/** Runs `read` again, after a second, when the node could not be reached. For reads only. */
async function retry<T>(read: () => Promise<T>, times = 2): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!times) throw error;
    fx.notice('Could not reach Starknet. Trying again');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return retry(read, times - 1);
  }
}

async function position(player: string): Promise<Position> {
  // position(player) returns the Position model: player, x, y, moves.
  const result = await provider.callContract({ contractAddress: config.actions, entrypoint: 'position', calldata: [player] });
  if (result.length !== 4) throw new Error(`position() answered ${result.length} values, not a Position: check ACTIONS_ADDRESS`);
  const [, x, y, moves] = result;
  return { x: Number(BigInt(x!)), y: Number(BigInt(y!)), moves: Number(BigInt(moves!)) };
}

/** Where a move lands if the world accepts it; the world clamps at the edges the same way. */
function target(from: Position, direction: Direction): Position {
  const dx = direction === 'Left' ? -1 : direction === 'Right' ? 1 : 0;
  const dy = direction === 'Up' ? -1 : direction === 'Down' ? 1 : 0;
  return { x: Math.min(BOARD - 1, Math.max(0, from.x + dx)), y: Math.min(BOARD - 1, Math.max(0, from.y + dy)), moves: from.moves };
}

/** The session the game asks for, new or renewed: the same terms each time, counted from now. */
function sessionTerms() {
  return {
    keychainUrl: config.keychainUrl,
    redirectUri: `${location.origin}/`,
    appName: 'Kamui game starter',
    validUntil: Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600,
    maxCalls: SESSION_MOVES,
    // The reviewed preset names this scope in words; the calls are sent too for a keychain
    // that does not know presets yet. Both say the same thing: move() on the actions contract.
    preset: 'game-starter',
    calls: [{ to: config.actions, entrypoint: 'move' }],
  };
}

/** The keychain opens in this tab; until it does, the button that was clicked says so and takes no second click. */
function leaveFor(button: HTMLButtonElement | null, what: string, url: string) {
  if (button) { button.disabled = true; button.textContent = 'Opening the keychain'; }
  fx.status(`Opening the keychain to ${what}`);
  location.assign(url);
}

function connect(button: HTMLButtonElement | null = null) {
  leaveFor(button, 'approve a session', beginConnect(sessionTerms(), store));
}

/** Asks the keychain to renew the session the game holds: same key, fresh moves and time. One
 * approval, and a redirect like connecting; if the player denies it, the current session stays. */
function renew(connection: Connection) {
  // Moves still in flight were signed under the current terms; a renewal would refuse them.
  if (pending.length) { fx.notice('Wait for your moves to land, then renew'); return; }
  leaveFor(renewButton, 'renew the session', beginExtend(connection, sessionTerms(), store));
}

/** Where the piece is on chain, and where it will be once every move in flight lands. */
let here: Position = { x: 0, y: 0, moves: 0 };
let ahead: Position = here;
/** The moves in flight, oldest first: `ahead` is `here` with these applied. */
const pending: Direction[] = [];
/** Set once the session cannot send another move; the pad is disabled and a Start a new session button shown. */
let ended = false;
/** Session nonces are handed out one at a time (sessionCall remembers the next one), so moves are
 * prepared in order; sending and waiting for them overlaps, which is what makes rapid keys feel
 * instant: each key is its own transaction, confirmed a few seconds later, in order. */
let preparing: Promise<unknown> = Promise.resolve();
let confirming: Promise<unknown> = Promise.resolve();

/** Calls left in the session, from where sessionCall got to in its nonces. */
const movesLeft = (connection: Connection) => connection.session.maxCalls - (connection.session.nonces?.next ?? 0);
const secondsLeft = (connection: Connection) => connection.session.validUntil - now();

let renewButton: HTMLButtonElement | null = null;
let lowTimer: ReturnType<typeof setInterval> | null = null;
/** The chip is a live region: its text changes only when what it says changes, in coarse steps. */
let chipText = '';

/** Keeps the session chip true: live, running out (with Renew offered once), or ended at expiry.
 * Called when the board loads, after every move is prepared, and every 30 seconds for the clock. */
function refreshSession(connection: Connection) {
  if (ended) return;
  const moves = movesLeft(connection);
  const seconds = secondsLeft(connection);
  if (seconds <= 0) { endSession(connection); return; }
  const lowOnMoves = moves <= LOW_MOVES;
  const lowOnTime = seconds <= LOW_SECONDS;
  if (!lowOnMoves && !lowOnTime) { if (chipText !== 'live') { chipText = 'live'; fx.session('live'); } return; }
  const minutes = Math.ceil(seconds / 60);
  const time = minutes > 10 ? `about ${Math.ceil(minutes / 5) * 5} minutes` : minutes > 5 ? 'under 10 minutes' : minutes > 2 ? 'under 5 minutes' : minutes > 1 ? 'under 2 minutes' : 'under a minute';
  const usedUp = moves <= 0 && !pending.length;
  const left = usedUp ? 'no moves left' : lowOnMoves && (!lowOnTime || moves < minutes) ? `${plural(moves, 'move')} left` : `${time} left`;
  const text = usedUp ? 'session used up, renew it' : `session running out, ${left}`;
  if (chipText !== text) {
    chipText = text;
    fx.session('low', text);
    // Every move is spent but the key is still good: the pad rests and the Renew button is the cheap way on.
    if (usedUp) { fx.status('Your session used all its moves. Renew it to keep playing', 'bad'); setPad(false); }
  }
  if (renewButton) { if (usedUp) renewButton.focus(); return; }
  renewButton = document.createElement('button');
  renewButton.type = 'button';
  renewButton.className = 'primary';
  renewButton.textContent = 'Renew the session';
  renewButton.title = 'One approval at the keychain: the same session, with fresh moves and time';
  renewButton.onclick = () => renew(connection);
  $('actions').prepend(renewButton);
  fx.notice(`Your session is running out: ${left}. Renew it to keep playing without a break`);
  log(`session running out: ${left}`);
}

function move(connection: Connection, direction: Direction) {
  if (ended) { fx.notice('Your session has ended. Start a new session to keep playing'); return; }
  if (now() >= connection.session.validUntil) { endSession(connection, 'Your session expired'); return; }
  // No nonce is left, even while the last moves are in flight: theirs read as free until they land,
  // so sessionCall would hand one out a second time and the sponsor would refuse it as a duplicate.
  if (movesLeft(connection) <= 0) {
    // Renew refuses while moves are in flight, so say that here too instead of sending the player to it.
    fx.notice(pending.length ? 'Your session used all its moves. Wait for them to land, then renew' : 'Your session used all its moves. Renew it to keep playing');
    return;
  }
  if (pending.length >= MAX_IN_FLIGHT) { fx.notice('Wait for a move to land'); return; }
  const from = ahead;
  const to = target(ahead, direction);
  // The world would accept a step off the board and count it as a move: refuse it here, free.
  if (to.x === from.x && to.y === from.y) { fx.notice('You are at the edge'); return; }
  pending.push(direction);
  ahead = to;
  fx.sent(direction, from, to);
  const call: Call = { contractAddress: config.actions, entrypoint: 'move', calldata: [String(DIRECTIONS[direction])] };
  const prepared = preparing.then(() => retry(() => sessionCall(connection, [call], provider, { store })));
  preparing = prepared.catch(() => undefined);
  const landed = (async () => {
    const ready = await prepared;
    if (!ready) throw new Error(EXHAUSTED);
    fx.budget(movesLeft(connection));
    refreshSession(connection);
    const start = performance.now();
    let transaction: string;
    try {
      transaction = await sponsor(config.sponsorUrl, ready.call, sendToSponsor);
    } catch (error) {
      // The sponsor refused before sending (a limit, a fee, a bad request): the nonce is still free
      // on chain, so hand it back; otherwise every refusal would count as a move spent.
      // A nonce the sponsor holds for another move is not free: the next move goes past it.
      const nonces = connection.session.nonces;
      const { maybeSent, taken } = explain(error);
      if (!maybeSent && !taken && nonces && nonces.next === ready.offset + 1) {
        connection.session.nonces = { ...nonces, next: ready.offset };
        saveConnection(connection, store);
        fx.budget(movesLeft(connection));
      }
      throw error;
    }
    log(`${direction}: sent`, transaction);
    // A reverted transaction is still accepted by the network: ask for it to count as a failure.
    await provider.waitForTransaction(transaction, CONFIRM)
      .catch((error: Error) => {
        if (!/timed-out/.test(error.message)) throw error;
        log(`${direction}: not confirmed after 2 minutes, still watching`, transaction);
        fx.notice('A move is taking longer than usual. Still watching it');
        return provider.waitForTransaction(transaction, LATE);
      })
      .catch((error: Error & { response?: { failure_reason?: string } }) => {
        if (error.response?.failure_reason) log(`${direction}: ${error.response.failure_reason}`, transaction);
        throw error;
      });
    return { transaction, seconds: (performance.now() - start) / 1000 };
  })();
  // Confirmations are reported in the order the keys were pressed, whatever order they land in.
  confirming = confirming.then(async () => {
    try {
      const { transaction, seconds } = await landed;
      // The move is on chain whatever the read says: if the node cannot be asked, show the expected square.
      const read = await retry(() => position(connection.account)).catch(() => null);
      here = read ?? { ...target(here, direction), moves: here.moves + 1 };
      fx.confirmed({ direction, tx: transaction, seconds, at: here });
      log(`${direction}: confirmed after ${seconds.toFixed(1)} s, now at (${here.x}, ${here.y}), ${plural(here.moves, 'move')}${read ? '' : ' (expected; the board could not be read)'}`);
    } catch (error) {
      const { sentence, ended: over, maybeSent, collided } = explain(error);
      log(`${direction}: ${(error as Error).message}`);
      if (over) { await settleEnd(connection, sentence, direction); return; }
      if (collided) {
        // Another copy of this session (another tab) took the nonce: forget the hint, the next move reads it again.
        connection.session.nonces = undefined;
        saveConnection(connection, store);
      }
      fx.failed(sentence, direction);
      if (maybeSent) rereadBoard(connection);
    } finally {
      pending.shift();
      ahead = pending.reduce(target, here);
    }
  });
}

/** Seconds now, on the chain's clock: the device's clock corrected by the skew read at load. */
let clockSkew = 0;
const now = () => Math.floor(Date.now() / 1000) + clockSkew;

function setPad(enabled: boolean) {
  document.querySelectorAll<HTMLButtonElement>('#pad button:not(.blank)').forEach((key) => { key.disabled = !enabled; });
}

/** A move that may have reached the network despite an error: once nothing else is in flight, the
 * board is read again and the piece put where the chain says, so the next move starts from the truth. */
let rereading = false;
function rereadBoard(connection: Connection) {
  if (rereading) return;
  rereading = true;
  setTimeout(async () => {
    rereading = false;
    if (pending.length) { rereadBoard(connection); return; }
    const read = await position(connection.account).catch(() => null);
    if (!read || pending.length) return;
    if (read.x !== here.x || read.y !== here.y || read.moves !== here.moves) log(`board re-read: at (${read.x}, ${read.y}) after ${plural(read.moves, 'move')}`);
    here = ahead = read;
    fx.place(here);
  }, 8000);
}

/** The account refused the session. Before ending it here, ask the chain why: a renewal made in
 * another tab reads the same way, and then this tab carries on with the renewed session. */
async function settleEnd(connection: Connection, sentence: string, direction: Direction) {
  const end = await checkSessionEnded(connection, provider, now()).catch(() => null);
  if (end?.reason === 'replaced') {
    const renewed = renewedConnection(connection, store);
    if (renewed) {
      Object.assign(connection, renewed);
      fx.failed('That move used the old session. It was renewed in another tab; press again', direction);
      fx.budget(movesLeft(connection));
      return;
    }
  }
  if (end === null) {
    // The chain still holds the session: the refusal was this move's, not the session's.
    connection.session.nonces = undefined;
    saveConnection(connection, store);
    fx.failed(sentence, direction);
    return;
  }
  const why = end.reason === 'expired' ? 'Your session expired' : end.reason === 'owners-changed' ? 'Your session ended because the devices on your account changed' : end.reason === 'revoked' || end.reason === 'all-revoked' ? 'Your session was revoked at the keychain' : 'Your session has ended';
  endSession(connection, why);
}

/** The session is over (expired, revoked, replaced by something else): say so once, stop the pad, offer a way back. */
function endSession(connection: Connection, why = 'Your session has ended') {
  if (ended) return;
  ended = true;
  if (lowTimer) clearInterval(lowTimer);
  renewButton?.remove();
  forgetConnection(store);
  fx.budget(0);
  fx.session('ended');
  fx.status(`${why}. Start a new session to keep playing`, 'bad');
  $('who').textContent = '';
  $('hint').hidden = true;
  setPad(false);
  const again = connectButton('Start a new session');
  $('actions').append(again);
  again.focus();
  log(`session ended for ${short(connection.account)}`);
}

/** The 3 by 3 pad: four arrow keys around a blank centre. Shared by the live page and the preview. */
function buildPad(onMove: (direction: Direction) => void): HTMLElement {
  const pad = document.createElement('div');
  pad.id = 'pad';
  pad.setAttribute('role', 'group');
  pad.setAttribute('aria-label', 'Move');
  const key = (direction?: Direction) => {
    const node = document.createElement('button');
    node.type = 'button';
    if (direction) {
      node.textContent = ARROWS[direction];
      node.dataset.direction = direction;
      node.setAttribute('aria-label', direction);
      node.onclick = () => onMove(direction);
    } else {
      node.className = 'blank';
      node.disabled = true;
      node.tabIndex = -1;
      node.setAttribute('aria-hidden', 'true');
    }
    return node;
  };
  pad.append(key(), key('Up'), key(), key('Left'), key(), key('Right'), key(), key('Down'), key());
  return pad;
}

function onArrows(onMove: (direction: Direction) => void) {
  window.addEventListener('keydown', (event) => {
    const direction = KEYS[event.key];
    if (!direction) return;
    event.preventDefault();
    // A held key auto-repeats at about 30 Hz: one press is one move.
    if (event.repeat) return;
    onMove(direction);
  });
}

async function ready(connection: Connection) {
  // The keychain signed the session for one network; the game must read and write the same one.
  const chain = await provider.getChainId();
  if (BigInt(chain) !== BigInt(connection.chainId)) {
    log(`network mismatch: the session is for ${connection.chainId}, the game's node answers ${chain}`);
    fx.session('ended');
    fx.status('The keychain signed you in on a different Starknet network than this game uses. Tell whoever runs the game', 'bad');
    $('actions').replaceChildren(connectButton('Try again'));
    return;
  }
  if (!(await isConnectionAlive(connection, provider))) {
    log('the session no longer exists on the account (it ends when the account changes owners, or when it expires)');
    forgetConnection(store);
    fx.session('ended');
    fx.status('Your session has ended. Start a new session to keep playing', 'bad');
    $('who').textContent = '';
    $('actions').replaceChildren(connectButton('Start a new session'));
    return;
  }
  // The session's deadline is on the chain's clock; a device minutes off would end it early or late.
  const block = await provider.getBlockWithTxHashes('latest').catch(() => null);
  if (block && 'timestamp' in block) clockSkew = block.timestamp - Math.floor(Date.now() / 1000);
  here = ahead = await position(connection.account);
  const who = $('who');
  who.textContent = `Playing as ${short(connection.account)}`;
  who.title = connection.account;
  fx.place(here);
  fx.budget(movesLeft(connection));
  fx.status(here.moves ? `You are at (${here.x}, ${here.y}) after ${plural(here.moves, 'move')}` : 'Welcome. Use the arrow keys or the pad to make your first move');
  $('hint').hidden = false;
  log(`session is live; you are at (${here.x}, ${here.y}) after ${plural(here.moves, 'move')}`);
  if (STORAGE_BLOCKED) fx.notice('Your browser blocks site storage: the session will not survive closing this tab');

  // Forgets the key on this device; the session itself lasts until it expires. Two clicks, so a
  // thumb slipping off the pad does not cost the player a new approval.
  const leave = document.createElement('button');
  leave.type = 'button';
  leave.className = 'quiet';
  leave.textContent = 'Forget this session';
  leave.title = 'Forgets the session on this device only; moves already sent still land';
  let armed: ReturnType<typeof setTimeout> | null = null;
  leave.onclick = () => {
    if (!armed) {
      leave.textContent = 'Forget this session? Click again';
      armed = setTimeout(() => { armed = null; leave.textContent = 'Forget this session'; }, 4000);
      return;
    }
    forgetConnection(store);
    location.assign('/');
  };
  $('actions').replaceChildren(buildPad((direction) => move(connection, direction)), leave);
  onArrows((direction) => move(connection, direction));
  refreshSession(connection);
  lowTimer = setInterval(() => refreshSession(connection), 30_000);
}

function connectButton(label = 'Play with Kamui') {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'primary';
  node.textContent = label;
  node.onclick = () => connect(node);
  return node;
}

/** Loads the board for a stored or fresh connection; on a node failure the connection is kept and the player can retry. */
async function open(connection: Connection) {
  fx.status('Loading your board');
  $('actions').replaceChildren();
  try {
    await ready(connection);
  } catch (error) {
    log(`could not load the board: ${(error as Error).message}`);
    const misplaced = error instanceof RpcError && (error.isType('CONTRACT_NOT_FOUND') || error.isType('ENTRYPOINT_NOT_FOUND'));
    fx.status(misplaced ? "The game's contract is not where its settings say. Tell whoever runs the game" : 'Could not reach Starknet. Your session is kept on this device', 'bad');
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'primary';
    again.textContent = 'Try again';
    again.onclick = () => void open(connection);
    $('actions').replaceChildren(again);
  }
}

fx.mount($('board'), BOARD);
// GAME_PANEL=compact (server env): the History starts open so a 9:16 viewport shows board and log together.
if (document.documentElement.dataset.panel === 'compact') ($('logbox') as HTMLDetailsElement).open = true;

/** ?preview: the page with a piece and the pad, nothing on chain. For restyling without a session. */
if (new URLSearchParams(location.search).has('preview')) {
  here = ahead = { x: 5, y: 7, moves: 128 };
  fx.place(here);
  fx.budget(72);
  fx.session('preview');
  fx.status('Preview: moves are pretend, nothing is sent');
  $('who').textContent = 'preview';
  $('hint').hidden = false;
  const pretend = (direction: Direction) => {
    if (pending.length >= MAX_IN_FLIGHT) { fx.notice('Wait for a move to land'); return; }
    const from = ahead;
    const to = target(ahead, direction);
    if (to.x === from.x && to.y === from.y) { fx.notice('You are at the edge'); return; }
    pending.push(direction);
    ahead = to;
    fx.sent(direction, from, to);
    setTimeout(() => {
      here = { ...to, moves: here.moves + 1 };
      pending.shift();
      fx.confirmed({ direction, tx: '0x0', seconds: 6.5 + Math.random(), at: here });
    }, 900 + Math.random() * 600);
  };
  $('actions').replaceChildren(buildPad(pretend));
  onArrows(pretend);
  log('preview: moves are pretend, nothing is sent');
} else {
  let connection: Connection | null = null;
  /** Said after the board loads: a renewal denied (the old session goes on), or the approval that just happened. */
  let afterLoad: string | null = null;
  /** A stored connection that cannot be read (an older format, a damaged value) counts as none. */
  const stored = () => { try { return loadConnection(store); } catch { forgetConnection(store); return null; } };
  try {
    // The keychain answers in the URL fragment.
    const before = stored();
    const fresh = finishConnect(location.hash, store);
    if (fresh) {
      history.replaceState(null, '', '/');
      const renewed = Boolean(before && before.session.publicKey === fresh.session.publicKey);
      log(renewed ? 'the keychain renewed the session' : 'the keychain approved the session');
      afterLoad = renewed ? 'Session renewed' : 'Session approved. You are in';
    }
    connection = fresh ?? before;
  } catch (error) {
    history.replaceState(null, '', '/');
    log(`not connected: ${(error as Error).message}`);
    // A denied renewal leaves the stored session as it was: the player goes on with it.
    connection = stored();
    if (connection) afterLoad = `${explainKeychain(error)}. Your current session still works`;
    else fx.status(explainKeychain(error), 'bad');
  }
  if (connection) {
    await open(connection);
    if (afterLoad && !ended) fx.notice(afterLoad);
  } else $('actions').replaceChildren(connectButton());
}
