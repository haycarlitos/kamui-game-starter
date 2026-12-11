// The game client: connect through the Kamui keychain with the game's reviewed preset, then send
// each move as a sponsored session call. The session key lives in sessionStorage. Everything the
// player sees happen (piece, trail, burst, HUD, sounds) is fx.ts; this file is the Kamui and world
// logic only.
import { RpcProvider, type Call } from 'starknet';
import {
  beginConnect,
  finishConnect,
  forgetConnection,
  isConnectionAlive,
  loadConnection,
  sessionCall,
  sponsor,
  type Connection,
} from '@starknetfoundation/kamui-sdk';
import { DefaultFx, type GameFx, type Position } from './fx';

type Config = { keychainUrl: string; rpcUrl: string; actions: string; sponsorUrl: string; explorerUrl: string };

const BOARD = 16;
/** The world's Direction enum: the variant index is the single calldata felt. */
const DIRECTIONS = { Left: 0, Right: 1, Up: 2, Down: 3 } as const;
type Direction = keyof typeof DIRECTIONS;
const KEYS: Record<string, Direction> = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };
const ARROWS: Record<Direction, string> = { Left: '←', Right: '→', Up: '↑', Down: '↓' };

const $ = (id: string) => document.getElementById(id)!;
const config = (await (await fetch('/config.json')).json()) as Config;
const provider = new RpcProvider({ nodeUrl: config.rpcUrl });
const fx: GameFx = new DefaultFx();
const started = performance.now();
const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

/** A line in the log; with a hash, the hash links to the explorer. */
function log(text: string, tx?: string) {
  const line = document.createElement('div');
  const time = document.createElement('time');
  time.textContent = `${((performance.now() - started) / 1000).toFixed(1).padStart(6)}s`;
  line.append(time, text);
  if (tx) {
    const link = document.createElement('a');
    link.href = `${config.explorerUrl}${tx}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = tx;
    line.append(' ', link);
  }
  $('log').append(line);
  line.scrollIntoView({ block: 'nearest' });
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

function connect() {
  location.assign(
    beginConnect(
      {
        keychainUrl: config.keychainUrl,
        redirectUri: `${location.origin}/`,
        appName: 'Kamui game starter',
        validUntil: Math.floor(Date.now() / 1000) + 2 * 3600,
        maxCalls: 200,
        // The reviewed preset names this scope in words; the calls are sent too for a keychain
        // that does not know presets yet. Both say the same thing: move() on the actions contract.
        preset: 'game-starter',
        calls: [{ to: config.actions, entrypoint: 'move' }],
      },
      sessionStorage,
    ),
  );
}

let busy = false;
let here: Position = { x: 0, y: 0, moves: 0 };
async function move(connection: Connection, direction: Direction) {
  if (busy) return;
  busy = true;
  try {
    const call: Call = { contractAddress: config.actions, entrypoint: 'move', calldata: [String(DIRECTIONS[direction])] };
    const prepared = await sessionCall(connection, [call], provider);
    if (!prepared) throw new Error('the session has used all its moves; connect again');
    fx.sent(direction, here, target(here, direction));
    const start = performance.now();
    const transaction = await sponsor(config.sponsorUrl, prepared.call);
    log(`${direction}: sent`, transaction);
    await provider.waitForTransaction(transaction);
    const seconds = (performance.now() - start) / 1000;
    here = await position(connection.account);
    fx.confirmed({ direction, tx: transaction, seconds, at: here });
    log(`${direction}: confirmed after ${seconds.toFixed(1)} s, now at (${here.x}, ${here.y}), ${here.moves} moves`);
  } catch (error) {
    fx.failed((error as Error).message);
    log(`${direction}: ${(error as Error).message}`);
  } finally {
    busy = false;
  }
}

async function ready(connection: Connection) {
  $('who').textContent = `Playing as ${connection.account}`;
  if (!(await isConnectionAlive(connection, provider))) {
    log('the session no longer exists on the account (it ends when owners change, or when it expires)');
    forgetConnection(sessionStorage);
    fx.session('ended');
    connectButton();
    return;
  }
  fx.mount($('board'), BOARD);
  here = await position(connection.account);
  fx.place(here);
  fx.session('live');
  log(`session is live; you are at (${here.x}, ${here.y}) after ${here.moves} moves`);

  const pad = document.createElement('div');
  pad.id = 'pad';
  const key = (direction?: Direction) => {
    const node = document.createElement('button');
    node.type = 'button';
    if (direction) {
      node.textContent = ARROWS[direction];
      node.dataset.direction = direction;
      node.setAttribute('aria-label', direction);
      node.onclick = () => void move(connection, direction);
    } else node.disabled = true;
    return node;
  };
  pad.append(key(), key('Up'), key(), key('Left'), key(), key('Right'), key(), key('Down'), key());
  const leave = document.createElement('button');
  leave.type = 'button';
  leave.textContent = 'Disconnect';
  leave.onclick = () => {
    forgetConnection(sessionStorage);
    location.assign('/');
  };
  $('actions').replaceChildren(pad, leave);
  window.addEventListener('keydown', (event) => {
    const direction = KEYS[event.key];
    if (!direction) return;
    event.preventDefault();
    void move(connection, direction);
  });
}

function connectButton() {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'primary';
  node.textContent = 'Play with Kamui';
  node.onclick = connect;
  $('actions').replaceChildren(node);
}

try {
  // The keychain answers in the URL fragment.
  const fresh = finishConnect(location.hash, sessionStorage);
  if (fresh) {
    history.replaceState(null, '', '/');
    log('the keychain approved the session');
  }
  const connection = fresh ?? loadConnection(sessionStorage);
  if (connection) await ready(connection);
  else connectButton();
} catch (error) {
  history.replaceState(null, '', '/');
  log(`not connected: ${(error as Error).message}`);
  connectButton();
}
