//! Connection configuration, connection tests, and the per-connection pool manager.
//!
//! A connection either goes straight to the database over TCP, or through an SSH tunnel
//! ([`crate::pg::ssh`]). Both paths share the same driver configuration and TLS settings, and
//! every way of reaching the server (test, pool, query cancel) takes the same path.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use deadpool_postgres::{Manager, ManagerConfig, Pool, RecyclingMethod, Runtime};
use secrecy::{ExposeSecret, SecretString};
use tokio::sync::RwLock;
use tokio::task::JoinHandle;
use tokio_postgres::config::SslMode as PgSslMode;
use tokio_postgres::tls::MakeTlsConnect;
use tokio_postgres::{CancelToken, Client};
use tokio_postgres_rustls::MakeRustlsConnect;

use crate::error::{AppError, AppResult, ErrorCategory};
use crate::model::{ConnectionTarget, ConnectionTestResult, SslMode, TestSuccess};
use crate::pg::errors::{Phase, map_pg_error};
use crate::pg::ssh::{SshAccess, Tunnel, TunnelStream};
use crate::pg::tls::client_config;

const DEFAULT_APPLICATION_NAME: &str = "Intalix Studio";
/// How long a query waits for a free pooled connection before giving up.
const POOL_WAIT: Duration = Duration::from_secs(30);

/// Builds the driver configuration.
///
/// No startup `options` are sent: connection poolers such as PgBouncer reject them. Read-only
/// behaviour is enforced per query with an explicit READ ONLY transaction instead.
pub fn pg_config(target: &ConnectionTarget, password: &SecretString) -> tokio_postgres::Config {
    let mut c = tokio_postgres::Config::new();
    c.host(db_host(target))
        .port(target.port)
        .dbname(&target.database)
        .user(&target.username)
        .password(password.expose_secret().as_bytes())
        .application_name(if target.application_name.is_empty() {
            DEFAULT_APPLICATION_NAME
        } else {
            &target.application_name
        })
        .connect_timeout(Duration::from_secs(u64::from(target.connect_timeout_secs)))
        .keepalives(true)
        .keepalives_idle(Duration::from_secs(60))
        .ssl_mode(match target.ssl_mode {
            SslMode::Disable => PgSslMode::Disable,
            SslMode::Prefer => PgSslMode::Prefer,
            SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => PgSslMode::Require,
        });
    c
}

/// The database host without IPv6 brackets ("[::1]" is accepted as typed).
fn db_host(target: &ConnectionTarget) -> &str {
    target.host.trim_start_matches('[').trim_end_matches(']')
}

pub fn tls_connector(target: &ConnectionTarget) -> AppResult<MakeRustlsConnect> {
    Ok(MakeRustlsConnect::new(client_config(
        target.ssl_mode,
        &target.ca_cert_path,
    )?))
}

fn connect_budget(target: &ConnectionTarget) -> Duration {
    // The driver's connect_timeout applies per socket attempt; this bounds the whole handshake.
    // Through SSH the tunnel adds its own handshake, so allow for it.
    let extra = if target.ssh.is_some() { 10 } else { 5 };
    Duration::from_secs(u64::from(target.connect_timeout_secs) + extra)
}

fn timeout_error(target: &ConnectionTarget) -> AppError {
    AppError::new(
        ErrorCategory::Timeout,
        format!("No response from {}:{} in time.", target.host, target.port),
    )
    .with_hint("Check the host and port, VPN and firewall, or raise the connect timeout.")
}

/// Opens a PostgreSQL session over an SSH channel. TLS (when on) runs end to end inside it,
/// verified against the database host name, exactly as on a direct connection.
async fn connect_through(
    tunnel: &Tunnel,
    config: &tokio_postgres::Config,
    tls: &MakeRustlsConnect,
    target: &ConnectionTarget,
) -> AppResult<(Client, JoinHandle<()>)> {
    let stream = tunnel.open_stream(db_host(target), target.port).await?;
    let connector = make_tls(tls, db_host(target));
    let (client, connection) = config
        .connect_raw(stream, connector)
        .await
        .map_err(|e| map_pg_error(&e, Phase::Connect))?;
    let driver = tokio::spawn(async move {
        if let Err(error) = connection.await {
            tracing::debug!(%error, "tunnelled connection closed with error");
        }
    });
    Ok((client, driver))
}

