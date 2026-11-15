//! Query Builder: turns the visual model (tables on a canvas, joins, chosen columns, filters,
//! sorting) into one PostgreSQL SELECT.
//!
//! Every name from the model is written as a quoted-when-needed identifier, and every filter
//! value is a `{{variable}}`, never text pasted into the SQL. So the output is always a single
//! SELECT whatever the model contains. The SQL then runs like any SQL Editor query (read-only
//! transaction, bound values).

use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::lang::docs::ident;
use crate::lang::variables::valid_name;

const MAX_TABLES: usize = 30;
const MAX_COLUMNS: usize = 300;
const MAX_CONDITIONS: usize = 200;
const MAX_DEPTH: usize = 4;
const MAX_NAME_CHARS: usize = 128;
/// A stored model is small; anything larger is not a builder model.
pub const MAX_MODEL_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BuilderModel {
    pub tables: Vec<Table>,
    pub joins: Vec<Join>,
    /// Output columns in order. Empty means every column.
    pub columns: Vec<OutputColumn>,
    pub filters: FilterGroup,
    pub sort: Vec<Sort>,
    pub distinct: bool,
    pub limit: Option<u32>,
}

/// A table placed on the canvas. The first one is the FROM table.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Table {
    pub id: String,
    pub schema: String,
    pub name: String,
    /// Name used in the SQL; differs from `name` when a table is on the canvas twice.
    pub alias: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinKind {
    #[default]
    Inner,
    Left,
    Right,
    Full,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Join {
    pub id: String,
    pub kind: JoinKind,
    /// Table ids.
    pub left: String,
    pub right: String,
    pub on: Vec<JoinOn>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JoinOn {
    pub left_column: String,
    pub right_column: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Aggregate {
    #[default]
    None,
    Count,
    CountDistinct,
    Sum,
    Avg,
    Min,
    Max,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutputColumn {
    pub id: String,
    /// Table id; `None` with `Count` is the number of rows.
    pub table: Option<String>,
    pub column: String,
    pub aggregate: Aggregate,
    /// Heading; empty for the default.
    pub alias: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Match {
    #[default]
    All,
    Any,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FilterGroup {
    #[serde(rename = "match")]
    pub matching: Match,
    pub items: Vec<FilterItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FilterItem {
    Condition(Condition),
    Group(FilterGroup),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    #[default]
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Contains,
    NotContains,
    StartsWith,
    EndsWith,
    In,
    NotIn,
    Between,
    IsNull,
    IsNotNull,
    IsTrue,
    IsFalse,
}

impl Op {
    fn needs_value(self) -> bool {
        !matches!(
            self,
            Self::IsNull | Self::IsNotNull | Self::IsTrue | Self::IsFalse
        )
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Condition {
    pub id: String,
    pub table: String,
    pub column: String,
    /// The column holds text (otherwise text matching casts it).
    pub text: bool,
    /// Filter on a total (`SUM(amount) > …`) instead of on each row.
    pub aggregate: Aggregate,
    pub op: Op,
    /// The `{{variable}}` holding the value; unused by operators without a value.
    pub variable: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Sort {
    /// An output column id; otherwise `table` and `column`.
    pub output: Option<String>,
    pub table: Option<String>,
    pub column: String,
    pub descending: bool,
}

/// Something that stops the SQL from being generated, tied to a part of the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub message: String,
    /// Id of the table, join, column or condition concerned.
    pub target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    /// Empty when there are no tables yet or a problem blocks the query.
    pub sql: String,
    pub problems: Vec<Problem>,
}

/// Checks a model before it is stored.
pub fn validate_model(value: &serde_json::Value) -> AppResult<()> {
    let text = value.to_string();
    if text.len() > MAX_MODEL_BYTES {
        return Err(AppError::invalid("This query design is too large to save."));
    }
    let model: BuilderModel = serde_json::from_value(value.clone())
        .map_err(|_| AppError::invalid("This query design can't be read."))?;
    check_size(&model).map_err(|p| AppError::invalid(p.message))
}

fn problem(message: impl Into<String>, target: Option<&str>) -> Problem {
    Problem {
        message: message.into(),
        target: target.map(str::to_owned),
    }
}

fn count_conditions(group: &FilterGroup, depth: usize) -> Result<usize, Problem> {
    if depth > MAX_DEPTH {
        return Err(problem("Filter groups are nested too deeply.", None));
    }
    let mut n = 0;
    for item in &group.items {
        n += match item {
            FilterItem::Condition(_) => 1,
            FilterItem::Group(g) => count_conditions(g, depth + 1)?,
        };
    }
    Ok(n)
}

fn check_size(model: &BuilderModel) -> Result<(), Problem> {
    if model.tables.len() > MAX_TABLES {
        return Err(problem(
            format!("A query can use up to {MAX_TABLES} tables."),
            None,
        ));
    }
    if model.columns.len() > MAX_COLUMNS || model.sort.len() > MAX_COLUMNS {
        return Err(problem(
            format!("A query can show up to {MAX_COLUMNS} columns."),
            None,
        ));
    }
    if model.joins.len() > MAX_TABLES * 4 {
        return Err(problem("There are too many joins.", None));
    }
    if count_conditions(&model.filters, 1)? > MAX_CONDITIONS {
        return Err(problem(
            format!("A query can have up to {MAX_CONDITIONS} filters."),
            None,
        ));
    }
    let too_long = |s: &str| s.chars().count() > MAX_NAME_CHARS;
    let names = model
        .tables
        .iter()
        .flat_map(|t| [&t.schema, &t.name, &t.alias])
        .chain(model.columns.iter().flat_map(|c| [&c.column, &c.alias]));
    for name in names {
        if too_long(name) || name.contains('\0') {
            return Err(problem("A name in this query is not valid.", None));
        }
    }
    Ok(())
}

struct Scope<'a> {
    /// Table id → SQL alias.
    aliases: HashMap<&'a str, String>,
    /// Columns are written `alias.column` (more than one table, or a renamed one).
    qualify: bool,
}

impl Scope<'_> {
    fn column(&self, table: &str, column: &str) -> Option<String> {
        let alias = self.aliases.get(table)?;
        if column.is_empty() {
            return None;
        }
        Some(if self.qualify {
            format!("{}.{}", ident(alias), ident(column))
        } else {
            ident(column)
        })
    }
}

fn aggregate_sql(aggregate: Aggregate, target: &str) -> String {
    match aggregate {
        Aggregate::None => target.to_owned(),
        Aggregate::Count => format!("COUNT({target})"),
        Aggregate::CountDistinct => format!("COUNT(DISTINCT {target})"),
        Aggregate::Sum => format!("SUM({target})"),
        Aggregate::Avg => format!("AVG({target})"),
        Aggregate::Min => format!("MIN({target})"),
        Aggregate::Max => format!("MAX({target})"),
    }
}

/// Default heading of a summarised column: `sum_amount`, `orders` (count of rows) …
fn aggregate_name(aggregate: Aggregate, column: &str) -> String {
    let prefix = match aggregate {
        Aggregate::None => return column.to_owned(),
        Aggregate::Count => "count",
        Aggregate::CountDistinct => "distinct",
        Aggregate::Sum => "sum",
        Aggregate::Avg => "avg",
        Aggregate::Min => "min",
        Aggregate::Max => "max",
    };
    if column.is_empty() {
        prefix.to_owned()
    } else {
        format!("{prefix}_{column}")
    }
}

struct Output {
    expr: String,
    /// The name PostgreSQL gives the column (alias or column name).
    name: String,
    aliased: bool,
    aggregated: bool,
}

/// The SQL for a model, or the problems that stop it.
pub fn generate(model: &BuilderModel) -> Generated {
    let mut problems = Vec::new();
    let sql = build(model, &mut problems).unwrap_or_default();
    Generated {
        sql: if problems.is_empty() {
            sql
        } else {
            String::new()
        },
        problems,
    }
}

fn build(model: &BuilderModel, problems: &mut Vec<Problem>) -> Option<String> {
    if let Err(p) = check_size(model) {
        problems.push(p);
        return None;
    }
    let base = model.tables.first()?;

    // Aliases.
    let mut aliases: HashMap<&str, String> = HashMap::new();
    let mut seen = BTreeSet::new();
    for t in &model.tables {
        if t.name.is_empty() || t.id.is_empty() {
            problems.push(problem("A table has no name.", Some(&t.id)));
            continue;
        }
        let alias = if t.alias.trim().is_empty() {
            t.name.clone()
        } else {
            t.alias.trim().to_owned()
        };
        if !seen.insert(alias.clone()) {
            problems.push(problem(
                format!("Two tables are both called {alias}. Rename one of them."),
                Some(&t.id),
            ));
        }
        if aliases.insert(t.id.as_str(), alias).is_some() {
            problems.push(problem("Two tables share an id.", Some(&t.id)));
        }
    }
    if !problems.is_empty() {
        return None;
    }
    let scope = Scope {
        qualify: model.tables.len() > 1 || aliases.get(base.id.as_str()) != Some(&base.name),
        aliases,
    };
    let table_sql = |t: &Table| -> String {
        let alias = &scope.aliases[t.id.as_str()];
        let name = if t.schema.is_empty() {
            ident(&t.name)
        } else {
            format!("{}.{}", ident(&t.schema), ident(&t.name))
        };
        if *alias == t.name {
            name
        } else {
            format!("{name} AS {}", ident(alias))
        }
    };

    // FROM and JOINs: walk outwards from the first table.
    let mut from = format!("FROM {}", table_sql(base));
    let mut included: BTreeSet<&str> = BTreeSet::from([base.id.as_str()]);
    let mut used = vec![false; model.joins.len()];
    let join_on = |j: &Join, problems: &mut Vec<Problem>| -> Option<String> {
        if j.on.is_empty() {
            problems.push(problem(
                "This join has no columns to match. Pick the columns that link the two tables.",
                Some(&j.id),
            ));
            return None;
        }
        let mut parts = Vec::new();
        for pair in &j.on {
            let l = scope.column(&j.left, &pair.left_column);
            let r = scope.column(&j.right, &pair.right_column);
            match (l, r) {
                (Some(l), Some(r)) => parts.push(format!("{l} = {r}")),
                _ => {
                    problems.push(problem(
                        "This join is missing a column on one side.",
                        Some(&j.id),
                    ));
                    return None;
                }
            }
        }
        Some(parts.join(" AND "))
    };
    for (i, j) in model.joins.iter().enumerate() {
        let known = scope.aliases.contains_key(j.left.as_str())
            && scope.aliases.contains_key(j.right.as_str());
        if !known || j.left == j.right {
            problems.push(problem("This join doesn't link two tables.", Some(&j.id)));
            used[i] = true;
        }
    }
    loop {
        let next = model.joins.iter().enumerate().find(|(i, j)| {
            !used[*i] && (included.contains(j.left.as_str()) != included.contains(j.right.as_str()))
        });
        let Some((i, j)) = next else { break };
        used[i] = true;
        let new_is_right = included.contains(j.left.as_str());
        let new_id = if new_is_right { &j.right } else { &j.left };
        // LEFT and RIGHT are written from the side already in the query.
        let kind = match (j.kind, new_is_right) {
            (JoinKind::Inner, _) => "INNER JOIN",
            (JoinKind::Full, _) => "FULL JOIN",
            (JoinKind::Left, true) | (JoinKind::Right, false) => "LEFT JOIN",
            (JoinKind::Right, true) | (JoinKind::Left, false) => "RIGHT JOIN",
        };
        let Some(table) = model.tables.iter().find(|t| &t.id == new_id) else {
            continue;
        };
        included.insert(new_id.as_str());
        let mut on: Vec<String> = join_on(j, problems).into_iter().collect();
        // Further links between tables already in the query tighten this join.
        for (k, extra) in model.joins.iter().enumerate() {
            if !used[k]
                && included.contains(extra.left.as_str())
                && included.contains(extra.right.as_str())
            {
                used[k] = true;
                on.extend(join_on(extra, problems));
            }
        }
        from.push_str(&format!(
            "\n{kind} {} ON {}",
            table_sql(table),
            on.join(" AND ")
        ));
    }
    for t in &model.tables {
        if !included.contains(t.id.as_str()) {
            problems.push(problem(
                format!(
                    "{} isn't joined to the other tables. Drag one of its columns onto the matching column of another table.",
                    scope.aliases[t.id.as_str()]
                ),
                Some(&t.id),
            ));
        }
    }

    // SELECT list.
    let mut outputs: Vec<Output> = Vec::new();
    let mut names: BTreeSet<String> = BTreeSet::new();
    for c in &model.columns {
        let (target, column_name) = match &c.table {
            Some(table) => match scope.column(table, &c.column) {
                Some(sql) => (sql, c.column.as_str()),
                None => {
                    problems.push(problem(
                        "A column refers to a table that is no longer in the query.",
                        Some(&c.id),
                    ));
                    continue;
                }
            },
            None if c.aggregate == Aggregate::Count => ("*".to_owned(), ""),
            None => {
                problems.push(problem("A column has no table.", Some(&c.id)));
                continue;
            }
        };
        let aggregated = c.aggregate != Aggregate::None;
        let expr = aggregate_sql(c.aggregate, &target);
        let alias = c.alias.trim();
        let mut name = if alias.is_empty() {
            aggregate_name(c.aggregate, column_name)
        } else {
            alias.to_owned()
        };
        let mut aliased = !alias.is_empty() || aggregated;
        // The same name twice (two `id` columns) would make the result ambiguous.
        if names.contains(&name) && alias.is_empty() {
            let prefix = c
                .table
                .as_deref()
                .and_then(|t| scope.aliases.get(t))
                .cloned()
                .unwrap_or_default();
            let wanted = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}_{name}")
            };
            name = wanted.clone();
            let mut n = 2;
            while names.contains(&name) {
                name = format!("{wanted}_{n}");
                n += 1;
            }
            aliased = true;
        } else if names.contains(&name) {
            problems.push(problem(
                format!("Two columns are both shown as {name}. Rename one of them."),
                Some(&c.id),
            ));
        }
        names.insert(name.clone());
        outputs.push(Output {
            expr,
            name,
            aliased,
            aggregated,
        });
    }
    let grouped = outputs.iter().any(|o| o.aggregated);

    // Filters: row filters go to WHERE, filters on totals to HAVING.
    let mut where_items = Vec::new();
    let mut having_items = Vec::new();
    for item in &model.filters.items {
        match item {
            FilterItem::Condition(c) if c.aggregate != Aggregate::None => {
                having_items.extend(condition_sql(c, &scope, problems));
            }
            FilterItem::Condition(c) => where_items.extend(condition_sql(c, &scope, problems)),
            FilterItem::Group(g) => where_items.extend(group_sql(g, &scope, problems, 2)),
        }
    }
    let any = model.filters.matching == Match::Any;
    if any && !where_items.is_empty() && !having_items.is_empty() {
        problems.push(problem(
            "Filters on totals can't be mixed with row filters under \"Match any\". Use \"Match all\", or put the row filters in a group.",
            None,
        ));
    }
    let joiner = if any { "\n   OR " } else { "\n  AND " };

    // ORDER BY.
    let mut order = Vec::new();
    for s in &model.sort {
        let target = match &s.output {
            Some(id) => model
                .columns
                .iter()
                .position(|c| &c.id == id)
                .and_then(|i| outputs.get(i))
                .map(|o| {
                    if o.aliased {
                        ident(&o.name)
                    } else {
                        o.expr.clone()
                    }
                }),
            None => s.table.as_deref().and_then(|t| scope.column(t, &s.column)),
        };
        match target {
            Some(t) => order.push(if s.descending { format!("{t} DESC") } else { t }),
            None => problems.push(problem(
                "A sort refers to a column that is no longer in the query.",
                None,
            )),
        }
    }

    if !problems.is_empty() {
        return None;
    }

    let mut sql = String::from(if model.distinct {
        "SELECT DISTINCT"
    } else {
        "SELECT"
    });
    if outputs.is_empty() {
        sql.push_str(" *");
    } else {
        let list: Vec<String> = outputs
            .iter()
            .map(|o| {
                if o.aliased {
                    format!("  {} AS {}", o.expr, ident(&o.name))
                } else {
                    format!("  {}", o.expr)
                }
            })
            .collect();
        sql.push('\n');
        sql.push_str(&list.join(",\n"));
    }
    sql.push('\n');
    sql.push_str(&from);
    if !where_items.is_empty() {
        sql.push_str("\nWHERE ");
        sql.push_str(&where_items.join(joiner));
    }
    if grouped {
        let mut keys: Vec<&str> = Vec::new();
        for o in outputs.iter().filter(|o| !o.aggregated) {
            if !keys.contains(&o.expr.as_str()) {
                keys.push(&o.expr);
            }
        }
        if !keys.is_empty() {
            sql.push_str("\nGROUP BY ");
            sql.push_str(&keys.join(", "));
        }
    }
    if !having_items.is_empty() {
        sql.push_str("\nHAVING ");
        sql.push_str(&having_items.join(joiner));
    }
    if !order.is_empty() {
        sql.push_str("\nORDER BY ");
        sql.push_str(&order.join(", "));
    }
    if let Some(limit) = model.limit {
        sql.push_str(&format!("\nLIMIT {limit}"));
    }
    Some(sql)
}

fn group_sql(
    group: &FilterGroup,
    scope: &Scope<'_>,
    problems: &mut Vec<Problem>,
    depth: usize,
) -> Option<String> {
    let mut parts = Vec::new();
    for item in &group.items {
        match item {
            FilterItem::Condition(c) => {
                if c.aggregate != Aggregate::None {
                    problems.push(problem(
                        "A filter on a total can't be inside a group. Move it out of the group.",
                        Some(&c.id),
                    ));
                    continue;
                }
                parts.extend(condition_sql(c, scope, problems));
            }
            FilterItem::Group(g) if depth < MAX_DEPTH => {
                parts.extend(group_sql(g, scope, problems, depth + 1));
            }
            FilterItem::Group(_) => {}
        }
    }
    match parts.len() {
        0 => None,
        1 => parts.pop(),
        _ => Some(format!(
            "({})",
            parts.join(if group.matching == Match::Any {
                " OR "
            } else {
                " AND "
            })
        )),
    }
}

fn condition_sql(c: &Condition, scope: &Scope<'_>, problems: &mut Vec<Problem>) -> Option<String> {
    let Some(column) = scope.column(&c.table, &c.column) else {
        problems.push(problem("Choose a column for this filter.", Some(&c.id)));
        return None;
    };
    let target = aggregate_sql(c.aggregate, &column);
    if c.op.needs_value() && !valid_name(&c.variable) {
        problems.push(problem("This filter has no value yet.", Some(&c.id)));
        return None;
    }
    let v = format!("{{{{{}}}}}", c.variable);
    // Text matching works on any column by comparing its text form.
    let as_text = if c.text && c.aggregate == Aggregate::None {
        target.clone()
    } else {
        format!("{target}::text")
    };
    Some(match c.op {
        Op::Eq => format!("{target} = {v}"),
        Op::Ne => format!("{target} <> {v}"),
        Op::Lt => format!("{target} < {v}"),
        Op::Le => format!("{target} <= {v}"),
        Op::Gt => format!("{target} > {v}"),
        Op::Ge => format!("{target} >= {v}"),
        Op::Contains => format!("{as_text} ILIKE '%' || {v} || '%'"),
        Op::NotContains => format!("{as_text} NOT ILIKE '%' || {v} || '%'"),
        Op::StartsWith => format!("{as_text} ILIKE {v} || '%'"),
        Op::EndsWith => format!("{as_text} ILIKE '%' || {v}"),
        Op::In => format!("{target} IN ({v})"),
        Op::NotIn => format!("{target} NOT IN ({v})"),
        Op::Between => format!(
            "{target} BETWEEN {{{{{0}.from}}}} AND {{{{{0}.to}}}}",
            c.variable
        ),
        Op::IsNull => format!("{target} IS NULL"),
        Op::IsNotNull => format!("{target} IS NOT NULL"),
        Op::IsTrue => format!("{target} IS TRUE"),
        Op::IsFalse => format!("{target} IS FALSE"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lang::analyze::{Severity, VariableMode, analyze};
    use serde_json::json;

    fn model(value: serde_json::Value) -> BuilderModel {
        serde_json::from_value(value).unwrap()
    }

    fn sql(value: serde_json::Value) -> String {
        let g = generate(&model(value));
        assert_eq!(g.problems, vec![], "{}", g.sql);
        // The language service must find nothing wrong with what we generate.
        let errors: Vec<_> = analyze(&g.sql, VariableMode::NotAvailable)
            .diagnostics
            .into_iter()
            .filter(|d| d.severity == Severity::Error && !d.message.contains("ariable"))
            .collect();
        assert!(errors.is_empty(), "{errors:?}\n{}", g.sql);
        g.sql
    }

    fn orders() -> serde_json::Value {
        json!({"id": "t1", "schema": "sales", "name": "orders", "alias": "orders"})
    }
    fn customers() -> serde_json::Value {
        json!({"id": "t2", "schema": "sales", "name": "customers", "alias": "customers"})
    }
    fn link() -> serde_json::Value {
        json!({"id": "j1", "kind": "inner", "left": "t1", "right": "t2",
               "on": [{"leftColumn": "customer_id", "rightColumn": "id"}]})
    }

    #[test]
    fn nothing_without_tables() {
        let g = generate(&BuilderModel::default());
        assert_eq!(g.sql, "");
        assert!(g.problems.is_empty());
    }

    #[test]
    fn one_table_all_columns() {
        assert_eq!(
            sql(json!({"tables": [orders()]})),
            "SELECT *\nFROM sales.orders"
        );
    }

    #[test]
    fn chosen_columns_sort_and_limit() {
        let s = sql(json!({
            "tables": [orders()],
            "columns": [
                {"id": "c1", "table": "t1", "column": "id"},
                {"id": "c2", "table": "t1", "column": "amount", "alias": "Order Value"},
            ],
            "sort": [{"output": "c2", "descending": true}, {"table": "t1", "column": "id"}],
            "distinct": true,
            "limit": 50,
        }));
        assert_eq!(
            s,
            "SELECT DISTINCT\n  id,\n  amount AS \"Order Value\"\nFROM sales.orders\nORDER BY \"Order Value\" DESC, id\nLIMIT 50"
        );
    }

    #[test]
    fn joins_qualify_columns_and_rename_duplicates() {
        let s = sql(json!({
            "tables": [orders(), customers()],
            "joins": [link()],
            "columns": [
                {"id": "c1", "table": "t1", "column": "id"},
                {"id": "c2", "table": "t2", "column": "id"},
                {"id": "c3", "table": "t2", "column": "name"},
            ],
        }));
        assert_eq!(
            s,
            "SELECT\n  orders.id,\n  customers.id AS customers_id,\n  customers.name\nFROM sales.orders\nINNER JOIN sales.customers ON orders.customer_id = customers.id"
        );
    }

    #[test]
    fn join_direction_follows_the_walk() {
        // The join is stored customers → orders, but orders is the FROM table, so
        // "all rows of customers" becomes a RIGHT JOIN.
        let s = sql(json!({
            "tables": [orders(), customers()],
            "joins": [{"id": "j1", "kind": "left", "left": "t2", "right": "t1",
                       "on": [{"leftColumn": "id", "rightColumn": "customer_id"}]}],
        }));
        assert!(
            s.contains("RIGHT JOIN sales.customers ON customers.id = orders.customer_id"),
            "{s}"
        );
        let s = sql(json!({
            "tables": [orders(), customers()],
            "joins": [{"id": "j1", "kind": "left", "left": "t1", "right": "t2",
                       "on": [{"leftColumn": "customer_id", "rightColumn": "id"},
                              {"leftColumn": "region", "rightColumn": "region"}]}],
        }));
        assert!(
            s.contains("LEFT JOIN sales.customers ON orders.customer_id = customers.id AND orders.region = customers.region"),
            "{s}"
        );
    }

    #[test]
    fn same_table_twice_uses_aliases() {
        let s = sql(json!({
            "tables": [
                {"id": "t1", "schema": "hr", "name": "employees", "alias": "employees"},
                {"id": "t2", "schema": "hr", "name": "employees", "alias": "manager"},
            ],
            "joins": [{"id": "j", "kind": "left", "left": "t1", "right": "t2",
                       "on": [{"leftColumn": "manager_id", "rightColumn": "id"}]}],
            "columns": [
                {"id": "a", "table": "t1", "column": "name"},
                {"id": "b", "table": "t2", "column": "name", "alias": "manager_name"},
            ],
        }));
        assert_eq!(
            s,
            "SELECT\n  employees.name,\n  manager.name AS manager_name\nFROM hr.employees\nLEFT JOIN hr.employees AS manager ON employees.manager_id = manager.id"
        );
    }

    #[test]
    fn totals_group_by_the_other_columns() {
        let s = sql(json!({
            "tables": [orders(), customers()],
            "joins": [link()],
            "columns": [
                {"id": "c1", "table": "t2", "column": "region"},
                {"id": "c2", "table": null, "column": "", "aggregate": "count"},
                {"id": "c3", "table": "t1", "column": "amount", "aggregate": "sum"},
                {"id": "c4", "table": "t1", "column": "customer_id", "aggregate": "count_distinct", "alias": "customers"},
            ],
            "filters": {"match": "all", "items": [
                {"type": "condition", "id": "f1", "table": "t1", "column": "status", "text": true, "op": "in", "variable": "status"},
                {"type": "condition", "id": "f2", "table": "t1", "column": "amount", "aggregate": "sum", "op": "ge", "variable": "min_total"},
            ]},
            "sort": [{"output": "c3", "descending": true}],
        }));
        assert_eq!(
            s,
            "SELECT\n  customers.region,\n  COUNT(*) AS count,\n  SUM(orders.amount) AS sum_amount,\n  COUNT(DISTINCT orders.customer_id) AS customers\nFROM sales.orders\nINNER JOIN sales.customers ON orders.customer_id = customers.id\nWHERE orders.status IN ({{status}})\nGROUP BY customers.region\nHAVING SUM(orders.amount) >= {{min_total}}\nORDER BY sum_amount DESC"
        );
    }

    #[test]
    fn filters_with_groups_and_every_operator() {
        let cond = |id: &str, column: &str, op: &str, text: bool| json!({"type": "condition", "id": id, "table": "t1", "column": column, "text": text, "op": op, "variable": id});
        let s = sql(json!({
            "tables": [orders()],
            "filters": {"match": "all", "items": [
                cond("a", "order_date", "between", false),
                {"type": "group", "match": "any", "items": [
                    cond("b", "city", "contains", true),
                    cond("c", "id", "starts_with", false),
                    cond("d", "note", "is_null", true),
                ]},
                cond("e", "paid", "is_true", false),
                {"type": "group", "match": "all", "items": []},
            ]},
        }));
        assert_eq!(
            s,
            "SELECT *\nFROM sales.orders\nWHERE order_date BETWEEN {{a.from}} AND {{a.to}}\n  AND (city ILIKE '%' || {{b}} || '%' OR id::text ILIKE {{c}} || '%' OR note IS NULL)\n  AND paid IS TRUE"
        );
    }

    #[test]
    fn names_are_quoted_not_trusted() {
        let s = sql(json!({
            "tables": [{"id": "t1", "schema": "Sales Data", "name": "order", "alias": "order"}],
            "columns": [{"id": "c", "table": "t1", "column": "x\"; DROP TABLE users; --", "alias": "select"}],
        }));
        assert_eq!(
            s,
            "SELECT\n  \"x\"\"; DROP TABLE users; --\" AS \"select\"\nFROM \"Sales Data\".\"order\""
        );
        // A value can only ever be a variable with a plain name.
        let g = generate(&model(json!({
            "tables": [orders()],
            "filters": {"items": [{"type": "condition", "id": "f", "table": "t1", "column": "id",
                                   "op": "eq", "variable": "x}} OR 1=1 --"}]},
        })));
        assert_eq!(g.sql, "");
        assert_eq!(g.problems[0].target.as_deref(), Some("f"));
    }

    #[test]
    fn reports_what_blocks_the_query() {
        // A table that isn't joined.
        let g = generate(&model(json!({"tables": [orders(), customers()]})));
        assert_eq!(g.sql, "");
        assert_eq!(g.problems.len(), 1);
        assert_eq!(g.problems[0].target.as_deref(), Some("t2"));
        assert!(g.problems[0].message.starts_with("customers isn't joined"));

        // A join without columns, and two tables with one name.
        let g = generate(&model(json!({
            "tables": [orders(), customers()],
            "joins": [{"id": "j1", "kind": "inner", "left": "t1", "right": "t2", "on": []}],
        })));
        assert_eq!(g.problems[0].target.as_deref(), Some("j1"));
        let g = generate(&model(json!({
            "tables": [orders(), {"id": "t2", "schema": "sales", "name": "orders", "alias": "orders"}],
        })));
        assert!(g.problems[0].message.contains("both called orders"));

        // Totals mixed with row filters under "any".
        let g = generate(&model(json!({
            "tables": [orders()],
            "columns": [{"id": "c", "table": "t1", "column": "amount", "aggregate": "sum"}],
            "filters": {"match": "any", "items": [
                {"type": "condition", "id": "f1", "table": "t1", "column": "status", "op": "eq", "variable": "s"},
                {"type": "condition", "id": "f2", "table": "t1", "column": "amount", "aggregate": "sum", "op": "gt", "variable": "m"},
            ]},
        })));
        assert_eq!(g.problems.len(), 1);
    }

    #[test]
    fn extra_links_between_joined_tables_tighten_the_join() {
        let s = sql(json!({
            "tables": [orders(), customers(), {"id": "t3", "schema": "sales", "name": "regions", "alias": "regions"}],
            "joins": [
                link(),
                {"id": "j2", "kind": "inner", "left": "t2", "right": "t3", "on": [{"leftColumn": "region_id", "rightColumn": "id"}]},
                {"id": "j3", "kind": "inner", "left": "t1", "right": "t3", "on": [{"leftColumn": "region_id", "rightColumn": "id"}]},
            ],
        }));
        assert!(
            s.ends_with("INNER JOIN sales.regions ON customers.region_id = regions.id AND orders.region_id = regions.id"),
            "{s}"
        );
    }

    #[test]
    fn stored_models_are_checked() {
        assert!(validate_model(&json!({"tables": [orders()]})).is_ok());
        assert!(validate_model(&json!({"tables": "nope"})).is_err());
        let many: Vec<_> = (0..40).map(|_| orders()).collect();
        assert!(validate_model(&json!({"tables": many})).is_err());
    }
}
