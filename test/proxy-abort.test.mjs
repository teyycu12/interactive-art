/**
 * 生成服務回應送到一半就斷線（崩潰、被重開）時，代理要收尾、讓出名額。
 *
 * Node 在這種情況只會發 aborted＋close，沒有 end 也沒有 error —— 只接 end/error 的話，
 * 換裝代理的 6 個名額漏光後 /api/dressup 永遠回 too_busy，而換裝是生成失敗時最後的退路
 * （2026-12-10）。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let vision;
let server;
let base;

before(async () => {
  // 假的生成服務：送出標頭和半份本文，然後直接砍掉連線
  vision = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100000' });
      res.write('{"ok":true,"views":"');
      setTimeout(() => res.socket.destroy(), 10);
    });
  });
  await new Promise((r) => vision.listen(0, '127.0.0.1', r));
  process.env.VISION_PORT = String(vision.address().port);
  const { createHttpLayer } = await import('../server/httplayer.js');
  const layer = createHttpLayer({
    root: process.cwd(), publicDir: process.cwd(),
    keyMatches: () => false, onScreenCapture: () => false,
  });
  server = http.createServer(layer.handleRequest);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections();
  vision.closeAllConnections();
  server.close();
  vision.close();
});

const post = (path) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  signal: AbortSignal.timeout(3000),
}).then((r) => r.json());

test('換裝：上游中途斷線也會回應，連續 10 次都不會漏光名額', async () => {
  for (let i = 0; i < 10; i++) {
    const body = await post('/api/dressup');
    assert.equal(body.ok, false);
    assert.equal(body.error, 'vision_service_unavailable', `第 ${i + 1} 次：${body.error}`);
  }
});

test('站位預覽：上游中途斷線也會回應，連續 10 次都不會漏光名額', async () => {
  for (let i = 0; i < 10; i++) {
    const body = await post('/api/preview');
    assert.equal(body.ok, false);
    assert.notEqual(body.error, 'too_busy', `第 ${i + 1} 次就滿了`);
    // 預覽有每秒限流，間隔開來免得被它擋下
    await new Promise((r) => setTimeout(r, 150));
  }
});
