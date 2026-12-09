// Sponsorship credentials belong to this server, never to /config.json or the page's JS.
export function proxyHeaders(request: Request, clientAddress: string | undefined, sponsorToken?: string, sponsorAppKey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const forwarded = [request.headers.get('x-forwarded-for'), clientAddress].filter(Boolean).join(', ');
  if (forwarded) headers['x-forwarded-for'] = forwarded;
  // Whatever credential the browser sent is dropped: this server's policy owns its budget.
  if (new URL(request.url).pathname === '/api/sponsor') {
    if (sponsorToken) headers['x-kamui-sponsor-token'] = sponsorToken;
    if (sponsorAppKey) headers['x-kamui-app-key'] = sponsorAppKey;
  }
  return headers;
}
