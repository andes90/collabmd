import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { createStaticHandler } from '../../src/server/infrastructure/http/create-static-handler.js';
import { readBinaryRequestBody } from '../../src/server/infrastructure/http/request-body.js';
import { sendStreamResponse } from '../../src/server/infrastructure/http/http-response.js';

test('request body reader drains an oversized stream before returning 413', async () => {
  let chunksRead = 0;
  const request = Readable.from((async function* chunks() {
    for (const text of ['abc', 'def', 'ghi']) {
      chunksRead += 1;
      yield Buffer.from(text);
    }
  })());

  await assert.rejects(() => readBinaryRequestBody(request, 5), { statusCode: 413 });
  assert.equal(chunksRead, 3);
});

test('stream response writes its source through the response', async () => {
  const chunks = [];
  const response = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  response.writeHead = (statusCode, headers) => {
    assert.equal(statusCode, 200);
    assert.equal(headers['Content-Type'], 'text/plain');
  };

  await sendStreamResponse({ method: 'GET' }, response, {
    headers: { 'Content-Type': 'text/plain' },
    stream: Readable.from(['one', 'two']),
  });
  assert.equal(Buffer.concat(chunks).toString(), 'onetwo');
});

test('production static files share compressed buffers across simultaneous and later requests by encoding', async (t) => {
  const publicDir = await mkdtemp(join(tmpdir(), 'collabmd-static-'));
  t.after(() => rm(publicDir, { recursive: true, force: true }));
  const path = join(publicDir, 'app.js');
  const source = 'console.log("hello");\n'.repeat(200);
  await writeFile(path, source);
  const production = createStaticHandler({ publicDir, nodeEnv: 'production' });
  const dev = createStaticHandler({ publicDir, nodeEnv: 'development' });

  async function request(handler, encoding, method = 'GET') {
    const { promise, resolve } = Promise.withResolvers();
    const headers = {};
    await handler({ method, headers: { 'accept-encoding': encoding } }, {
      getHeader: (key) => headers[key],
      setHeader: (key, value) => { headers[key] = value; },
      writeHead: (_code, values) => Object.assign(headers, values),
      end: (body) => resolve({ body, headers }),
    }, { pathname: '/app.js' });
    return promise;
  }

  const [first, second, gzip] = await Promise.all([
    request(production, 'br'), request(production, 'gzip, br'), request(production, 'gzip'),
  ]);
  assert.equal(first.body, second.body);
  assert.equal((await request(production, 'br')).body, first.body);
  assert.equal(first.headers['Content-Encoding'], 'br');
  assert.equal(first.headers.Vary, 'Accept-Encoding');
  assert.equal(first.body.buffer.byteLength, first.body.length);
  assert.equal(brotliDecompressSync(first.body).toString(), source);
  assert.equal(gzip.headers['Content-Encoding'], 'gzip');
  assert.equal(gunzipSync(gzip.body).toString(), source);
  assert.equal((await request(production, 'identity')).body.toString(), source);
  assert.equal((await request(production, 'br', 'HEAD')).body, undefined);

  await request(dev, 'br');
  await writeFile(path, source + '// changed');
  assert.equal(brotliDecompressSync((await request(dev, 'br')).body).toString(), source + '// changed');
});
