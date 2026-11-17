//! Local application data in SQLite (`intalix.db` in the app data folder).
//!
//! Schema changes are versioned migrations in `src-tauri/migrations`, applied at startup.
//! WAL journaling keeps the file consistent if the app is killed mid-write.

use std::path::Path;
use std::str::FromStr;

use sqlx::Row;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous,
};

use crate::error::{AppError, AppResult};
use crate::model::{
    ConnectionDraft, ConnectionProfile, Environment, SshAuthMethod, SshProfile, SslMode,
};
use crate::report::history::{HistoryFile, LIST_LIMIT, ReportRun};
use crate::saved_queries::{SavedQuery, SavedQueryDraft};
use crate::templates::{ReportTemplate, SCHEMA_VERSION};

#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
}

pub fn now_iso() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

impl Store {
    pub async fn open(path: &Path) -> AppResult<Self> {
        let url = format!("sqlite://{}", path.display());
        let options = SqliteConnectOptions::from_str(&url)
            .map_err(|e| AppError::internal("opening local database", e))?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .map_err(|e| AppError::internal("upgrading local database", e))?;
        Ok(Self { pool })
    }

    #[cfg(test)]
    pub async fn in_memory() -> AppResult<Self> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .map_err(|e| AppError::internal("opening test database", e))?;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .map_err(|e| AppError::internal("migrating test database", e))?;
        Ok(Self { pool })
    }

    pub async fn list_profiles(&self) -> AppResult<Vec<ConnectionProfile>> {
        let rows = sqlx::query(
            "SELECT * FROM connection_profiles ORDER BY last_connected_at IS NULL, last_connected_at DESC, created_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(row_to_profile).collect()
    }

    pub async fn get_profile(&self, id: &str) -> AppResult<ConnectionProfile> {
        let row = sqlx::query("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("This connection no longer exists."))?;
        row_to_profile(&row)
    }

    /// Inserts or updates a profile and marks it as just connected.
    pub async fn upsert_profile(
        &self,
        id: &str,
        d: &ConnectionDraft,
        has_stored_password: bool,
        has_stored_ssh_secret: bool,
    ) -> AppResult<ConnectionProfile> {
        let now = now_iso();
        sqlx::query(
            "INSERT INTO connection_profiles (id, name, environment, host, port, database_name, username, ssl_mode, \
                 ca_cert_path, connect_timeout_secs, query_timeout_secs, max_connections, application_name, \
                 has_stored_password, ssh_enabled, ssh_host, ssh_port, ssh_username, ssh_auth, ssh_key_path, \
                 has_stored_ssh_secret, created_at, updated_at, last_connected_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, environment = excluded.environment, \
                 host = excluded.host, port = excluded.port, database_name = excluded.database_name, \
                 username = excluded.username, ssl_mode = excluded.ssl_mode, ca_cert_path = excluded.ca_cert_path, \
                 connect_timeout_secs = excluded.connect_timeout_secs, query_timeout_secs = excluded.query_timeout_secs, \
                 max_connections = excluded.max_connections, application_name = excluded.application_name, \
                 has_stored_password = excluded.has_stored_password, ssh_enabled = excluded.ssh_enabled, \
                 ssh_host = excluded.ssh_host, ssh_port = excluded.ssh_port, ssh_username = excluded.ssh_username, \
                 ssh_auth = excluded.ssh_auth, ssh_key_path = excluded.ssh_key_path, \
                 has_stored_ssh_secret = excluded.has_stored_ssh_secret, updated_at = excluded.updated_at, \
                 last_connected_at = excluded.last_connected_at",
        )
        .bind(id)
        .bind(&d.name)
        .bind(d.environment.as_str())
        .bind(&d.host)
        .bind(i64::from(d.port))
        .bind(&d.database)
        .bind(&d.username)
        .bind(d.ssl_mode.as_str())
        .bind(&d.ca_cert_path)
        .bind(i64::from(d.connect_timeout_secs))
        .bind(i64::from(d.query_timeout_secs))
        .bind(i64::from(d.max_connections))
        .bind(&d.application_name)
        .bind(has_stored_password)
        .bind(d.ssh.enabled)
        .bind(&d.ssh.host)
        .bind(i64::from(d.ssh.port))
        .bind(&d.ssh.username)
        .bind(d.ssh.auth.as_str())
        .bind(&d.ssh.key_path)
        .bind(has_stored_ssh_secret)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .execute(&self.pool)
        .await?;
        self.get_profile(id).await
    }

    /// The SSH server key the user trusted for `host:port`, in OpenSSH format.
    pub async fn ssh_host_key(&self, host: &str, port: u16) -> AppResult<Option<String>> {
        Ok(
            sqlx::query_scalar("SELECT public_key FROM ssh_host_keys WHERE host = ? AND port = ?")
                .bind(host)
                .bind(i64::from(port))
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    /// Saves (or replaces) the trusted key for `host:port`.
    pub async fn trust_ssh_host_key(
        &self,
        host: &str,
        port: u16,
        public_key: &str,
    ) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO ssh_host_keys (host, port, public_key, trusted_at) VALUES (?, ?, ?, ?) \
             ON CONFLICT (host, port) DO UPDATE SET public_key = excluded.public_key, \
                 trusted_at = excluded.trusted_at",
        )
        .bind(host)
        .bind(i64::from(port))
        .bind(public_key)
        .bind(now_iso())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn touch_connected(&self, id: &str) -> AppResult<()> {
        sqlx::query("UPDATE connection_profiles SET last_connected_at = ? WHERE id = ?")
            .bind(now_iso())
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn delete_profile(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM connection_profiles WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /* ------------------------------------ templates ------------------------------------ */

    pub async fn list_templates(&self) -> AppResult<Vec<ReportTemplate>> {
        let rows = sqlx::query("SELECT * FROM report_templates ORDER BY updated_at DESC")
            .fetch_all(&self.pool)
            .await?;
        // One damaged row must not hide every other template.
        Ok(rows
            .iter()
            .filter_map(|r| match row_to_template(r) {
                Ok(t) => Some(t),
                Err(e) => {
                    tracing::warn!(error = %e, "skipping unreadable template");
                    None
                }
            })
            .collect())
    }

    pub async fn get_template(&self, id: &str) -> AppResult<ReportTemplate> {
        let row = sqlx::query("SELECT * FROM report_templates WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("This template no longer exists."))?;
        row_to_template(&row)
    }

    pub async fn count_templates(&self) -> AppResult<i64> {
        Ok(sqlx::query_scalar("SELECT COUNT(*) FROM report_templates")
            .fetch_one(&self.pool)
            .await?)
    }

    /// `definition` must already be validated JSON.
    pub async fn upsert_template(
        &self,
        id: &str,
        name: &str,
        definition: &str,
    ) -> AppResult<ReportTemplate> {
        let now = now_iso();
        sqlx::query(
            "INSERT INTO report_templates (id, name, schema_version, definition, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?) \
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, schema_version = excluded.schema_version, \
                 definition = excluded.definition, updated_at = excluded.updated_at",
        )
        .bind(id)
        .bind(name)
        .bind(i64::try_from(SCHEMA_VERSION).unwrap_or(1))
        .bind(definition)
        .bind(&now)
        .bind(&now)
        .execute(&self.pool)
        .await?;
        self.get_template(id).await
    }

    pub async fn delete_template(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM report_templates WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /* ---------------------------------- saved queries ---------------------------------- */

    pub async fn list_saved_queries(&self) -> AppResult<Vec<SavedQuery>> {
        let rows = sqlx::query("SELECT * FROM saved_queries ORDER BY updated_at DESC")
            .fetch_all(&self.pool)
            .await?;
        // One damaged row must not hide every other query.
        Ok(rows
            .iter()
            .filter_map(|r| match row_to_saved_query(r) {
                Ok(q) => Some(q),
                Err(e) => {
                    tracing::warn!(error = %e, "skipping unreadable saved query");
                    None
                }
            })
            .collect())
    }

    pub async fn get_saved_query(&self, id: &str) -> AppResult<SavedQuery> {
        let row = sqlx::query("SELECT * FROM saved_queries WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("This query no longer exists."))?;
        row_to_saved_query(&row)
    }

    pub async fn count_saved_queries(&self) -> AppResult<i64> {
        Ok(sqlx::query_scalar("SELECT COUNT(*) FROM saved_queries")
            .fetch_one(&self.pool)
            .await?)
    }

    /// `draft` must already be validated.
    pub async fn upsert_saved_query(
        &self,
        id: &str,
        draft: &SavedQueryDraft,
    ) -> AppResult<SavedQuery> {
        let variables = serde_json::to_string(&draft.variables)
            .map_err(|e| AppError::internal("saving query", e))?;
        let builder = draft.builder.as_ref().map(to_json).transpose()?;
        let now = now_iso();
        // Without a design in the draft, the stored one survives only while the SQL is the same.
        sqlx::query(
            "INSERT INTO saved_queries (id, name, description, sql_text, variables, builder, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description, \
                 builder = CASE WHEN excluded.builder IS NOT NULL THEN excluded.builder \
                                WHEN saved_queries.sql_text = excluded.sql_text THEN saved_queries.builder \
                                ELSE NULL END, \
                 sql_text = excluded.sql_text, variables = excluded.variables, updated_at = excluded.updated_at",
        )
        .bind(id)
        .bind(&draft.name)
        .bind(&draft.description)
        .bind(&draft.sql)
        .bind(&variables)
        .bind(&builder)
        .bind(&now)
        .bind(&now)
        .execute(&self.pool)
        .await?;
        self.get_saved_query(id).await
    }

    pub async fn delete_saved_query(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM saved_queries WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /* ---------------------------------- report history ---------------------------------- */

    pub async fn insert_report_run(&self, run: &ReportRun) -> AppResult<()> {
        let files: Vec<&crate::report::GeneratedFile> = run.files.iter().map(|f| &f.file).collect();
        sqlx::query(
            "INSERT INTO report_history (id, title, query_id, query_name, sql_text, variables, filter_values, \
                 template_name, template, connection_id, connection_name, database_name, row_count, files, \
                 warnings, duration_ms, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&run.id)
        .bind(&run.title)
        .bind(&run.query_id)
        .bind(&run.query_name)
        .bind(&run.sql)
        .bind(to_json(&run.variables)?)
        .bind(to_json(&run.values)?)
        .bind(&run.template_name)
        .bind(to_json(&run.template)?)
        .bind(&run.connection_id)
        .bind(&run.connection_name)
        .bind(&run.database_name)
        .bind(i64::try_from(run.rows).unwrap_or(i64::MAX))
        .bind(to_json(&files)?)
        .bind(to_json(&run.warnings)?)
        .bind(i64::try_from(run.duration_ms).unwrap_or(i64::MAX))
        .bind(&run.created_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Newest first, at most `LIST_LIMIT`.
    pub async fn list_report_runs(&self) -> AppResult<Vec<ReportRun>> {
        let rows = sqlx::query("SELECT * FROM report_history ORDER BY created_at DESC LIMIT ?")
            .bind(LIST_LIMIT)
            .fetch_all(&self.pool)
            .await?;
        // One damaged row must not hide every other report.
        Ok(rows
            .iter()
            .filter_map(|r| match row_to_report_run(r) {
                Ok(run) => Some(run),
                Err(e) => {
                    tracing::warn!(error = %e, "skipping unreadable report history entry");
                    None
                }
            })
            .collect())
    }

    pub async fn get_report_run(&self, id: &str) -> AppResult<ReportRun> {
        let row = sqlx::query("SELECT * FROM report_history WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("This report is no longer in the history."))?;
        row_to_report_run(&row)
    }

    pub async fn delete_report_run(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM report_history WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

/// A value as text for a JSON column.
fn to_json<T: serde::Serialize + ?Sized>(value: &T) -> AppResult<String> {
    serde_json::to_string(value).map_err(|e| AppError::internal("saving report history", e))
}

fn row_to_report_run(r: &sqlx::sqlite::SqliteRow) -> AppResult<ReportRun> {
    fn parse<T: serde::de::DeserializeOwned>(
        r: &sqlx::sqlite::SqliteRow,
        col: &str,
    ) -> AppResult<T> {
        let text: String = r.try_get(col)?;
        serde_json::from_str(&text).map_err(|e| AppError::internal("reading report history", e))
    }
    let count = |col: &str| -> AppResult<u64> {
        let v: i64 = r.try_get(col)?;
        Ok(u64::try_from(v).unwrap_or(0))
    };
    let files: Vec<crate::report::GeneratedFile> = parse(r, "files")?;
    Ok(ReportRun {
        id: r.try_get("id")?,
        title: r.try_get("title")?,
        query_id: r.try_get("query_id")?,
        query_name: r.try_get("query_name")?,
        sql: r.try_get("sql_text")?,
        variables: parse(r, "variables")?,
        values: parse(r, "filter_values")?,
        template_name: r.try_get("template_name")?,
        template: parse(r, "template")?,
        connection_id: r.try_get("connection_id")?,
        connection_name: r.try_get("connection_name")?,
        database_name: r.try_get("database_name")?,
        rows: count("row_count")?,
        files: files
            .into_iter()
            .map(|file| HistoryFile {
                file,
                exists: false,
            })
            .collect(),
        warnings: parse(r, "warnings")?,
        duration_ms: count("duration_ms")?,
        created_at: r.try_get("created_at")?,
    })
}

fn row_to_saved_query(r: &sqlx::sqlite::SqliteRow) -> AppResult<SavedQuery> {
    let variables: String = r.try_get("variables")?;
    let builder: Option<String> = r.try_get("builder")?;
    Ok(SavedQuery {
        // A design that can't be read leaves a plain SQL query, not a lost one.
        builder: builder.and_then(|b| serde_json::from_str(&b).ok()),
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        description: r.try_get("description")?,
        sql: r.try_get("sql_text")?,
        variables: serde_json::from_str(&variables)
            .map_err(|e| AppError::internal("reading saved query", e))?,
        created_at: r.try_get("created_at")?,
        updated_at: r.try_get("updated_at")?,
    })
}

fn row_to_template(r: &sqlx::sqlite::SqliteRow) -> AppResult<ReportTemplate> {
    let definition: String = r.try_get("definition")?;
    Ok(ReportTemplate {
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        definition: serde_json::from_str(&definition)
            .map_err(|e| AppError::internal("reading template", e))?,
        created_at: r.try_get("created_at")?,
        updated_at: r.try_get("updated_at")?,
    })
}

fn row_to_profile(r: &sqlx::sqlite::SqliteRow) -> AppResult<ConnectionProfile> {
    let num = |col: &str| -> AppResult<u32> {
        let v: i64 = r.try_get(col)?;
        u32::try_from(v)
            .map_err(|_| AppError::internal("reading profile", format!("{col} out of range")))
    };
    Ok(ConnectionProfile {
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        environment: Environment::parse(&r.try_get::<String, _>("environment")?)?,
        host: r.try_get("host")?,
        port: u16::try_from(num("port")?)
            .map_err(|_| AppError::internal("reading profile", "port out of range"))?,
        database: r.try_get("database_name")?,
        username: r.try_get("username")?,
        ssl_mode: SslMode::parse(&r.try_get::<String, _>("ssl_mode")?)?,
        ca_cert_path: r.try_get("ca_cert_path")?,
        connect_timeout_secs: num("connect_timeout_secs")?,
        query_timeout_secs: num("query_timeout_secs")?,
        max_connections: num("max_connections")?,
        application_name: r.try_get("application_name")?,
        has_stored_password: r.try_get("has_stored_password")?,
        ssh: SshProfile {
            enabled: r.try_get("ssh_enabled")?,
            host: r.try_get("ssh_host")?,
            port: u16::try_from(num("ssh_port")?)
                .map_err(|_| AppError::internal("reading profile", "ssh port out of range"))?,
            username: r.try_get("ssh_username")?,
            auth: SshAuthMethod::parse(&r.try_get::<String, _>("ssh_auth")?)?,
            key_path: r.try_get("ssh_key_path")?,
            has_stored_secret: r.try_get("has_stored_ssh_secret")?,
        },
        created_at: r.try_get("created_at")?,
        last_connected_at: r.try_get("last_connected_at")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use secrecy::SecretString;

    fn draft(name: &str) -> ConnectionDraft {
        ConnectionDraft {
            name: name.into(),
            environment: Environment::Production,
            host: "db.example.com".into(),
            port: 5432,
            database: "sales".into(),
            username: "reader".into(),
            password: SecretString::from("not-stored"),
            save_password: true,
            ssl_mode: SslMode::VerifyFull,
            ca_cert_path: String::new(),
            connect_timeout_secs: 10,
            query_timeout_secs: 120,
            max_connections: 4,
            application_name: "Intalix Studio".into(),
            ssh: crate::model::SshDraft::default(),
        }
    }

    #[tokio::test]
    async fn ssh_settings_and_host_keys_round_trip() {
        let store = Store::in_memory().await.unwrap();
        let mut d = draft("Behind bastion");
        d.ssh = crate::model::SshDraft {
            enabled: true,
            host: "bastion.example.com".into(),
            port: 2222,
            username: "deploy".into(),
            auth: SshAuthMethod::Key,
            key_path: r"C:\keys\id_ed25519".into(),
            secret: SecretString::from("never stored here"),
        };
        let p = store.upsert_profile("b", &d, true, true).await.unwrap();
        assert!(p.ssh.enabled);
        assert_eq!(p.ssh.port, 2222);
        assert_eq!(p.ssh.auth, SshAuthMethod::Key);
        assert!(p.ssh.has_stored_secret);
        let target = crate::model::ConnectionTarget::from(&p);
        assert_eq!(target.ssh.map(|s| s.username), Some("deploy".to_owned()));

        let leaked: Option<String> = sqlx::query_scalar(
            "SELECT group_concat(ssh_host || ssh_username || ssh_key_path) FROM connection_profiles",
        )
        .fetch_one(&store.pool)
        .await
        .unwrap();
        assert!(!leaked.unwrap_or_default().contains("never stored"));

        assert_eq!(
            store
                .ssh_host_key("bastion.example.com", 2222)
                .await
                .unwrap(),
            None
        );
        store
            .trust_ssh_host_key("bastion.example.com", 2222, "ssh-ed25519 AAAA1")
            .await
            .unwrap();
        store
            .trust_ssh_host_key("bastion.example.com", 2222, "ssh-ed25519 AAAA2")
            .await
            .unwrap();
        assert_eq!(
            store
                .ssh_host_key("bastion.example.com", 2222)
                .await
                .unwrap()
                .as_deref(),
            Some("ssh-ed25519 AAAA2")
        );
        assert_eq!(
            store.ssh_host_key("bastion.example.com", 22).await.unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn profiles_round_trip_without_secrets() {
        let store = Store::in_memory().await.unwrap();
        let saved = store
            .upsert_profile("a", &draft("Sales"), true, false)
            .await
            .unwrap();
        assert_eq!(saved.name, "Sales");
        assert_eq!(saved.environment, Environment::Production);
        assert!(saved.has_stored_password);

        let updated = store
            .upsert_profile("a", &draft("Sales EU"), false, false)
            .await
            .unwrap();
        assert_eq!(updated.name, "Sales EU");
        assert_eq!(updated.created_at, saved.created_at);
        assert_eq!(store.list_profiles().await.unwrap().len(), 1);

        // Nothing in the stored row resembles the password.
        let dump: Vec<String> = sqlx::query_scalar(
            "SELECT group_concat(name || host || username) FROM connection_profiles",
        )
        .fetch_all(&store.pool)
        .await
        .unwrap();
        assert!(!dump.concat().contains("not-stored"));

        store.delete_profile("a").await.unwrap();
        assert!(store.get_profile("a").await.is_err());
    }

    #[tokio::test]
    async fn templates_round_trip() {
        let store = Store::in_memory().await.unwrap();
        let first = store
            .upsert_template(
                "t1",
                "Corporate",
                r#"{"schemaVersion":1,"page":{"size":"A4"}}"#,
            )
            .await
            .unwrap();
        assert_eq!(first.name, "Corporate");
        assert_eq!(first.definition["page"]["size"], "A4");

        let renamed = store
            .upsert_template("t1", "Corporate Blue", r#"{"schemaVersion":1}"#)
            .await
            .unwrap();
        assert_eq!(renamed.name, "Corporate Blue");
        assert_eq!(renamed.created_at, first.created_at);
        assert_eq!(store.count_templates().await.unwrap(), 1);

        // The database refuses anything that is not JSON.
        assert!(
            store
                .upsert_template("t2", "Bad", "not json")
                .await
                .is_err()
        );

        store.delete_template("t1").await.unwrap();
        assert!(store.list_templates().await.unwrap().is_empty());
        assert!(store.get_template("t1").await.is_err());
    }

    #[tokio::test]
    async fn saved_queries_round_trip() {
        use crate::lang::variables::{OptionItem, OptionsSource, VariableDef, VariableType};
        let store = Store::in_memory().await.unwrap();
        let draft = SavedQueryDraft {
            name: "Sales".into(),
            description: "By region".into(),
            sql: "SELECT * FROM s WHERE r = {{region}}".into(),
            variables: vec![VariableDef {
                name: "region".into(),
                label: "Region".into(),
                kind: VariableType::Enum,
                required: false,
                default: serde_json::json!("north"),
                options: Some(OptionsSource::List {
                    values: vec![OptionItem {
                        value: "north".into(),
                        label: "North".into(),
                    }],
                }),
                help: String::new(),
            }],
            builder: Some(serde_json::json!({"tables": [{"id": "t1", "name": "s"}]})),
        };
        let saved = store.upsert_saved_query("q1", &draft).await.unwrap();
        assert_eq!(saved.variables, draft.variables);
        assert_eq!(saved.sql, draft.sql);
        assert_eq!(saved.builder, draft.builder);

        // Saved from the SQL Editor (no design sent): kept while the SQL is the same …
        let mut values_only = draft.clone();
        values_only.builder = None;
        values_only.description = "Other values".into();
        let kept = store.upsert_saved_query("q1", &values_only).await.unwrap();
        assert_eq!(kept.builder, draft.builder);
        // … and dropped once the SQL is edited by hand.
        let mut edited = values_only.clone();
        edited.sql = "SELECT 1".into();
        let dropped = store.upsert_saved_query("q1", &edited).await.unwrap();
        assert_eq!(dropped.builder, None);
        store.upsert_saved_query("q1", &draft).await.unwrap();

        let mut renamed = draft.clone();
        renamed.name = "Sales 2".into();
        let again = store.upsert_saved_query("q1", &renamed).await.unwrap();
        assert_eq!(again.name, "Sales 2");
        assert_eq!(again.created_at, saved.created_at);
        assert_eq!(store.count_saved_queries().await.unwrap(), 1);

        store.delete_saved_query("q1").await.unwrap();
        assert!(store.list_saved_queries().await.unwrap().is_empty());
        assert!(store.get_saved_query("q1").await.is_err());
    }

    #[tokio::test]
    async fn report_history_round_trip() {
        use crate::report::GeneratedFile;
        let store = Store::in_memory().await.unwrap();
        let run = |id: &str, at: &str| ReportRun {
            id: id.into(),
            title: "Monthly Sales".into(),
            query_id: None,
            query_name: "Sales".into(),
            sql: "SELECT * FROM orders WHERE region = {{region}}".into(),
            variables: vec![],
            values: [("region".to_string(), serde_json::json!("North"))]
                .into_iter()
                .collect(),
            template_name: "Corporate".into(),
            template: serde_json::json!({"page": {"orientation": "landscape"}}),
            connection_id: Some("c1".into()),
            connection_name: "Local".into(),
            database_name: "sales".into(),
            rows: 42,
            files: vec![HistoryFile {
                file: GeneratedFile {
                    format: "pdf".into(),
                    path: r"C:\Reports\Monthly Sales.pdf".into(),
                    name: "Monthly Sales.pdf".into(),
                    size_bytes: 1000,
                    pages: Some(2),
                },
                exists: true,
            }],
            warnings: vec!["note".into()],
            duration_ms: 1200,
            created_at: at.into(),
        };
        store
            .insert_report_run(&run("a", "2026-11-13T10:00:00Z"))
            .await
            .unwrap();
        store
            .insert_report_run(&run("b", "2026-11-14T10:00:00Z"))
            .await
            .unwrap();

        let list = store.list_report_runs().await.unwrap();
        assert_eq!(
            list.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["b", "a"]
        );
        let a = store.get_report_run("a").await.unwrap();
        assert_eq!(a.values["region"], "North");
        assert_eq!(a.template["page"]["orientation"], "landscape");
        assert_eq!(a.files[0].file.pages, Some(2));
        assert_eq!(a.rows, 42);
        // Whether a file exists is decided when listing, never stored.
        assert!(!a.files[0].exists);

        store.delete_report_run("a").await.unwrap();
        assert!(store.get_report_run("a").await.is_err());
        assert_eq!(store.list_report_runs().await.unwrap().len(), 1);
    }
}
