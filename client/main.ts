// The game client: connect through the Kamui keychain with the game's reviewed preset, then send
// each move as a sponsored session call. The session key lives in localStorage, checked against
// the account at every load. Everything the player sees happen (piece, trail, burst, HUD, status
// line, sounds) is fx.ts; the sentences for what went wrong are explain.ts; this file is the
// Kamui and world logic only.
import { RpcProvider, type Call } from 'starknet';
import {
  beginConnect,
  beginExtend,
  finishConnect,
  forgetConnection,
  isConnectionAlive,
  loadConnection,
  sessionCall,
  sponsor,
  type Connection,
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
/** Where the connection and the pending request are kept: it survives closing the tab. */
const store = localStorage;

const $ = (id: string) => document.getElementById(id)!;
const fx: GameFx = new DefaultFx();
const config = await fetch('/config.json')
  .then((response) => (response.ok ? (response.json() as Promise<Config>) : Promise.reject(new Error(String(response.status)))))
  .catch((error: Error) => {
    fx.status('The game could not load its settings. Reload the page, or tell whoever runs it', 'bad');
    throw error;
  });
/** What one approval covers (the server's SESSION_HOURS and SESSION_MOVES; two hours and 200 moves by default). A renewal asks for the same again. */
const SESSION_HOURS = config.sessionHours;
const SESSION_MOVES = config.sessionMoves;
/** The session is "running out" under a tenth of either: the chip says so and Renew appears. */
const LOW_MOVES = Math.max(1, Math.floor(SESSION_MOVES / 10));
const LOW_SECONDS = (SESSION_HOURS * 3600) / 10;
const provider = new RpcProvider({ nodeUrl: config.rpcUrl });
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
    fx.notice(explain(error).sentence);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return retry(read, times - 1);
  }
}

async function position(player: string): Promise<Position> {
  // position(player) returns the Position model: player, x, y, moves.
  const [, x, y, moves] = await provider.callContract({ contractAddress: config.actions, entrypoint: 'position', calldata: [player] });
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

function connect() {
  location.assign(beginConnect(sessionTerms(), store));
}

/** Asks the keychain to renew the session the game holds: same key, fresh moves and time. One
 * approval, and a redirect like connecting; if the player denies it, the current session stays. */
function renew(connection: Connection) {
  // Moves still in flight were signed under the current terms; a renewal would refuse them.
  if (pending.length) { fx.notice('Wait for your moves to land, then renew'); return; }
  location.assign(beginExtend(connection, sessionTerms(), store));
}

/** Where the piece is on chain, and where it will be once every move in flight lands. */
let here: Position = { x: 0, y: 0, moves: 0 };
let ahead: Position = here;
/** The moves in flight, oldest first: `ahead` is `here` with these applied. */
const pending: Direction[] = [];
/** Set once the session cannot send another move; the pad is disabled and a Connect again button shown. */
let ended = false;
/** Session nonces are handed out one at a time (sessionCall remembers the next one), so moves are
 * prepared in order; sending and waiting for them overlaps, which is what makes rapid keys feel
 * instant: each key is its own transaction, confirmed a few seconds later, in order. */
let preparing: Promise<unknown> = Promise.resolve();
let confirming: Promise<unknown> = Promise.resolve();

/** Calls left in the session, from where sessionCall got to in its nonces. */
const movesLeft = (connection: Connection) => connection.session.maxCalls - (connection.session.nonces?.next ?? 0);
const secondsLeft = (connection: Connection) => connection.session.validUntil - Math.floor(Date.now() / 1000);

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
  const time = minutes > 10 ? 'about 12 minutes' : minutes > 5 ? 'under 10 minutes' : minutes > 2 ? 'under 5 minutes' : minutes > 1 ? 'under 2 minutes' : 'under a minute';
  const left = lowOnMoves && (!lowOnTime || moves < minutes) ? `${plural(moves, 'move')} left` : `${time} left`;
  const text = `session running out, ${left}`;
  if (chipText !== text) { chipText = text; fx.session('low', text); }
  if (renewButton) return;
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
  if (ended) { fx.notice('Your session has ended. Connect again to keep playing'); return; }
  if (pending.length >= MAX_IN_FLIGHT) { fx.notice('Wait for a move to land'); return; }
  const from = ahead;
  const to = target(ahead, direction);
  // The world would accept a step off the board and count it as a move: refuse it here, free.
  if (to.x === from.x && to.y === from.y) { fx.notice('You are at the edge'); return; }
  if (Math.floor(Date.now() / 1000) >= connection.session.validUntil) { endSession(connection); return; }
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
    const transaction = await sponsor(config.sponsorUrl, ready.call);
    log(`${direction}: sent`, transaction);
    // A reverted transaction is still accepted by the network: ask for it to count as a failure.
    await provider.waitForTransaction(transaction, { retryInterval: 1000, errorStates: ['REVERTED'] });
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
      const { sentence, ended: over } = explain(error);
      log(`${direction}: ${(error as Error).message}`);
      fx.failed(sentence);
      if (over) endSession(connection);
    } finally {
      pending.shift();
      ahead = pending.reduce(target, here);
    }
  });
}