fn make_tls(
    tls: &MakeRustlsConnect,
    host: &str,
) -> <MakeRustlsConnect as MakeTlsConnect<TunnelStream>>::TlsConnect {
    // MakeRustlsConnect's error type is Infallible: this cannot fail.
    match MakeTlsConnect::<TunnelStream>::make_tls_connect(&mut tls.clone(), host) {
        Ok(connector) => connector,
        Err(never) => match never {},
    }
}

/// Opens a fresh connection (not pooled), reads the server version and TLS status, closes it.
pub async fn test_connection(
    target: &ConnectionTarget,
    password: &SecretString,
    ssh: Option<&SshAccess>,
) -> ConnectionTestResult {
    match try_test(target, password, ssh).await {
        Ok(success) => ConnectionTestResult::Ok(success),
        Err(error) => ConnectionTestResult::failed(error),
    }
}

async fn try_test(
    target: &ConnectionTarget,
    password: &SecretString,
    ssh: Option<&SshAccess>,
) -> AppResult<TestSuccess> {
    let tls = tls_connector(target)?;
    let config = pg_config(target, password);
    let budget = connect_budget(target);

    let tunnel = match (&target.ssh, ssh) {
        (Some(settings), Some(access)) => Some(Tunnel::new(
            settings.clone(),
            access.clone(),
            Duration::from_secs(u64::from(target.connect_timeout_secs)),
        )),
        (Some(_), None) => return Err(AppError::internal("ssh test", "missing ssh access")),
        (None, _) => None,
    };

    let connected = match &tunnel {
        Some(tunnel) => {
            tokio::time::timeout(budget, connect_through(tunnel, &config, &tls, target))
                .await
                .map_err(|_| timeout_error(target))?
        }
        None => tokio::time::timeout(budget, config.connect(tls))
            .await
            .map_err(|_| timeout_error(target))?
            .map_err(|e| map_pg_error(&e, Phase::Connect))
            .map(|(client, connection)| {
                let driver = tokio::spawn(async move {
                    if let Err(error) = connection.await {
                        tracing::debug!(%error, "test connection closed with error");
                    }
                });
                (client, driver)
            }),
    };
    let outcome = match connected {
        Ok((client, driver)) => {
            let read = read_server_info(&client).await;
            drop(client);
            driver.abort();
            read
        }
        Err(error) => Err(error),
    };
    if let Some(tunnel) = &tunnel {
        tunnel.close().await;
    }
    outcome
}

async fn read_server_info(client: &Client) -> AppResult<TestSuccess> {
    let started = Instant::now();
    let row = client
        .query_one(
            "SELECT current_setting('server_version'), \
                    (SELECT version FROM pg_stat_ssl WHERE pid = pg_backend_pid())",
            &[],
        )
        .await
        .map_err(|e| map_pg_error(&e, Phase::Query))?;
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let version: String = row
        .try_get(0)
        .map_err(|e| AppError::internal("reading server version", e))?;
    let tls: Option<String> = row.try_get(1).ok().flatten();
    Ok(TestSuccess {
        ok: true,
        server_version: format!("PostgreSQL {version}"),
        latency_ms,
        tls: tls.map(|v| v.replace("TLSv", "TLS ")),
        simulated: false,
    })
}

/* ------------------------------------------------------------------------------------------ */
/* Pool connections through a tunnel                                                           */
/* ------------------------------------------------------------------------------------------ */

/// deadpool's connector for tunnelled pools. The pool can only carry driver errors, so a
/// tunnel failure is parked on the tunnel ([`Tunnel::remember_error`]) and picked up again
/// by [`PoolHandle::map_error`] to show the real reason.
struct TunnelConnect {
    tunnel: Arc<Tunnel>,
    tls: MakeRustlsConnect,
    target: ConnectionTarget,
}

