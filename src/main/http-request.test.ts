import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { httpRequest } from './http-request';

it('sends the requested method, body and path to an IPv6 literal gateway', async () => {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(200).end(JSON.stringify([req.method, req.url, body]));
  });
  server.listen(0, '::1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const result = await httpRequest(`http://[::1]:${port}/probe?mode=test`, {
      method: 'POST', headers: {}, body: 'probe',
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual(['POST', '/probe?mode=test', 'probe']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
