// The game's web server. Development and small deployments.
//
//   bun run server.ts        http://localhost:5177
//
// It serves the page, hands the browser the public configuration, pays for the moves posted to
// /api/sponsor, and relays /rpc to the node, so the browser never holds the credentials or a node
// URL that carries a key. With PAYMASTER_URL the moves are paid by a paymaster of your own
// (paymaster.ts); without it they go to a Kamui backend's /sponsor with this game's credentials.
import { PaymasterRpc, RpcProvider } from 'starknet';
import { paymasterRoute } from './paymaster';
import { proxyHeaders } from './proxy';

const PORT = Number(process.env.PORT ?? 5177);
if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535) throw new Error('PORT must be a port number');
const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
};
const RPC_URL = required('RPC_URL');
/** Requests to the node or the backend that get no answer in this long are given up on. */
const UPSTREAM_TIMEOUT_MS = 30_000;
/** A session call is a few hundred felts; nothing the browser sends here is bigger than this. */
const MAX_BODY_BYTES = 64 * 1024;

// Public values only. The browser reads the chain through this server's /rpc relay unless
// RPC_PUBLIC_URL names a node it may call directly (a keyless public endpoint).
const config = {
  keychainUrl: process.env.KEYCHAIN_URL ?? 'http://localhost:5173',
  rpcUrl: process.env.RPC_PUBLIC_URL || '/rpc',
  // Where a transaction hash in the log links to. Voyager mainnet by default.
  explorerUrl: process.env.EXPLORER_URL ?? 'https://voyager.online/tx/',
  actions: required('ACTIONS_ADDRESS'),
  sponsorUrl: '/api/sponsor',
  // What one approval covers. A renewal asks for the same again.
  sessionHours: Number(process.env.SESSION_HOURS ?? 2),
  sessionMoves: Number(process.env.SESSION_MOVES ?? 200),
};
if (!/^0x[0-9a-fA-F]{1,64}$/.test(config.actions)) throw new Error('ACTIONS_ADDRESS is not a hex address');
if (!(config.sessionHours > 0 && config.sessionHours <= 24 * 30)) throw new Error('SESSION_HOURS must be a number of hours between 0 and 720');
if (!(Number.isInteger(config.sessionMoves) && config.sessionMoves >= 2 && config.sessionMoves <= 100_000)) throw new Error('SESSION_MOVES must be a whole number from 2 to 100000');

// The sponsor pays only for calls to the contract named in the game's preset. A preset that names
// another deployment refuses every move for every player (CALL_NOT_SPONSORED), so check it here.
const presetPath = process.env.PRESET_FILE ?? `${import.meta.dir}/../preset.json`;
const preset = (await Bun.file(presetPath).json().catch(() => {
  throw new Error(`could not read the game's preset at ${presetPath} (set PRESET_FILE if it lives elsewhere)`);
})) as { chains?: Record<string, { contracts?: { address: string }[] }> };
const presetAddresses = Object.values(preset.chains ?? {}).flatMap((chain) => chain.contracts ?? []).map((contract) => contract.address);
if (!presetAddresses.some((address) => BigInt(address) === BigInt(config.actions))) {
  throw new Error(
    `ACTIONS_ADDRESS is ${config.actions} but ${presetPath} names ${presetAddresses.join(', ') || 'no contract'}: ` +
      'the sponsor would refuse every move. Put the deployed actions address in preset.json (and in the folder the backend reads with PRESETS_DIR), or point ACTIONS_ADDRESS at the deployment the preset names.',
  );
}

const sponsorToken = process.env.SPONSOR_SERVER_TOKEN || undefined;
const sponsorAppKey = process.env.SPONSOR_APP_KEY || undefined;
if (sponsorAppKey && !/^[A-Za-z0-9_-]{16,64}$/.test(sponsorAppKey)) throw new Error('SPONSOR_APP_KEY is malformed');
if (sponsorToken && !sponsorAppKey) throw new Error('SPONSOR_SERVER_TOKEN needs SPONSOR_APP_KEY');
const PAYMASTER_URL = process.env.PAYMASTER_URL || undefined;
if (!PAYMASTER_URL && !sponsorToken && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(API)) {
  console.warn('SPONSOR_SERVER_TOKEN is empty and API_URL is not local: a hosted backend answers APP_AUTH_REQUIRED to every move');
}

