/**
 * HTTP API — what POST /api/v1/generate hands to the callback delivery.
 * The server is loaded with `deliver` mocked (it records the payload instead of sending it), which
 * is why these cases have a file of their own; DNS is stubbed to a public address so the
 * callbackUrl passes its check without a lookup.
 */

import { describe, test, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';

const delivered = [];
let server;
let base;

beforeAll(async () => {
  jest.unstable_mockModule('./delivery.js', () => ({
    deliver: async (url, payload) => { delivered.push({ url, payload }); return { status: 'delivered' }; },
    getDeadLetterDir: () => null,
  }));
  const mod = await import('./http-server.js');
  server = mod.server;
  mod._setDnsLookup(async () => [{ address: '93.184.216.34', family: 4 }]);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

const v2 = (name) => JSON.parse(readFileSync(new URL(`../tests/fixtures-v2/${name}`, import.meta.url), 'utf8'));
const post = async (body) => {
  const res = await fetch(`${base}/api/v1/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

describe('/generate with a callbackUrl', () => {
  test('the delivered payload is the response without callbackStatus; with tables, tables is its last key too', async () => {
    const callbackUrl = 'https://hooks.example.test/tables';
    const { status, data } = await post({
      logicCore: v2('bestellung-daten.json'), catalog: v2('bestellung-daten-catalog.json'),
      correlationId: 'callback-tables', callbackUrl, tables: {},
    });
    expect(status).toBe(200);
    expect(data.callbackStatus).toBe('pending');
    const sent = delivered.find((d) => d.payload.correlationId === 'callback-tables');
    expect(sent.url).toBe(callbackUrl);
    expect(Object.keys(sent.payload)).toEqual(['correlationId', 'status', 'bpmnXml', 'svg', 'validation', 'diagnostics', 'tables']);
    const { callbackStatus, ...rest } = data;
    expect(sent.payload).toEqual(rest);
    expect(sent.payload.tables.markdown.startsWith('# Bestellung abwickeln\n')).toBe(true);
  }, 60_000);

  test('without tables the delivered payload has no tables key', async () => {
    const { data } = await post({
      logicCore: v2('bestellung-daten.json'), catalog: v2('bestellung-daten-catalog.json'),
      correlationId: 'callback-plain', callbackUrl: 'https://hooks.example.test/plain',
    });
    const sent = delivered.find((d) => d.payload.correlationId === 'callback-plain');
    expect(Object.keys(sent.payload)).toEqual(['correlationId', 'status', 'bpmnXml', 'svg', 'validation', 'diagnostics']);
    const { callbackStatus, ...rest } = data;
    expect(sent.payload).toEqual(rest);
  }, 60_000);
});
