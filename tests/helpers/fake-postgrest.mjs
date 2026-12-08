/**
 * A tiny PostgREST look-alike over in-memory tables, for code that takes a
 * supabase-js client: it applies the filters the code asks for and nothing
 * else, so a missing filter shows up as a wrong answer. `visible(table, row)`
 * stands in for the database's row rules.
 */
export function fakeDb(tables, { visible = () => true, refuse = null } = {}) {
  const writes = [];

  function from(table) {
    let filters = [];
    let order = [];
    let limit = Infinity;
    let op = { kind: 'select' };

    const like = (pattern) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i');
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      is(c, v) { filters.push((r) => (r[c] ?? null) === v); return q; },
      not(c, operator, v) {
        if (operator !== 'is') throw new Error(`fake: not.${operator}`);
        filters.push((r) => (r[c] ?? null) !== v);
        return q;
      },
      gte(c, v) { filters.push((r) => r[c] >= v); return q; },
      lt(c, v) { filters.push((r) => r[c] < v); return q; },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q; },
      ilike(c, p) { const re = like(p); filters.push((r) => re.test(r[c] ?? '')); return q; },
      or(expr) {
        const parts = expr.split(',').map((p) => {
          const [c, operator, ...rest] = p.split('.');
          if (operator !== 'ilike') throw new Error(`fake: or ${operator}`);
          return [c, like(rest.join('.'))];
        });
        filters.push((r) => parts.some(([c, re]) => re.test(r[c] ?? '')));
        return q;
      },
      order(c, { ascending = true } = {}) { order.push([c, ascending]); return q; },
      limit(n) { limit = n; return q; },
      insert(row) { op = { kind: 'insert', row }; return q; },
      update(patch) { op = { kind: 'update', patch }; return q; },
      maybeSingle() { op = { ...op, single: true }; return q; },
      then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
    };

    function run() {
      if (refuse?.(table, op)) return { data: null, error: { message: 'refused by the database' } };
      const list = (tables[table] ??= []);
      if (op.kind === 'insert') {
        writes.push({ table, kind: 'insert', row: op.row });
        list.push({ ...op.row });
        return { data: null, error: null };
      }
      let rows = list.filter((r) => visible(table, r)).filter((r) => filters.every((f) => f(r)));
      if (op.kind === 'update') {
        for (const r of rows) Object.assign(r, op.patch);
        writes.push({ table, kind: 'update', patch: op.patch, ids: rows.map((r) => r.id) });
        return { data: null, error: null };
      }
      for (const [c, asc] of [...order].reverse()) {
        rows = [...rows].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] < b[c] ? -1 : 1)) * (asc ? 1 : -1));
      }
      rows = rows.slice(0, limit).map((r) => ({ ...r }));
      return { data: op.single ? rows[0] ?? null : rows, error: null };
    }
    return q;
  }

  return { from, writes };
}
