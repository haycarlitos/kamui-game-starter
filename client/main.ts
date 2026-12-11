// The game client: connect through the Kamui keychain with the game's reviewed preset, then send
// each move as a sponsored session call. The session key lives in sessionStorage.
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

type Config = { keychainUrl: string; rpcUrl: string; actions: string; sponsorUrl: string };
type Position = { x: number; y: number; moves: number };

const BOARD = 16;
/** The world's Direction enum: the variant index is the single calldata felt. */
const DIRECTIONS = { Left: 0, Right: 1, Up: 2, Down: 3 } as const;
const KEYS: Record<string, keyof typeof DIRECTIONS> = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };

const $ = (id: string) => document.getElementById(id)!;
const config = (await (await fetch('/config.json')).json()) as Config;
const provider = new RpcProvider({ nodeUrl: config.rpcUrl });
const started = performance.now();
const log = (text: string) => {
  $('log').textContent += `${((performance.now() - started) / 1000).toFixed(1).padStart(6)}s  ${text}\n`;
};

async function position(player: string): Promise<Position> {
  // position(player) returns the Position model: player, x, y, moves.
  const [, x, y, moves] = await provider.callContract({ contractAddress: config.actions, entrypoint: 'position', calldata: [player] });
  return { x: Number(BigInt(x!)), y: Number(BigInt(y!)), moves: Number(BigInt(moves!)) };
}

function drawBoard(at: Position) {
  const board = $('board');
  board.hidden = false;
  board.replaceChildren(
    ...Array.from({ length: BOARD * BOARD }, (_, i) => {
      const cell = document.createElement('div');
      if (i % BOARD === at.x && Math.floor(i / BOARD) === at.y) cell.className = 'me';
      return cell;
    }),
  );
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
async function move(connection: Connection, direction: keyof typeof DIRECTIONS) {
  if (busy) return;
  busy = true;
  try {
    const call: Call = { contractAddress: config.actions, entrypoint: 'move', calldata: [String(DIRECTIONS[direction])] };
    const prepared = await sessionCall(connection, [call], provider);
    if (!prepared) throw new Error('the session has used all its moves; connect again');
    const start = performance.now();
    const transaction = await sponsor(config.sponsorUrl, prepared.call);
    log(`${direction}: sent ${transaction}`);
    await provider.waitForTransaction(transaction);
    const at = await position(connection.account);
    drawBoard(at);
    log(`${direction}: confirmed after ${((performance.now() - start) / 1000).toFixed(1)} s, now at (${at.x}, ${at.y}), ${at.moves} moves`);
  } catch (error) {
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
    connectButton();
    return;
  }
  const at = await position(connection.account);
  drawBoard(at);
  log(`session is live; you are at (${at.x}, ${at.y}) after ${at.moves} moves`);

  const pad = document.createElement('div');
  pad.id = 'pad';
  const key = (label: string, direction?: keyof typeof DIRECTIONS) => {
    const node = document.createElement('button');
    node.textContent = label;
    if (direction) node.onclick = () => void move(connection, direction);
    else node.disabled = true;
    return node;
  };
  pad.append(key(''), key('Up', 'Up'), key(''), key('Left', 'Left'), key(''), key('Right', 'Right'), key(''), key('Down', 'Down'), key(''));
  const leave = document.createElement('button');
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