/** The session is over (used up, expired, revoked): say so once, stop the pad, offer a way back. */
function endSession(connection: Connection) {
  if (ended) return;
  ended = true;
  if (lowTimer) clearInterval(lowTimer);
  renewButton?.remove();
  forgetConnection(store);
  fx.budget(0);
  fx.session('ended');
  fx.status('Your session has ended. Connect again to keep playing', 'bad');
  $('who').textContent = '';
  $('hint').hidden = true;
  document.querySelectorAll<HTMLButtonElement>('#pad button').forEach((key) => { key.disabled = true; });
  $('actions').append(connectButton('Connect again'));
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
  if (!(await isConnectionAlive(connection, provider))) {
    log('the session no longer exists on the account (it ends when the account changes owners, or when it expires)');
    forgetConnection(store);
    fx.session('ended');
    fx.status('Your session has ended. Connect again to keep playing', 'bad');
    $('who').textContent = '';
    $('actions').replaceChildren(connectButton('Connect again'));
    return;
  }
  here = ahead = await position(connection.account);
  const who = $('who');
  who.textContent = `Playing as ${short(connection.account)}`;
  who.title = connection.account;
  fx.place(here);
  fx.budget(movesLeft(connection));
  fx.status(`You are at (${here.x}, ${here.y}) after ${plural(here.moves, 'move')}`);
  $('hint').hidden = false;
  log(`session is live; you are at (${here.x}, ${here.y}) after ${plural(here.moves, 'move')}`);

  const leave = document.createElement('button');
  leave.type = 'button';
  leave.className = 'quiet';
  leave.textContent = 'Disconnect';
  leave.title = 'Forgets the session on this device; moves already sent still land';
  leave.onclick = () => {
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
  node.onclick = connect;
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
    fx.status('Could not reach Starknet. Your session is kept on this device', 'bad');
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'primary';
    again.textContent = 'Try again';
    again.onclick = () => void open(connection);
    $('actions').replaceChildren(again);
  }
}

fx.mount($('board'), BOARD);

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
  /** Said after the board loads, when a renewal was denied and the old session goes on. */
  let kept: string | null = null;
  try {
    // The keychain answers in the URL fragment.
    const before = loadConnection(store);
    const fresh = finishConnect(location.hash, store);
    if (fresh) {
      history.replaceState(null, '', '/');
      log(before && before.session.publicKey === fresh.session.publicKey ? 'the keychain renewed the session' : 'the keychain approved the session');
    }
    connection = fresh ?? before;
  } catch (error) {
    history.replaceState(null, '', '/');
    log(`not connected: ${(error as Error).message}`);
    // A denied renewal leaves the stored session as it was: the player goes on with it.
    connection = loadConnection(store);
    if (connection) kept = `${explainKeychain(error)}. Your current session still works`;
    else fx.status(explainKeychain(error), 'bad');
  }
  if (connection) {
    await open(connection);
    if (kept) fx.notice(kept);
  } else $('actions').replaceChildren(connectButton());
}