impl deadpool_postgres::Connect for TunnelConnect {
    fn connect(
        &self,
        pg_config: &tokio_postgres::Config,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = Result<(Client, JoinHandle<()>), tokio_postgres::Error>,
                > + Send
                + '_,
        >,
    > {
        let config = pg_config.clone();
        Box::pin(async move {
            match connect_through(&self.tunnel, &config, &self.tls, &self.target).await {
                Ok(connected) => Ok(connected),
                Err(error) => {
                    self.tunnel.remember_error(error);
                    Err(driver_error(&config).await)
                }
            }
        })
    }
}

/// A driver error to hand to the pool. The driver offers no public constructor, so one is
/// produced by connecting over a stream that always fails.
async fn driver_error(config: &tokio_postgres::Config) -> tokio_postgres::Error {
    match config
        .connect_raw(FailedStream, tokio_postgres::NoTls)
        .await
    {
        Err(error) => error,
        Ok(_) => unreachable!("a failed stream cannot connect"),
    }
}

struct FailedStream;

fn failed() -> std::io::Error {
    std::io::Error::other("ssh tunnel unavailable")
}

impl tokio::io::AsyncRead for FailedStream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
        _: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Err(failed()))
    }
}

impl tokio::io::AsyncWrite for FailedStream {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
        _: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::task::Poll::Ready(Err(failed()))
    }
    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Err(failed()))
    }
    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }
}

/* ------------------------------------------------------------------------------------------ */
/* Cancel                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/// Sends PostgreSQL's cancel request the same way the query's connection was made: directly,
/// or through the connection's SSH tunnel (never around it).
#[derive(Clone)]
pub struct Canceller {
    tls: MakeRustlsConnect,
    tunnel: Option<Arc<TunnelRoute>>,
}

/// The tunnel and the database address behind it.
struct TunnelRoute {
    tunnel: Arc<Tunnel>,
    db_host: String,
    db_port: u16,
}

impl Canceller {
    pub async fn cancel(&self, token: &CancelToken) -> AppResult<()> {
        match &self.tunnel {
            None => token
                .cancel_query(self.tls.clone())
                .await
                .map_err(|e| map_pg_error(&e, Phase::Connect)),
            Some(route) => {
                let stream = route
                    .tunnel
                    .open_stream(&route.db_host, route.db_port)
                    .await?;
                token
                    .cancel_query_raw(stream, make_tls(&self.tls, &route.db_host))
                    .await
                    .map_err(|e| map_pg_error(&e, Phase::Connect))
            }
        }
    }
}

/* ------------------------------------------------------------------------------------------ */
/* Pools                                                                                       */
/* ------------------------------------------------------------------------------------------ */

/// Secrets a pool needs when it is (re)built.
pub struct Credentials {
    pub password: SecretString,
    /// Required when the target uses SSH.
    pub ssh: Option<SshAccess>,
}

/// One pool per saved connection, created on first use and rebuilt if the profile changes.
pub struct Pools {
    inner: RwLock<HashMap<String, PoolEntry>>,
}

struct PoolEntry {
    pool: Pool,
    target: ConnectionTarget,
    canceller: Canceller,
    tunnel: Option<Arc<Tunnel>>,
}

/// What a caller needs to run and cancel queries on a connection.
#[derive(Clone)]
pub struct PoolHandle {
    pub pool: Pool,
    pub canceller: Canceller,
    pub query_timeout_secs: u32,
    tunnel: Option<Arc<Tunnel>>,
}

impl PoolHandle {
    /// Maps a pool error, preferring the tunnel's own explanation when there is one.
    pub fn map_error(&self, error: deadpool_postgres::PoolError) -> AppError {
        if let deadpool_postgres::PoolError::Backend(_) = &error
            && let Some(tunnel_error) = self.tunnel.as_ref().and_then(|t| t.take_error())
        {
            return tunnel_error;
        }
        map_pool_error(error)
    }
}

