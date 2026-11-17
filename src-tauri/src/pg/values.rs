//! Distinct values of a table column, for Multi-select filters, fast on large tables.
//!
//! When a plain B-tree index leads with the column, the values are read with an index skip
//! scan (one probe per distinct value), so a status column on a billion-row table answers in
//! milliseconds. Otherwise `SELECT DISTINCT` runs, bounded by the connection's query timeout.
//! Everything runs in a READ ONLY transaction and can be cancelled like any query.

use crate::error::{AppError, AppResult};
use crate::jobs::Jobs;
use crate::lang::columns::{ColumnRef, contains_pattern};
use crate::model::QueryResultSet;
use crate::pg::connect::PoolHandle;
use crate::pg::errors::{Phase, map_pg_error};
use crate::pg::policy::check_read_only;
use crate::pg::query::{begin_read_only, fetch, on_server};

/// Longest search text accepted; longer input is cut (it would match nothing useful anyway).
const MAX_SEARCH_CHARS: usize = 200;

/// Whether a valid, non-partial B-tree index has `column` as its first key, with the
/// column's own collation and the type's default operator class: exactly the index a sorted
/// `column > x ORDER BY column LIMIT 1` probe can use.
const INDEX_LEADS_WITH: &str = "SELECT EXISTS (\
    SELECT 1 FROM pg_catalog.pg_index i \
    JOIN pg_catalog.pg_class t ON t.oid = i.indrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace \
    JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0] \
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid \
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam \
    JOIN pg_catalog.pg_opclass oc ON oc.oid = i.indclass[0] \
    WHERE n.nspname = $1 AND t.relname = $2 AND a.attname = $3 \
      AND am.amname = 'btree' AND i.indisvalid AND i.indpred IS NULL \
      AND i.indcollation[0] = a.attcollation AND oc.opcdefault)";

/// Up to `limit` distinct non-null values of `column`, sorted; with `search`, only values
/// containing it (case-insensitive). `Ok(Err(_))` is a failure to show, `Err` a cancel.
pub async fn distinct_values(
    handle: &PoolHandle,
    jobs: &Jobs,
    request_id: &str,
    column: &ColumnRef,
    search: Option<&str>,
    limit: u32,
) -> AppResult<Result<QueryResultSet, AppError>> {
    let pattern = search
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| contains_pattern(&s.chars().take(MAX_SEARCH_CHARS).collect::<String>()));
    let timeout_secs = handle.query_timeout_secs;
    on_server(handle, jobs, request_id, async |client| {
        let pg = |e: tokio_postgres::Error| map_pg_error(&e, Phase::Query);
        let tx = begin_read_only(client, timeout_secs).await?;
        let indexed: bool = tx
            .query_one(
                INDEX_LEADS_WITH,
                &[&column.schema, &column.table, &column.column],
            )
            .await
            .map_err(pg)?
            .get(0);
        let sql = column.values_sql(indexed, pattern.is_some(), limit);
        // Built from quoted identifiers only, but checked like any query all the same.
        check_read_only(&sql)?;
        let statement = tx.prepare(&sql).await.map_err(pg)?;
        let result = match &pattern {
            Some(p) => fetch(&tx, &statement, &[p], limit).await?,
            None => fetch(&tx, &statement, &[], limit).await?,
        };
        if let Err(error) = tx.rollback().await {
            tracing::debug!(%error, "rollback after column values failed");
        }
        Ok(result)
    })
    .await
}
