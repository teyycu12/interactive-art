/**
 * 主持電腦本機開的主辦端免輸入密鑰（server/localHost.js、/api/host/local-key）。
 *
 * 這個端點把密鑰交出去，所以這裡守的主要是「不該拿到的拿不到」：
 * 區網手機、經 ngrok 從外網進來的、DNS rebinding 的惡意網頁。
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { isLocalHostRequest } from '../server/localHost.js';
import { createHttpLayer } from '../server/httplayer.js';

/** 假的請求：只有 isLocalHostRequest 會看的那幾個欄位 */
const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers: { host: 'localhost:3000', ...headers } });

describe('判斷是不是主持電腦本機', () => {
  test('本機用 localhost／127.0.0.1／[::1] 開：是', () => {
    assert.equal(isLocalHostRequest(req('127.0.0.1')), true);
    assert.equal(isLocalHostRequest(req('::1', { host: '[::1]:3000' })), true);
    assert.equal(isLocalHostRequest(req('::ffff:127.0.0.1', { host: '127.0.0.1:3000' })), true);
    assert.equal(isLocalHostRequest(req('127.0.0.1', { origin: 'https://localhost:3000' })), true);
  });

  test('區網手機：不是（自己塞 Host: localhost 也一樣）', () => {
    assert.equal(isLocalHostRequest(req('192.168.1.23')), false);
    assert.equal(isLocalHostRequest(req('172.19.37.88', { host: 'localhost:3000' })), false);
  });

  test('經 ngrok 從外網進來：不是（連線來自本機，但帶著代理標頭）', () => {
    // ngrok 是本機程式，這種連線的 remoteAddress 就是 127.0.0.1 —— 只看位址的話外網的人直接進控制台
    assert.equal(isLocalHostRequest(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), false);
    assert.equal(isLocalHostRequest(req('127.0.0.1', { 'x-forwarded-proto': 'https' })), false);
    assert.equal(isLocalHostRequest(req('127.0.0.1', { forwarded: 'for=203.0.113.9' })), false);
    // ngrok 設成不加標頭時，Host 仍是 ngrok 網域
    assert.equal(isLocalHostRequest(req('127.0.0.1', { host: 'pixelair.ngrok-free.app' })), false);
  });

  test('DNS rebinding：惡意網域解析到 127.0.0.1，Host 標頭不是 localhost，不是', () => {
    assert.equal(isLocalHostRequest(req('127.0.0.1', { host: 'evil.example:3000' })), false);
    assert.equal(isLocalHostRequest(req('127.0.0.1', { host: 'localhost.evil.example' })), false);
  });

  test('從別的網站發出的請求：Origin 不是本機，不是', () => {
    assert.equal(isLocalHostRequest(req('127.0.0.1', { origin: 'https://evil.example' })), false);
    assert.equal(isLocalHostRequest(req('127.0.0.1', { origin: 'null' })), false);
  });

  test('沒有 Host 標頭：不是', () => {
    assert.equal(isLocalHostRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }), false);
  });
});

describe('/api/host/local-key', () => {
  let server;
  let port;

  before(async () => {
    const layer = createHttpLayer({
      root: process.cwd(), publicDir: process.cwd(),
      keyMatches: () => false, onScreenCapture: () => false,
      getHostKey: () => 'ABC234',
    });
    server = http.createServer(layer.handleRequest);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  after(() => server.close());

  /** 用 http.request 而不是 fetch：fetch 不准自己設 Host 標頭 */
  const get = (headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/host/local-key', method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
      }));
    });
    r.on('error', reject);
    r.end();
  });

  test('本機開的主辦端拿得到密鑰，而且不准快取', async () => {
    const r = await get({ host: `localhost:${port}` });
    assert.equal(r.status, 200);
    assert.equal(r.body.key, 'ABC234');
    assert.equal(r.cache, 'no-store');
  });

  test('經代理轉進來的拿不到，回應裡也沒有密鑰', async () => {
    const r = await get({ host: `localhost:${port}`, 'x-forwarded-for': '203.0.113.9' });
    assert.equal(r.status, 403);
    assert.equal(r.body.key, undefined);
    assert.equal(r.cache, 'no-store');
  });

  test('Host 不是本機（DNS rebinding）拿不到', async () => {
    const r = await get({ host: `evil.example:${port}` });
    assert.equal(r.status, 403);
  });

  test('只收 GET', async () => {
    const r = await get({ host: `localhost:${port}` }, 'POST');
    assert.equal(r.status, 405);
  });

  test('沒給 getHostKey（測試或舊的呼叫端）：一律拿不到', async () => {
    const layer = createHttpLayer({ root: process.cwd(), publicDir: process.cwd(), keyMatches: () => false, onScreenCapture: () => false });
    const s = http.createServer(layer.handleRequest);
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const p = s.address().port;
    const status = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: p, path: '/api/host/local-key', headers: { host: `localhost:${p}` } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
    });
    s.close();
    assert.equal(status, 403);
  });
});
