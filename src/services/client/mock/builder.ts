/**
 * DEVELOPMENT-ONLY: Query Builder SQL for browser previews.
 *
 * A compact port of src-tauri/src/builder.rs, which is the real, tested generator. It covers
 * the same model but quotes names with a simpler rule (no reserved-word list).
 */
import type {
  BuilderAggregate,
  BuilderCondition,
  BuilderFilterItem,
  BuilderGroup,
  BuilderJoin,
  BuilderModel,
  BuilderSql,
} from "../types";

const ident = (name: string) => (/^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

const AGG: Record<BuilderAggregate, [string, string]> = {
  none: ["", ""],
  count: ["COUNT(", "count"],
  count_distinct: ["COUNT(DISTINCT ", "distinct"],
  sum: ["SUM(", "sum"],
  avg: ["AVG(", "avg"],
  min: ["MIN(", "min"],
  max: ["MAX(", "max"],
};
const agg = (a: BuilderAggregate, target: string) => (a === "none" ? target : `${AGG[a][0]}${target})`);

export function mockBuilderSql(model: BuilderModel): BuilderSql {
  const problems: BuilderSql["problems"] = [];
  const fail = (message: string, target: string | null = null) => void problems.push({ message, target });
  const base = model.tables[0];
  if (!base) return { sql: "", problems };

  const aliases = new Map<string, string>();
  for (const t of model.tables) {
    const alias = t.alias.trim() || t.name;
    if ([...aliases.values()].includes(alias)) fail(`Two tables are both called ${alias}. Rename one of them.`, t.id);
    aliases.set(t.id, alias);
  }
  if (problems.length) return { sql: "", problems };

  const qualify = model.tables.length > 1 || aliases.get(base.id) !== base.name;
  const column = (table: string, name: string): string | null => {
    const alias = aliases.get(table);
    if (!alias || !name) return null;
    return qualify ? `${ident(alias)}.${ident(name)}` : ident(name);
  };
  const tableSql = (id: string) => {
    const t = model.tables.find((x) => x.id === id)!;
    const name = t.schema ? `${ident(t.schema)}.${ident(t.name)}` : ident(t.name);
    const alias = aliases.get(id)!;
    return alias === t.name ? name : `${name} AS ${ident(alias)}`;
  };
  const joinOn = (j: BuilderJoin): string[] => {
    if (j.on.length === 0) {
      fail("This join has no columns to match. Pick the columns that link the two tables.", j.id);
      return [];
    }
    return j.on.flatMap((pair) => {
      const l = column(j.left, pair.leftColumn);
      const r = column(j.right, pair.rightColumn);
      if (l && r) return [`${l} = ${r}`];
      fail("This join is missing a column on one side.", j.id);
      return [];
    });
  };

  let from = `FROM ${tableSql(base.id)}`;
  const included = new Set([base.id]);
  const used = new Set<string>();
  for (;;) {
    const j = model.joins.find((x) => !used.has(x.id) && included.has(x.left) !== included.has(x.right));
    if (!j) break;
    used.add(j.id);
    const newIsRight = included.has(j.left);
    const id = newIsRight ? j.right : j.left;
    if (!aliases.has(id)) continue;
    const kind =
      j.kind === "inner"
        ? "INNER JOIN"
        : j.kind === "full"
          ? "FULL JOIN"
          : (j.kind === "left") === newIsRight
            ? "LEFT JOIN"
            : "RIGHT JOIN";
    included.add(id);
    const on = joinOn(j);
    for (const extra of model.joins) {
      if (!used.has(extra.id) && included.has(extra.left) && included.has(extra.right)) {
        used.add(extra.id);
        on.push(...joinOn(extra));
      }
    }
    from += `\n${kind} ${tableSql(id)} ON ${on.join(" AND ")}`;
  }
  for (const t of model.tables) {
    if (!included.has(t.id))
      fail(
        `${aliases.get(t.id)} isn't joined to the other tables. Drag one of its columns onto the matching column of another table.`,
        t.id,
      );
  }

  const names = new Set<string>();
  const outputs = model.columns.flatMap((c) => {
    const target = c.table ? column(c.table, c.column) : c.aggregate === "count" ? "*" : null;
    if (!target) {
      fail("A column refers to a table that is no longer in the query.", c.id);
      return [];
    }
    const aggregated = c.aggregate !== "none";
    const plain = c.table ? c.column : "";
    let name = c.alias.trim() || (aggregated ? [AGG[c.aggregate][1], plain].filter(Boolean).join("_") : plain);
    let aliased = Boolean(c.alias.trim()) || aggregated;
    if (names.has(name) && !c.alias.trim()) {
      const wanted = `${(c.table && aliases.get(c.table)) || "col"}_${name}`;
      name = wanted;
      for (let n = 2; names.has(name); n++) name = `${wanted}_${n}`;
      aliased = true;
    } else if (names.has(name)) fail(`Two columns are both shown as ${name}. Rename one of them.`, c.id);
    names.add(name);
    return [{ id: c.id, expr: agg(c.aggregate, target), name, aliased, aggregated }];
  });

  const condition = (c: BuilderCondition): string[] => {
    const col = column(c.table, c.column);
    if (!col) {
      fail("Choose a column for this filter.", c.id);
      return [];
    }
    const target = agg(c.aggregate, col);
    const valued = !["is_null", "is_not_null", "is_true", "is_false"].includes(c.op);
    if (valued && !/^[a-z_][a-z0-9_]{0,62}$/.test(c.variable)) {
      fail("This filter has no value yet.", c.id);
      return [];
    }
    const v = `{{${c.variable}}}`;
    const text = c.text && c.aggregate === "none" ? target : `${target}::text`;
    const sql: Record<BuilderCondition["op"], string> = {
      eq: `${target} = ${v}`,
      ne: `${target} <> ${v}`,
      lt: `${target} < ${v}`,
      le: `${target} <= ${v}`,
      gt: `${target} > ${v}`,
      ge: `${target} >= ${v}`,
      contains: `${text} ILIKE '%' || ${v} || '%'`,
      not_contains: `${text} NOT ILIKE '%' || ${v} || '%'`,
      starts_with: `${text} ILIKE ${v} || '%'`,
      ends_with: `${text} ILIKE '%' || ${v}`,
      in: `${target} IN (${v})`,
      not_in: `${target} NOT IN (${v})`,
      between: `${target} BETWEEN {{${c.variable}.from}} AND {{${c.variable}.to}}`,
      is_null: `${target} IS NULL`,
      is_not_null: `${target} IS NOT NULL`,
      is_true: `${target} IS TRUE`,
      is_false: `${target} IS FALSE`,
    };
    return [sql[c.op]];
  };
  const group = (g: BuilderGroup): string[] => {
    const parts = g.items.flatMap((item: BuilderFilterItem) => (item.type === "group" ? group(item) : condition(item)));
    if (parts.length <= 1) return parts;
    return [`(${parts.join(g.match === "any" ? " OR " : " AND ")})`];
  };
  const where: string[] = [];
  const having: string[] = [];
  for (const item of model.filters.items) {
    if (item.type === "group") where.push(...group(item));
    else (item.aggregate === "none" ? where : having).push(...condition(item));
  }
  const any = model.filters.match === "any";
  if (any && where.length && having.length)
    fail('Filters on totals can\'t be mixed with row filters under "Match any". Use "Match all".');
  const joiner = any ? "\n   OR " : "\n  AND ";

  const order = model.sort.flatMap((s) => {
    const out = s.output ? outputs.find((o) => o.id === s.output) : undefined;
    const target = out ? (out.aliased ? ident(out.name) : out.expr) : s.table ? column(s.table, s.column) : null;
    if (!target) {
      fail("A sort refers to a column that is no longer in the query.");
      return [];
    }
    return [s.descending ? `${target} DESC` : target];
  });

  if (problems.length) return { sql: "", problems };

  let sql = model.distinct ? "SELECT DISTINCT" : "SELECT";
  sql += outputs.length
    ? `\n${outputs.map((o) => (o.aliased ? `  ${o.expr} AS ${ident(o.name)}` : `  ${o.expr}`)).join(",\n")}`
    : " *";
  sql += `\n${from}`;
  if (where.length) sql += `\nWHERE ${where.join(joiner)}`;
  if (outputs.some((o) => o.aggregated)) {
    const keys = [...new Set(outputs.filter((o) => !o.aggregated).map((o) => o.expr))];
    if (keys.length) sql += `\nGROUP BY ${keys.join(", ")}`;
  }
  if (having.length) sql += `\nHAVING ${having.join(joiner)}`;
  if (order.length) sql += `\nORDER BY ${order.join(", ")}`;
  if (model.limit != null) sql += `\nLIMIT ${model.limit}`;
  return { sql, problems };
}
