// Electron's Node runtime owns main-process fetch. Observe its socket calls
// here, in a dedicated process with one local server and no other traffic.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Socket } = require('node:net');

async function checkDefaultFetch() {
  let markings = 0;
  const setTypeOfService = Socket.prototype.setTypeOfService;
  Socket.prototype.setTypeOfService = function (value) {
    markings++;
    return setTypeOfService.call(this, value);
  };
  const server = createServer((_req, res) => res.end('saved'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/project`, {
      method: 'PATCH', body: '{}', signal: AbortSignal.timeout(5000),
    });
    assert.equal(await response.text(), 'saved');
    assert.equal(markings, 0, 'default HTTP/1 requests must skip optional IP traffic marking');
  } finally {
    Socket.prototype.setTypeOfService = setTypeOfService;
    server.close();
  }
}

checkDefaultFetch().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
