// Tamanhos e UST: o admin escolhe outro usuário (token do admin, accountId do escolhido); usuário
// comum não pode mandar userId. O accountId vem do que o app guardou (token do usuário) ou de uma
// busca pelo e-mail no Jira com o token do admin (uma conta ativa só), guardada em cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp } from './helpers/app.js';

const ITEMS = [{ cat: 'CAT-105', size: 'M', ust: 8, task: 'Diagnóstico', description: '' }];
const Q = 'from=2026-10-21&to=2026-11-20';

async function setup({ search = {} } = {}) {
  const calls = [];
  const searches = [];
  const services = (u) => ({
    client: {
      async call(req) {
        if (req.path === '/rest/api/3/user/search') {
          searches.push([u.email, req.query?.query]);
          const out = search[req.query?.query];
          return out === 'fail' ? { status: 500, ok: false, data: { errorMessages: ['falhou'] } } : { status: 200, ok: true, data: out ?? [] };
        }
        return { status: 404, ok: false, data: {} };
      },
    },
    worklogService: {
      async sizeAnalysis(args) { calls.push(['analise', u.email, args]); return { tasks: [] }; },
      async changeSizes(args) { calls.push(['troca', u.email, args]); return { results: args.changes.map((c) => ({ key: c.key, status: 'updated', from: 'P', to: c.size })) }; },
    },
  });
  const t = await makeTestApp({ services });
  await t.json('PUT', '/api/admin/ust/catalogo', { items: ITEMS });
  const bia = t.login({ email: 'bia@x.com', name: 'Bia' });
  t.users.setJira(bia.user.id, { email: 'bia@tjmg.jus.br', token: 'tok', accountId: 'acc-bia' });
  const caio = t.login({ email: 'caio@x.com', name: 'Caio' });
  return { t, bia, caio, calls, searches };
}
const auditOf = (t, action) => t.db.prepare('SELECT user_id, detail FROM audit WHERE action = ? ORDER BY id').all(action).map((r) => [r.user_id, JSON.parse(r.detail)]);

test('admin vê os tamanhos de outro usuário com o accountId guardado dele; o próprio id = ele mesmo', async () => {
  const { t, bia, calls } = await setup();
  const res = await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${bia.user.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual([calls[0][0], calls[0][1], calls[0][2].accountId], ['analise', 'ana@x.com', 'acc-bia']);
  assert.equal((await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${t.user.id}`)).status, 200);
  assert.equal(calls[1][2].accountId, undefined);
  assert.equal((await t.json('GET', `/api/worklog/tamanhos?${Q}`)).status, 200);
  assert.equal(calls[2][2].accountId, undefined);
  assert.deepEqual(auditOf(t, 'ust.tamanhos.consulta'), [[t.user.id, { targetUserId: bia.user.id }]]);
});

test('admin troca tamanho de outro usuário: token do admin, accountId do escolhido e auditoria com o alvo', async () => {
  const { t, bia, calls } = await setup();
  const res = await t.json('POST', '/api/worklog/tamanhos', { userId: bia.user.id, changes: [{ key: 'QSENSE-1', size: 'M', from: 'P' }] });
  assert.equal(res.status, 200);
  assert.deepEqual([calls[0][0], calls[0][1], calls[0][2].accountId], ['troca', 'ana@x.com', 'acc-bia']);
  const [[actor, detail]] = auditOf(t, 'ust.tamanho');
  assert.equal(actor, t.user.id);
  assert.equal(detail.targetUserId, bia.user.id);
  assert.deepEqual(detail.changes.map((c) => [c.key, c.size, c.status]), [['QSENSE-1', 'M', 'updated']]);
  // Sem userId: sem alvo na auditoria (como antes).
  await t.json('POST', '/api/worklog/tamanhos', { changes: [{ key: 'QSENSE-2', size: 'M' }] });
  assert.equal(auditOf(t, 'ust.tamanho')[1][1].targetUserId, undefined);
  assert.equal(calls[1][2].accountId, undefined);
});

test('usuário comum não pode mandar userId (403), nem o próprio; sem userId segue como antes', async () => {
  const { t, bia, caio, calls } = await setup();
  for (const id of [caio.user.id, bia.user.id]) {
    const get = await caio.json('GET', `/api/worklog/tamanhos?${Q}&userId=${id}`);
    assert.equal(get.status, 403);
    assert.match((await get.json()).error, /administrador/);
    assert.equal((await caio.json('POST', '/api/worklog/tamanhos', { userId: id, changes: [{ key: 'QSENSE-1', size: 'M' }] })).status, 403);
  }
  assert.equal(calls.length, 0);
  assert.equal((await caio.json('GET', `/api/worklog/tamanhos?${Q}`)).status, 200);
  assert.deepEqual([calls[0][1], calls[0][2].accountId], ['caio@x.com', undefined]);
});

test('usuário escolhido inexistente (404), inativo ou userId inválido (400)', async () => {
  const { t, bia, calls } = await setup();
  assert.equal((await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=nao-existe`)).status, 404);
  t.users.setActive(bia.user.id, false);
  const inactive = await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${bia.user.id}`);
  assert.equal(inactive.status, 400);
  assert.match((await inactive.json()).error, /inativo/);
  assert.equal((await t.json('POST', '/api/worklog/tamanhos', { userId: 7, changes: [{ key: 'QSENSE-1', size: 'M' }] })).status, 400);
  assert.equal(calls.length, 0);
});

test('accountId não guardado: busca pelo e-mail com o token do admin (uma conta ativa), com cache', async () => {
  const { t, caio, calls, searches } = await setup({ search: {
    'caio@x.com': [{ accountId: 'acc-caio', active: true, accountType: 'atlassian' }, { accountId: 'acc-velho', active: false, accountType: 'atlassian' }],
  } });
  assert.equal((await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${caio.user.id}`)).status, 200);
  assert.equal((await t.json('POST', '/api/worklog/tamanhos', { userId: caio.user.id, changes: [{ key: 'QSENSE-1', size: 'M' }] })).status, 200);
  assert.deepEqual(calls.map((c) => c[2].accountId), ['acc-caio', 'acc-caio']);
  assert.deepEqual(searches, [['ana@x.com', 'caio@x.com']]);
});