const positive = (name: string, fallback: number) => {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a whole number above zero`);
  return value;
};

/** The route that pays through PAYMASTER_URL, after checking that the node and the keychain are on one network. */
async function ownPaymaster(url: string) {
  if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$))/.test(url)) throw new Error('PAYMASTER_URL must start with https://, since the API key travels with every request');
  const withDeadline = (ms: number, more: RequestInit = {}) => (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, ...more, signal: AbortSignal.timeout(ms) });
  const provider = new RpcProvider({ nodeUrl: RPC_URL, baseFetch: withDeadline(10_000) });
  const chainId = await provider.getChainId();
  const keychain = (await fetch(`${config.keychainUrl.replace(/\/+$/, '')}/config.json`, { signal: AbortSignal.timeout(10_000) })
    .then((response) => response.json())
    .catch(() => { throw new Error(`could not read ${config.keychainUrl}/config.json, which names the accounts to pay for`); })) as { chain: string; classHash: string; legacyClasses?: { classHash: string }[] };
  if (BigInt(`0x${Buffer.from(keychain.chain).toString('hex')}`) !== BigInt(chainId)) throw new Error(`KEYCHAIN_URL is on ${keychain.chain} and RPC_URL is on another network`);
  // The classes the keychain signs players in to. Restart the server when Kamui adds one.
  const named = (process.env.KAMUI_ACCOUNT_CLASSES ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  const accountClasses = named.length ? named : [keychain.classHash, ...(keychain.legacyClasses ?? []).map((legacy) => legacy.classHash)];
  const paymaster = new PaymasterRpc({ nodeUrl: url, headers: { 'x-paymaster-api-key': required('PAYMASTER_API_KEY') }, baseFetch: withDeadline(15_000, { redirect: 'error' }) }); // a redirect would take the key elsewhere
  return paymasterRoute({ chainId, provider, paymaster, accountClasses, actions: config.actions, movesPerMinute: positive('PAYMASTER_MOVES_PER_MINUTE', 60), movesPerDay: positive('PAYMASTER_MOVES_PER_DAY', 500) });
}
const payForMove = PAYMASTER_URL ? await ownPaymaster(PAYMASTER_URL) : null;

// GAME_PANEL=compact hides the pad (arrow keys still move) and opens History, for 9:16 recordings and demos.
const panel = process.env.GAME_PANEL === 'compact' ? 'compact' : 'full';

const build = await Bun.build({ entrypoints: [`${import.meta.dir}/main.ts`], target: 'browser' });
if (!build.success) {
  for (const log of build.logs) console.error(log);
  throw new Error('could not bundle main.ts');
}
const script = await build.outputs[0]!.text();
// KAMUI_THEME picks auto (the device's setting, the default), dark or light, as the keychain does.
const theme = ['auto', 'dark', 'light'].includes(process.env.KAMUI_THEME ?? '') ? process.env.KAMUI_THEME! : 'auto';
const page = (await Bun.file(`${import.meta.dir}/index.html`).text()).replace('data-theme="auto"', `data-theme="${theme}" data-panel="${panel}"`);
const styles: Record<string, string> = {
  '/theme.css': await Bun.file(`${import.meta.dir}/theme.css`).text(),
  '/game.css': await Bun.file(`${import.meta.dir}/game.css`).text(),
};

/** Forwards one JSON POST upstream and answers with its status and JSON body only: no upstream
 * headers, no HTML error pages, and a code the client's explain.ts knows when upstream is silent. */
async function relay(upstreamUrl: string, headers: Record<string, string>, body: string): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch {
    return Response.json({ error: 'UPSTREAM_UNAVAILABLE' }, { status: 502 });
  }
  const responseHeaders: Record<string, string> = { 'content-type': 'application/json' };
  const retryAfter = upstream.headers.get('retry-after');
  if (retryAfter) responseHeaders['retry-after'] = retryAfter;
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  development: false,
  maxRequestBodySize: MAX_BODY_BYTES,
  error: () => Response.json({ error: 'INTERNAL' }, { status: 500 }),
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === '/main.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/config.json') return Response.json(config);
    if (url.pathname in styles) return new Response(styles[url.pathname], { headers: { 'content-type': 'text/css; charset=utf-8' } });
    if (url.pathname === '/api/sponsor') {
      if (request.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 });
      if (payForMove) return payForMove(await request.text());
      return relay(`${API}/sponsor`, proxyHeaders(request, server.requestIP(request)?.address, sponsorToken, sponsorAppKey), await request.text());
    }
    if (url.pathname === '/rpc') {
      // The node, through this server: the browser never sees RPC_URL. JSON-RPC is POST only.
      if (request.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405 });
      return relay(RPC_URL, { 'content-type': 'application/json' }, await request.text());
    }
    if (url.pathname.startsWith('/api/')) return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
    if (url.pathname === '/') return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    return new Response('not found', { status: 404 });
  },
});
console.log(`game on http://localhost:${PORT}, moves paid by ${PAYMASTER_URL ? 'your paymaster' : 'the Kamui backend'}`);
