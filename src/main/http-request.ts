import * as http from 'node:http';
import * as https from 'node:https';
import { urlToHttpOptions } from 'node:url';

/** Send a single provider-validation or sign-out request with the caller's headers. */
export function httpRequest(
  url: string,
  options: { method: string; headers: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'https:' ? https : http;
    // Node removes IPv6 authority brackets for the socket. Only take routing
    // fields from the URL, so userinfo never becomes a credential for the request.
    const { hostname, port, path } = urlToHttpOptions(parsed);
    const req = transport.request({ hostname, port, path, method: options.method, headers: options.headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
