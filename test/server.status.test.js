// Rotas da tela "Mudar status": validação (400), prévia sem auditoria e mudança auditada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp } from './helpers/app.js';

function services() {
  const seen = [];
  const statusService = {
    async tree(o) { seen.push(['tree', o]); return { items: [], statuses: {}, truncated: false }; },
    async preview(i) { seen.push(['preview', i]); return { items: i.keys.map((key) => ({ key, from: 'Aberto', path: null })) }; },
    async change(i) { seen.push(['change', i]); return { results: [{ key: i.keys[0], status: 'moved', from: 'Aberto', path: [i.target] }, ...i.keys.slice(1).map((key) => ({ key, status: 'error', error: 'x' }))] }; },
  };
  return { seen, ctx: { statusService, supportService: { exclusive: (fn) => fn() } } };
}
const audits = (db) => db.prepare('SELECT action, detail FROM audit ORDER BY id').all().map((r) => [r.action, JSON.parse(r.detail)]);

test('status: árvore, prévia e mudança com auditoria', async () => {
  const s = services();
  const t = await makeTestApp({ services: s.ctx });
  assert.equal((await t.json('GET', '/api/status/tree?includeDone=1')).status, 200);
  assert.deepEqual(s.seen[0], ['tree', { includeDone: true }]);
  assert.equal((await t.json('POST', '/api/status/preview', { keys: [], target: 'Concluído' })).status, 400);
  const pv = await t.json('POST', '/api/status/preview', { keys: ['QSENSE-1'], target: 'Concluído' });
  assert.equal(pv.status, 200);
  assert.equal(audits(t.db).length, 0);
  const res = await t.json('POST', '/api/status/change', { keys: ['QSENSE-1', 'QSENSE-2'], target: 'Concluído' });
  assert.equal(res.status, 200);
  assert.deepEqual(audits(t.db).at(-1), ['status.change', { target: 'Concluído', keys: ['QSENSE-1', 'QSENSE-2'], moved: [{ key: 'QSENSE-1', from: 'Aberto', path: ['Concluído'] }], errors: ['QSENSE-2'] }]);
});
