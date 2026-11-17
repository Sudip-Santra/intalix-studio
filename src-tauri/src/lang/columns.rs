//! Which table column a `{{variable}}` is compared with, so a Multi-select filter can offer
//! that column's distinct values without any setup.
//!
//! Recognised shapes (the column may be qualified by an alias, table or schema):
//! `col IN ({{x}})`, `col IN {{x}}`, `col NOT IN ({{x}})`, `col = ANY({{x}})`, `col = {{x}}`,
//! `col <> {{x}}`.

use crate::lang::catalog::Catalog;
use crate::lang::lexer::{Kind, Lexed};
use crate::lang::scope::{relations_in_scope, statement_bounds};
use crate::pg::policy::quote_ident;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnRef {
    pub schema: String,
    pub table: String,
    pub column: String,
}

impl ColumnRef {
    /// `schema.table.column`, for display.
    pub fn label(&self) -> String {
        format!("{}.{}.{}", self.schema, self.table, self.column)
    }

    /// Read-only query for the column's distinct non-null values, sorted, identifiers quoted.
    /// At most `limit + 1` rows, so the caller can tell the list was cut.
    ///
    /// - `indexed`: a plain B-tree index leads with this column, so the values are read by
    ///   hopping through the index, one probe per distinct value (a "skip scan"). This stays
    ///   fast on tables of any size, where `SELECT DISTINCT` would read every row.
    /// - `search`: the query takes `$1`, an `ILIKE` pattern matched against the value as text.
    ///
    /// # Examples
    /// - not indexed, no search → `SELECT DISTINCT "c" FROM "s"."t" WHERE "c" IS NOT NULL ORDER BY 1 LIMIT 1001`
    /// - indexed → `WITH RECURSIVE v(x) AS (…) SELECT x FROM v WHERE x IS NOT NULL LIMIT 1001`
    pub fn values_sql(&self, indexed: bool, search: bool, limit: u32) -> String {
        let col = quote_ident(&self.column);
        let rel = format!("{}.{}", quote_ident(&self.schema), quote_ident(&self.table));
        let rows = u64::from(limit) + 1;
        if indexed {
            let filter = if search { " AND x::text ILIKE $1" } else { "" };
            format!(
                "WITH RECURSIVE v(x) AS (\
                 (SELECT {col} FROM {rel} WHERE {col} IS NOT NULL ORDER BY {col} LIMIT 1) \
                 UNION ALL \
                 SELECT (SELECT {col} FROM {rel} WHERE {col} > v.x ORDER BY {col} LIMIT 1) \
                 FROM v WHERE v.x IS NOT NULL) \
                 SELECT x FROM v WHERE x IS NOT NULL{filter} LIMIT {rows}"
            )
        } else {
            let filter = if search {
                format!(" AND {col}::text ILIKE $1")
            } else {
                String::new()
            };
            format!(
                "SELECT DISTINCT {col} FROM {rel} WHERE {col} IS NOT NULL{filter} ORDER BY 1 LIMIT {rows}"
            )
        }
    }
}

