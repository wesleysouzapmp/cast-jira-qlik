// accountId do Jira de outro usuário do app, para o admin trabalhar por ele (Tamanhos e UST) com o
// próprio token. Ordem: o accountId que o app guardou quando a pessoa cadastrou o token (/myself);
// senão, busca pelo e-mail (o do Jira, senão o do app) em /rest/api/3/user/search com o token do
// admin, exigindo exatamente uma conta ativa. O resultado da busca fica em cache (por usuário).
import { JiraError, jiraMessage } from '../support/service.js';

export class AccountLookupError extends Error {}

export function createAccountResolver({ users }) {
  const cache = new Map();

  // client: cliente Jira do admin; user: usuário do app ({ id, email, name }).
  async function resolve(client, user) {
    const s = users.getSecrets(user.id);
    if (s.accountId) return s.accountId;
    if (cache.has(user.id)) return cache.get(user.id);
    const email = s.jiraEmail || user.email;
    const res = await client.call({ method: 'GET', path: '/rest/api/3/user/search', query: { query: email, maxResults: 20 } });
    if (!res.ok) throw new JiraError(res.status, `Busca do usuário no Jira: HTTP ${res.status} ${jiraMessage(res.data)}`.trim());
    const active = (Array.isArray(res.data) ? res.data : []).filter((u) => u?.accountId && u.active !== false && (u.accountType ?? 'atlassian') === 'atlassian');
    // /user/search casa por prefixo de nome e e-mail. Quando o Jira devolve emailAddress, só vale a
    // conta com o e-mail exato (sem diferenciar maiúsculas). Quando o Jira esconde os e-mails (perfil
    // privado), não há como conferir: aceita só se a busca trouxer uma conta ativa e nenhuma outra.
    const target = email.trim().toLowerCase();
    const withEmail = active.filter((u) => typeof u.emailAddress === 'string' && u.emailAddress);
    const found = withEmail.length ? withEmail.filter((u) => u.emailAddress.trim().toLowerCase() === target) : active;
    if (!found.length) throw new AccountLookupError(`Nenhuma conta ativa do Jira encontrada para ${user.name ?? ''} (${email}). Peça para a pessoa cadastrar o token do Jira em Minha conta.`.replace(' ()', ''));
    if (found.length > 1) throw new AccountLookupError(`Mais de uma conta ativa do Jira encontrada para ${email}; não dá para saber qual é a da pessoa. Peça para ela cadastrar o token do Jira em Minha conta.`);
    cache.set(user.id, found[0].accountId);
    return found[0].accountId;
  }

  return { resolve, forget: (userId) => cache.delete(userId) };
}
