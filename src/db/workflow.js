// Mapa das transições de status vistas no Jira (tela "Mudar status"): por projeto e tipo de item.
export function createWorkflowRepo(db, now = () => Date.now()) {
  const ins = db.prepare(`INSERT INTO workflow_edges (project, type_id, from_status, to_status, seen_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project, type_id, from_status, to_status) DO UPDATE SET seen_at = excluded.seen_at`);
  const sel = db.prepare('SELECT from_status AS "from", to_status AS "to" FROM workflow_edges WHERE project = ? AND type_id = ?');
  return {
    record(project, typeId, from, tos) {
      for (const to of tos) if (from && to && from !== to) ins.run(project, String(typeId), from, to, now());
    },
    edges(project, typeId) { return sel.all(project, String(typeId)).map((r) => ({ from: r.from, to: r.to })); },
  };
}

// Mapa em memória (testes e mock).
export function createMemoryWorkflow() {
  const set = new Map();
  return {
    record(project, typeId, from, tos) {
      for (const to of tos) if (from && to && from !== to) set.set(`${project}|${typeId}|${from}|${to}`, { from, to });
    },
    edges(project, typeId) { return [...set.entries()].filter(([k]) => k.startsWith(`${project}|${typeId}|`)).map(([, v]) => v); },
  };
}