/// An `ILIKE` pattern that finds `text` anywhere, with `%`, `_` and `\` taken literally.
///
/// # Examples
/// - `ship` → `%ship%`
/// - `50%_off` → `%50\%\_off%` (backslash-escaped)
pub fn contains_pattern(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('%');
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

/// The column the first reference to `name` is compared with, resolved through the
/// statement's tables and aliases. `None` when the shape or the table isn't recognised.
pub fn compared_column(lexed: &Lexed, catalog: &Catalog, name: &str) -> Option<ColumnRef> {
    let tokens = lexed.significant();
    let at = tokens
        .iter()
        .position(|t| lexed.variable(t).is_some_and(|v| v.name == name))?;

    // Walk left over `(`, ANY/ALL/SOME, IN, NOT and the comparison operator.
    let mut j = at.checked_sub(1)?;
    if lexed.word(&tokens[j]).as_deref() == Some("in") {
        // `col IN {{x}}`, without parentheses.
        if j >= 1 && lexed.word(&tokens[j - 1]).as_deref() == Some("not") {
            j -= 1;
        }
    } else if tokens[j].kind == Kind::LParen {
        j = j.checked_sub(1)?;
        let w = lexed.word(&tokens[j]);
        if matches!(w.as_deref(), Some("any" | "all" | "some")) {
            j = j.checked_sub(1)?;
            if tokens[j].kind != Kind::Operator {
                return None;
            }
        } else if w.as_deref() == Some("in") {
            if j >= 1 && lexed.word(&tokens[j - 1]).as_deref() == Some("not") {
                j -= 1;
            }
        } else {
            return None;
        }
    } else if tokens[j].kind != Kind::Operator {
        return None;
    }
    let mut end = j.checked_sub(1)?;

    // The column: name, qualifier.name or schema.table.name.
    let mut parts = Vec::new();
    loop {
        let t = &tokens[end];
        if !matches!(t.kind, Kind::Word | Kind::QuotedIdent) {
            return None;
        }
        parts.insert(0, lexed.identifier(t)?);
        if end >= 2 && tokens[end - 1].kind == Kind::Dot && parts.len() < 3 {
            end -= 2;
        } else {
            break;
        }
    }

    let (start, stop) = statement_bounds(&tokens, tokens[at].start);
    let scope = relations_in_scope(lexed, &tokens[start..stop], catalog, tokens[at].start);
    let resolved = match parts.as_slice() {
        [column] => scope
            .iter()
            .find(|e| e.relation.is_some() && e.columns.iter().any(|c| &c.name == column))
            .and_then(|e| Some((e.schema.clone()?, e.relation.clone()?, column.clone()))),
        [qualifier, column] => scope
            .iter()
            .find(|e| &e.name == qualifier)
            .and_then(|e| Some((e.schema.clone()?, e.relation.clone()?, column.clone())))
            .or_else(|| {
                let rel = catalog.find_relation(None, qualifier)?;
                Some((rel.schema.clone(), rel.name.clone(), column.clone()))
            }),
        [schema, table, column] => Some((schema.clone(), table.clone(), column.clone())),
        _ => None,
    }?;
    let (schema, table, column) = resolved;
    // Only real columns of a catalog relation, never a CTE or expression.
    let rel = catalog.find_relation(Some(&schema), &table)?;
    rel.columns
        .iter()
        .any(|c| c.name == column)
        .then_some(ColumnRef {
            schema,
            table,
            column,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lang::catalog::{Column, RelKind, Relation};
    use crate::lang::lexer::lex;

    fn catalog() -> Catalog {
        let col = |n: &str| Column {
            name: n.into(),
            data_type: "text".into(),
        };
        Catalog {
            search_path: vec!["public".into()],
            schemas: vec!["public".into(), "sales".into()],
            relations: vec![
                Relation {
                    schema: "public".into(),
                    name: "customers".into(),
                    kind: RelKind::Table,
                    columns: vec![col("id"), col("code"), col("Grade")],
                },
                Relation {
                    schema: "sales".into(),
                    name: "orders".into(),
                    kind: RelKind::Table,
                    columns: vec![col("id"), col("status")],
                },
            ],
            routines: vec![],
        }
    }

    fn found(sql: &str, name: &str) -> Option<String> {
        compared_column(&lex(sql), &catalog(), name).map(|c| c.label())
    }

    #[test]
    fn finds_the_compared_column() {
        assert_eq!(
            found("SELECT * FROM customers WHERE code IN ({{code}})", "code").as_deref(),
            Some("public.customers.code")
        );
        assert_eq!(
            found(
                "SELECT * FROM sales.orders o WHERE o.status = ANY({{s}})",
                "s"
            )
            .as_deref(),
            Some("sales.orders.status")
        );
        assert_eq!(
            found(
                "SELECT * FROM sales.orders WHERE status NOT IN ({{s}})",
                "s"
            )
            .as_deref(),
            Some("sales.orders.status")
        );
        assert_eq!(
            found("SELECT * FROM customers p WHERE p.\"Grade\" = {{g}}", "g").as_deref(),
            Some("public.customers.Grade")
        );
        assert_eq!(
            found("SELECT * FROM sales.orders WHERE status IN {{s}}", "s").as_deref(),
            Some("sales.orders.status")
        );
        assert_eq!(
            found(
                "SELECT * FROM sales.orders o WHERE o.status NOT IN {{s}}",
                "s"
            )
            .as_deref(),
            Some("sales.orders.status")
        );
        assert_eq!(
            found(
                "SELECT * FROM customers p JOIN sales.orders o ON o.id = p.id WHERE status IN ({{s}})",
                "s"
            )
            .as_deref(),
            Some("sales.orders.status")
        );
    }

    #[test]
    fn gives_up_when_unsure() {
        assert!(
            found(
                "SELECT * FROM customers WHERE lower(code) IN ({{code}})",
                "code"
            )
            .is_none()
        );
        assert!(found("SELECT * FROM customers WHERE nope IN ({{code}})", "code").is_none());
        assert!(found("SELECT {{code}}", "code").is_none());
        assert!(
            found(
                "WITH c AS (SELECT 1 AS k) SELECT * FROM c WHERE k IN ({{x}})",
                "x"
            )
            .is_none()
        );
    }

    #[test]
    fn values_query_is_quoted() {
        let c = ColumnRef {
            schema: "public".into(),
            table: "Odd \"T\"".into(),
            column: "Grade".into(),
        };
        assert_eq!(
            c.values_sql(false, false, 1000),
            "SELECT DISTINCT \"Grade\" FROM \"public\".\"Odd \"\"T\"\"\" WHERE \"Grade\" IS NOT NULL ORDER BY 1 LIMIT 1001"
        );
        assert!(
            c.values_sql(false, true, 10)
                .contains("\"Grade\"::text ILIKE $1")
        );
        let skip = c.values_sql(true, true, 10);
        assert!(skip.starts_with("WITH RECURSIVE v(x) AS ("));
        assert!(skip.contains("WHERE \"Grade\" > v.x ORDER BY \"Grade\" LIMIT 1"));
        assert!(skip.ends_with("x::text ILIKE $1 LIMIT 11"));
        for indexed in [false, true] {
            for search in [false, true] {
                assert!(
                    crate::pg::policy::check_read_only(&c.values_sql(indexed, search, 5)).is_ok()
                );
            }
        }
    }

    #[test]
    fn search_patterns_are_literal() {
        assert_eq!(contains_pattern("ship"), "%ship%");
        assert_eq!(contains_pattern(r"50%_off\"), r"%50\%\_off\\%");
    }
}
