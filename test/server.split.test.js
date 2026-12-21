// Rotas da tela "Quebra de atividade": validação (400), busca e prévia sem auditoria, gravação auditada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp } from './helpers/app.js';

function services() {
  const seen = [];
  const splitService = {
    async candidates(q) { seen.push(['candidates', q]); return { items: [], truncated: false }; },
    async preview(i) { seen.push(['preview', i]); return { items: i.items.map((x) => ({ key: x.key, parts: [] })) }; },
    async run(i) { seen.push(['run', i]); return { results: [{ key: 'QSENSE-1', status: 'done' }, { key: 'QSENSE-2', status: 'error', errors: ['x'] }] }; },
  };
  return { seen, ctx: { splitService, supportService: { exclusive: (fn) => fn() } } };
}
const audits = (db) => db.prepare('SELECT action, detail FROM audit ORDER BY id').all().map((r) => [r.action, JSON.parse(r.detail)]);

test('quebra: busca, prévia e gravação com auditoria', async () => {
  const s = services();
  const t = await makeTestApp({ services: s.ctx });
  assert.equal((await t.json('GET', '/api/split/candidates?minHours=0')).status, 400);
  assert.equal((await t.json('GET', '/api/split/candidates?minHours=40')).status, 200);
  assert.deepEqual(s.seen[0], ['candidates', { minHours: 40 }]);
  assert.equal((await t.json('POST', '/api/split/preview', { items: [{ key: 'QSENSE-1', parts: 1 }] })).status, 400);
  assert.equal((await t.json('POST', '/api/split/preview', { items: [{ key: 'QSENSE-1', parts: 3 }] })).status, 200);
  assert.equal(audits(t.db).length, 0);
  const items = [{ key: 'QSENSE-1', parts: 3 }, { key: 'QSENSE-2', parts: 2 }];
  assert.equal((await t.json('POST', '/api/split/run', { items })).status, 200);
  assert.deepEqual(audits(t.db).at(-1), ['split.run', { items, done: ['QSENSE-1'], partial: [], errors: ['QSENSE-2'] }]);
});
