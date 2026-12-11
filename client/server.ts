// The game's web server. Development and small deployments.
//
//   bun run server.ts        http://localhost:5177
//
// It serves the page, hands the browser the public configuration, and proxies /api to the Kamui
// backend with this game's sponsorship credentials attached, so the browser never holds them.
import { proxyHeaders } from './proxy';

const PORT = Number(process.env.PORT ?? 5177);
const API = process.env.API_URL ?? 'http://localhost:3000';
const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
};

// Public values only.
const config = {
  keychainUrl: process.env.KEYCHAIN_URL ?? 'http://localhost:5173',
  rpcUrl: required('RPC_URL'),
  // Where a transaction hash in the log links to. Voyager mainnet by default.
  explorerUrl: process.env.EXPLORER_URL ?? 'https://voyager.online/tx/',
  actions: required('ACTIONS_ADDRESS'),
  sponsorUrl: '/api/sponsor',
};
if (!/^0x[0-9a-fA-F]{1,64}$/.test(config.actions)) throw new Error('ACTIONS_ADDRESS is not a hex address');

const sponsorToken = process.env.SPONSOR_SERVER_TOKEN || undefined;
const sponsorAppKey = process.env.SPONSOR_APP_KEY || undefined;
if (sponsorAppKey && !/^[A-Za-z0-9_-]{16,64}$/.test(sponsorAppKey)) throw new Error('SPONSOR_APP_KEY is malformed');
if (sponsorToken && !sponsorAppKey) throw new Error('SPONSOR_SERVER_TOKEN needs SPONSOR_APP_KEY');

const build = await Bun.build({ entrypoints: [`${import.meta.dir}/main.ts`], target: 'browser' });
if (!build.success) {
  for (const log of build.logs) console.error(log);
  throw new Error('could not bundle main.ts');
}
const script = await build.outputs[0]!.text();
// KAMUI_THEME picks auto (the device's setting, the default), dark or light, as the keychain does.
const theme = ['auto', 'dark', 'light'].includes(process.env.KAMUI_THEME ?? '') ? process.env.KAMUI_THEME! : 'auto';
const page = (await Bun.file(`${import.meta.dir}/index.html`).text()).replace('data-theme="auto"', `data-theme="${theme}"`);
const styles: Record<string, string> = {
  '/theme.css': await Bun.file(`${import.meta.dir}/theme.css`).text(),
  '/game.css': await Bun.file(`${import.meta.dir}/game.css`).text(),
};

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === '/main.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/config.json') return Response.json(config);
    if (url.pathname in styles) return new Response(styles[url.pathname], { headers: { 'content-type': 'text/css; charset=utf-8' } });
    if (url.pathname.startsWith('/api/')) {
      return fetch(`${API}${url.pathname.slice(4)}`, {
        method: request.method,
        headers: proxyHeaders(request, server.requestIP(request)?.address, sponsorToken, sponsorAppKey),
        body: request.method === 'GET' ? undefined : await request.text(),
      });
    }
    if (url.pathname === '/') return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    return new Response('not found', { status: 404 });
  },
});
console.log(`game on http://localhost:${PORT}`);