impl Pools {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(HashMap::new()),
        }
    }

    /// Returns the pool for `profile_id`, creating it with `credentials` if needed.
    pub async fn get_or_create(
        &self,
        profile_id: &str,
        target: &ConnectionTarget,
        credentials: impl FnOnce() -> AppResult<Credentials>,
    ) -> AppResult<PoolHandle> {
        if let Some(entry) = self.inner.read().await.get(profile_id)
            && entry.target == *target
        {
            return Ok(handle(entry));
        }

        let mut map = self.inner.write().await;
        // Another task may have created it while we waited for the lock.
        if let Some(entry) = map.get(profile_id)
            && entry.target == *target
        {
            return Ok(handle(entry));
        }
        if let Some(old) = map.remove(profile_id) {
            retire(old);
        }

        let credentials = credentials()?;
        let tls = tls_connector(target)?;
        let config = pg_config(target, &credentials.password);
        let manager_config = ManagerConfig {
            recycling_method: RecyclingMethod::Fast,
        };
        let tunnel = match (&target.ssh, credentials.ssh) {
            (Some(settings), Some(access)) => Some(Arc::new(Tunnel::new(
                settings.clone(),
                access,
                Duration::from_secs(u64::from(target.connect_timeout_secs)),
            ))),
            (Some(_), None) => return Err(AppError::internal("ssh pool", "missing ssh access")),
            (None, _) => None,
        };
        let manager = match &tunnel {
            Some(tunnel) => Manager::from_connect(
                config,
                TunnelConnect {
                    tunnel: tunnel.clone(),
                    tls: tls.clone(),
                    target: target.clone(),
                },
                manager_config,
            ),
            None => Manager::from_config(config, tls.clone(), manager_config),
        };
        let pool = Pool::builder(manager)
            .max_size(usize::try_from(target.max_connections).unwrap_or(4))
            .runtime(Runtime::Tokio1)
            .wait_timeout(Some(POOL_WAIT))
            .create_timeout(Some(connect_budget(target)))
            .recycle_timeout(Some(Duration::from_secs(5)))
            .build()
            .map_err(|e| AppError::internal("creating connection pool", e))?;

        let entry = PoolEntry {
            pool,
            target: target.clone(),
            canceller: Canceller {
                tls,
                tunnel: tunnel.clone().map(|tunnel| {
                    Arc::new(TunnelRoute {
                        tunnel,
                        db_host: db_host(target).to_owned(),
                        db_port: target.port,
                    })
                }),
            },
            tunnel,
        };
        let result = handle(&entry);
        map.insert(profile_id.to_owned(), entry);
        tracing::info!(
            profile = %profile_id,
            max = target.max_connections,
            ssh = target.ssh.is_some(),
            "connection pool created"
        );
        Ok(result)
    }

    /// Closes and forgets a connection's pool (on edit, delete or disconnect).
    pub async fn invalidate(&self, profile_id: &str) {
        if let Some(entry) = self.inner.write().await.remove(profile_id) {
            retire(entry);
            tracing::info!(profile = %profile_id, "connection pool closed");
        }
    }

    /// Closes every pool, e.g. after a trusted SSH host key changes.
    pub async fn invalidate_all(&self) {
        for (_, entry) in self.inner.write().await.drain() {
            retire(entry);
        }
    }
}

/// Closes a pool and, in the background, its SSH session.
fn retire(entry: PoolEntry) {
    entry.pool.close();
    if let Some(tunnel) = entry.tunnel {
        tokio::spawn(async move { tunnel.close().await });
    }
}

fn handle(entry: &PoolEntry) -> PoolHandle {
    PoolHandle {
        pool: entry.pool.clone(),
        canceller: entry.canceller.clone(),
        query_timeout_secs: entry.target.query_timeout_secs,
        tunnel: entry.tunnel.clone(),
    }
}

/// Maps pool errors (timeouts, connect failures) to user-facing errors.
pub fn map_pool_error(error: deadpool_postgres::PoolError) -> AppError {
    use deadpool_postgres::PoolError;
    match error {
        PoolError::Backend(e) => map_pg_error(&e, Phase::Connect),
        PoolError::Timeout(_) => AppError::new(
            ErrorCategory::Timeout,
            "Timed out waiting for a database connection.",
        )
        .with_hint(
            "Other queries may be using every connection. Try again, or raise Max connections.",
        ),
        PoolError::Closed => {
            AppError::new(ErrorCategory::ConnectionLost, "The connection was closed.")
                .with_hint("Reconnect and try again.")
        }
        other => AppError::internal("getting a pooled connection", other),
    }
}