test('busca pelo e-mail sem conta ativa, com mais de uma ou com erro do Jira: erro claro, nada chamado', async () => {
  for (const [found, re, status] of [
    [[], /Nenhuma conta ativa do Jira/, 400],
    [[{ accountId: 'a', active: true }, { accountId: 'b', active: true }], /Mais de uma conta ativa do Jira/, 400],
    ['fail', /Busca do usuário no Jira/, 502],
  ]) {
    const { t, caio, calls } = await setup({ search: { 'caio@x.com': found } });
    const res = await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${caio.user.id}`);
    assert.equal(res.status, status, String(re));
    const { error } = await res.json();
    assert.match(error, re);
    if (status === 400) assert.match(error, /caio@x\.com/);
    assert.equal(calls.length, 0);
  }
});

test('lista de usuários para o seletor: só admin (rota de administração)', async () => {
  const { t, caio } = await setup();
  assert.equal((await caio.json('GET', '/api/admin/usuarios')).status, 403);
  const list = await (await t.json('GET', '/api/admin/usuarios')).json();
  assert.deepEqual(list.users.filter((u) => u.active).map((u) => u.email), ['ana@x.com', 'bia@x.com', 'caio@x.com']);
});

test('catálogo de UST: usuário comum recebe 403 ao importar', async () => {
  const { caio } = await setup();
  assert.equal((await caio.json('PUT', '/api/admin/ust/catalogo', { items: ITEMS })).status, 403);
});

test('busca pelo e-mail: com emailAddress no resultado, só vale a conta com o e-mail exato (sem diferenciar maiúsculas)', async () => {
  // Prefixo: a única conta ativa achada é de outra pessoa (e-mail diferente) → recusa.
  {
    const { t, caio, calls } = await setup({ search: { 'caio@x.com': [{ accountId: 'acc-caiox', active: true, emailAddress: 'caio@x.com.br' }] } });
    const res = await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${caio.user.id}`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Nenhuma conta ativa do Jira/);
    assert.equal(calls.length, 0);
  }
  // Várias contas; uma com o e-mail exato (outra caixa) → é ela.
  {
    const { t, caio, calls } = await setup({ search: { 'caio@x.com': [
      { accountId: 'acc-outro', active: true, emailAddress: 'caio@x.com.br' },
      { accountId: 'acc-caio', active: true, emailAddress: 'Caio@X.com' },
    ] } });
    assert.equal((await t.json('GET', `/api/worklog/tamanhos?${Q}&userId=${caio.user.id}`)).status, 200);
    assert.equal(calls[0][2].accountId, 'acc-caio');
  }
});
