//! SSH tunnels to the database.
//!
//! Security model:
//!
//! - **No local port.** The PostgreSQL connection runs inside an SSH `direct-tcpip` channel as
//!   an in-memory stream. Nothing listens on `localhost`, so no other program on this computer
//!   can use the tunnel.
//! - **Pinned host keys.** The first connection to an SSH server stops and shows its key
//!   fingerprint; only after the user confirms it is the key saved. From then on any other key
//!   is refused (possible interception), the same rule OpenSSH follows.
//! - **Secrets stay secret.** The SSH password or key passphrase comes from Credential Manager
//!   or this session's memory, is held in [`SecretString`], and never reaches logs or the UI.
//!   Key files are read into a [`SecretString`] too, so the private key is wiped after use.
//! - **TLS still applies.** The database TLS handshake runs end to end through the tunnel, so
//!   the SSH server never sees decrypted database traffic when SSL is on.
//!
//! Robustness: one SSH session per connection is shared by every pooled database connection
//! (each gets its own channel). Keepalives detect a dead session; the next channel request
//! then reconnects once, transparently.

use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use russh::client::{self, Handle, Msg};
use russh::keys::{
    HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate,
    decode_secret_key,
};
use russh::{ChannelStream, Disconnect};
use secrecy::{ExposeSecret, SecretString};
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult, ErrorCategory, HostKeyPrompt};
use crate::model::{SshAuthMethod, SshTarget};

/// Largest private key file we read; real keys are a few KB.
const MAX_KEY_FILE_BYTES: u64 = 256 * 1024;
/// Keepalive while idle; after `KEEPALIVE_MAX` unanswered ones the session is treated as dead.
const KEEPALIVE: Duration = Duration::from_secs(15);
const KEEPALIVE_MAX: usize = 3;
/// How long to wait for the server's `server-sig-algs` before choosing an RSA signature.
const RSA_HASH_WAIT: Duration = Duration::from_secs(5);

/// The stream a database connection runs over.
pub type TunnelStream = ChannelStream<Msg>;

/// What is needed to open a tunnel besides its settings.
#[derive(Clone)]
pub struct SshAccess {
    /// The SSH password, or the key's passphrase (empty when the key has none).
    pub secret: SecretString,
    /// The key the user confirmed for this server, if any.
    pub known_key: Option<PublicKey>,
}

/* ------------------------------------------------------------------------------------------ */
/* Host keys                                                                                   */
/* ------------------------------------------------------------------------------------------ */

/// `SHA256:…`, as `ssh-keygen -l` prints it.
pub fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

/// The key in OpenSSH one-line format (`ssh-ed25519 AAAA…`), without a comment.
pub fn encode_key(key: &PublicKey) -> AppResult<String> {
    let mut key = key.clone();
    key.set_comment("");
    key.to_openssh()
        .map_err(|e| AppError::internal("encoding an SSH host key", e))
}

pub fn decode_key(openssh: &str) -> Option<PublicKey> {
    match PublicKey::from_openssh(openssh.trim()) {
        Ok(key) => Some(key),
        Err(error) => {
            tracing::warn!(%error, "ignoring an unreadable saved SSH host key");
            None
        }
    }
}

fn same_key(a: &PublicKey, b: &PublicKey) -> bool {
    a.key_data() == b.key_data()
}

/// Host keys are saved per host name (lower case) and port, like OpenSSH's known_hosts.
pub fn normalise_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase()
}

fn prompt(
    ssh: &SshTarget,
    presented: &PublicKey,
    previous: Option<&PublicKey>,
) -> AppResult<HostKeyPrompt> {
    Ok(HostKeyPrompt {
        host: normalise_host(&ssh.host),
        port: ssh.port,
        algorithm: presented.algorithm().as_str().to_owned(),
        fingerprint: fingerprint(presented),
        previous_fingerprint: previous.map(fingerprint),
        public_key: encode_key(presented)?,
    })
}

/// Records the key the server presents and accepts it only when it matches the pinned one.
struct Client {
    expected: Option<PublicKey>,
    presented: Arc<StdMutex<Option<PublicKey>>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // Certificates are pinned by their key, like a plain key; no CA is trusted implicitly.
        let key = match server_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            PublicKeyOrCertificate::Certificate(cert) => PublicKey::from(cert.public_key().clone()),
        };
        let accepted = self
            .expected
            .as_ref()
            .is_some_and(|expected| same_key(expected, &key));
        *self
            .presented
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(key);
        Ok(accepted)
    }
}

/* ------------------------------------------------------------------------------------------ */
/* Errors                                                                                      */
/* ------------------------------------------------------------------------------------------ */

fn ssh_error(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCategory::SshFailed, message)
}

fn auth_error(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCategory::SshAuthFailed, message)
}

fn timeout_error(ssh: &SshTarget) -> AppError {
    AppError::new(
        ErrorCategory::Timeout,
        format!(
            "No response from the SSH server {}:{} in time.",
            ssh.host, ssh.port
        ),
    )
    .with_hint("Check the SSH host and port, VPN and firewall, or raise the connect timeout.")
}

/// Maps a russh failure without leaking internals; the detail goes to the log.
fn map_ssh_error(ssh: &SshTarget, error: &russh::Error) -> AppError {
    tracing::warn!(%error, host = %ssh.host, port = ssh.port, "ssh failure");
    match error {
        russh::Error::IO(io) if io.kind() == std::io::ErrorKind::ConnectionRefused => {
            ssh_error(format!(
                "The SSH server {}:{} refused the connection.",
                ssh.host, ssh.port
            ))
            .with_hint("Check the SSH host and port, and that the SSH service is running.")
        }
        russh::Error::IO(_) | russh::Error::Disconnect | russh::Error::HUP => ssh_error(format!(
            "Could not reach the SSH server {}:{}.",
            ssh.host, ssh.port
        ))
        .with_hint("Check the SSH host and port, VPN and firewall."),
        russh::Error::NoCommonAlgo { .. } => ssh_error(
            "This SSH server only offers algorithms Intalix does not accept.",
        )
        .with_hint("Ask the server administrator to enable modern SSH key exchange and ciphers."),
        russh::Error::ConnectionTimeout | russh::Error::KeepaliveTimeout => timeout_error(ssh),
        _ => ssh_error(format!(
            "The SSH connection to {}:{} failed.",
            ssh.host, ssh.port
        ))
        .with_hint("Check the SSH settings. The application log has the details."),
    }
}

/* ------------------------------------------------------------------------------------------ */
/* Keys                                                                                        */
/* ------------------------------------------------------------------------------------------ */

/// Reads and decrypts a private key file. The file contents live only in a [`SecretString`].
async fn load_key(path: &str, passphrase: &SecretString) -> AppResult<PrivateKey> {
    let meta = tokio::fs::metadata(path).await.map_err(|_| {
        auth_error("The private key file could not be opened.")
            .with_hint("Check the path and that the file exists.")
    })?;
    if !meta.is_file() || meta.len() > MAX_KEY_FILE_BYTES {
        return Err(auth_error("The private key path is not a key file."));
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| auth_error("The private key file could not be read."))?;
    let text = SecretString::from(String::from_utf8(bytes).map_err(|_| {
        auth_error("The private key file is not a text key file.")
            .with_hint("Use an OpenSSH, PEM or PuTTY (.ppk) private key.")
    })?);
    let passphrase = passphrase.expose_secret();
    let passphrase = (!passphrase.is_empty()).then_some(passphrase);

    decode_secret_key(text.expose_secret(), passphrase).map_err(|error| {
        tracing::warn!(%error, "could not decode the private key");
        match (&error, passphrase) {
            (russh::keys::Error::KeyIsEncrypted, None) => {
                auth_error("This private key is protected by a passphrase.")
                    .with_hint("Enter the key's passphrase in the SSH section.")
            }
            (_, Some(_)) => auth_error("The private key could not be opened.")
                .with_hint("Check the passphrase, and that the file is an OpenSSH, PEM or PuTTY (.ppk) private key."),
            (_, None) => auth_error("The private key file is not a supported key.")
                .with_hint("Use an OpenSSH, PEM or PuTTY (.ppk) private key."),
        }
    })
}

/* ------------------------------------------------------------------------------------------ */
/* Tunnel                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/// One SSH session to `ssh`, shared by all database connections of a profile.
pub struct Tunnel {
    ssh: SshTarget,
    access: SshAccess,
    connect_timeout: Duration,
    session: Mutex<Option<Arc<Handle<Client>>>>,
    /// The last failure while opening a channel for the pool, which can only report
    /// driver errors; see [`Tunnel::take_error`].
    last_error: StdMutex<Option<AppError>>,
}

impl Tunnel {
    pub fn new(ssh: SshTarget, access: SshAccess, connect_timeout: Duration) -> Self {
        Self {
            ssh,
            access,
            connect_timeout,
            session: Mutex::new(None),
            last_error: StdMutex::new(None),
        }
    }

    /// Opens a channel to `db_host:db_port` as seen from the SSH server.
    pub async fn open_stream(&self, db_host: &str, db_port: u16) -> AppResult<TunnelStream> {
        let session = self.session().await?;
        match self.open_channel(&session, db_host, db_port).await {
            Ok(stream) => Ok(stream),
            // The session died since it was last used (network change, sleep): reconnect once.
            Err(_) if session.is_closed() => {
                tracing::info!(host = %self.ssh.host, "ssh session closed; reconnecting");
                let session = self.reconnect().await?;
                self.open_channel(&session, db_host, db_port).await
            }
            Err(error) => Err(error),
        }
    }

    async fn open_channel(
        &self,
        session: &Handle<Client>,
        db_host: &str,
        db_port: u16,
    ) -> AppResult<TunnelStream> {
        let host = db_host.trim_start_matches('[').trim_end_matches(']');
        let channel = tokio::time::timeout(
            self.connect_timeout,
            session.channel_open_direct_tcpip(host, u32::from(db_port), "127.0.0.1", 0),
        )
        .await
        .map_err(|_| timeout_error(&self.ssh))?
        .map_err(|error| {
            tracing::warn!(%error, "ssh channel open failed");
            ssh_error(format!(
                "The SSH server would not connect to the database at {db_host}:{db_port}."
            ))
            .with_hint(
                "Check the database host and port as seen from the SSH server (often localhost), \
                 and that the server allows TCP forwarding (AllowTcpForwarding).",
            )
        })?;
        Ok(channel.into_stream())
    }

    /// The live session, opening one if there is none or the old one has closed.
    async fn session(&self) -> AppResult<Arc<Handle<Client>>> {
        let mut slot = self.session.lock().await;
        if let Some(session) = slot.as_ref()
            && !session.is_closed()
        {
            return Ok(session.clone());
        }
        let session = Arc::new(self.connect().await?);
        *slot = Some(session.clone());
        Ok(session)
    }

    async fn reconnect(&self) -> AppResult<Arc<Handle<Client>>> {
        let mut slot = self.session.lock().await;
        if let Some(old) = slot.take() {
            close(&old).await;
        }
        let session = Arc::new(self.connect().await?);
        *slot = Some(session.clone());
        Ok(session)
    }

    /// TCP connect, key exchange with host key check, then sign-in.
    async fn connect(&self) -> AppResult<Handle<Client>> {
        let ssh = &self.ssh;
        let host = ssh.host.trim_start_matches('[').trim_end_matches(']');
        let tcp = tokio::time::timeout(
            self.connect_timeout,
            tokio::net::TcpStream::connect((host, ssh.port)),
        )
        .await
        .map_err(|_| timeout_error(ssh))?
        .map_err(|e| map_ssh_error(ssh, &russh::Error::IO(e)))?;
        let _ = tcp.set_nodelay(true);

        let presented = Arc::new(StdMutex::new(None));
        let handler = Client {
            expected: self.access.known_key.clone(),
            presented: presented.clone(),
        };
        let config = Arc::new(client::Config {
            keepalive_interval: Some(KEEPALIVE),
            keepalive_max: KEEPALIVE_MAX,
            inactivity_timeout: None,
            nodelay: true,
            ..client::Config::default()
        });

        let handshake = tokio::time::timeout(
            self.connect_timeout,
            client::connect_stream(config, tcp, handler),
        )
        .await
        .map_err(|_| timeout_error(ssh))?;
        let mut session = match handshake {
            Ok(session) => session,
            Err(error) => {
                let seen = presented
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .take();
                return Err(match (seen, &self.access.known_key) {
                    // First contact: show the fingerprint and let the user decide.
                    (Some(seen), None) => AppError::new(
                        ErrorCategory::SshHostKeyUnknown,
                        format!("First connection to the SSH server {}:{}.", ssh.host, ssh.port),
                    )
                    .with_hint("Check the key fingerprint with your server administrator, then trust it.")
                    .with_host_key(prompt(ssh, &seen, None)?),
                    (Some(seen), Some(known)) if !same_key(&seen, known) => AppError::new(
                        ErrorCategory::SshHostKeyChanged,
                        format!(
                            "The SSH server {}:{} presented a different key than the one you trusted.",
                            ssh.host, ssh.port
                        ),
                    )
                    .with_hint(
                        "This can mean someone is intercepting the connection. Only accept the new \
                         key if your administrator confirms it was changed.",
                    )
                    .with_host_key(prompt(ssh, &seen, Some(known))?),
                    _ => map_ssh_error(ssh, &error),
                });
            }
        };

        self.authenticate(&mut session).await?;
        tracing::info!(host = %ssh.host, port = ssh.port, "ssh session open");
        Ok(session)
    }

    async fn authenticate(&self, session: &mut Handle<Client>) -> AppResult<()> {
        let ssh = &self.ssh;
        let secret = &self.access.secret;
        let result = match ssh.auth {
            SshAuthMethod::Password => {
                if secret.expose_secret().is_empty() {
                    return Err(auth_error("Enter the SSH password.")
                        .with_hint("The SSH server needs a password for this user."));
                }
                session
                    .authenticate_password(ssh.username.clone(), secret.expose_secret())
                    .await
            }
            SshAuthMethod::Key => {
                let key = load_key(&ssh.key_path, secret).await?;
                let hash = if key.algorithm().is_rsa() {
                    // Prefer SHA-2 RSA signatures; very old servers only know SHA-1.
                    tokio::time::timeout(RSA_HASH_WAIT, session.best_supported_rsa_hash())
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .flatten()
                        .unwrap_or(Some(HashAlg::Sha256))
                } else {
                    None
                };
                session
                    .authenticate_publickey(
                        ssh.username.clone(),
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await
            }
        }
        .map_err(|e| map_ssh_error(ssh, &e))?;

        if result.success() {
            Ok(())
        } else {
            let what = match ssh.auth {
                SshAuthMethod::Password => "password",
                SshAuthMethod::Key => "key",
            };
            Err(auth_error(format!(
                "The SSH server rejected the {what} for user \"{}\".",
                ssh.username
            ))
            .with_hint(match ssh.auth {
                SshAuthMethod::Password => {
                    "Check the SSH user and password, and that password sign-in is allowed."
                }
                SshAuthMethod::Key => {
                    "Check the SSH user, and that the public key is in the server's authorized_keys."
                }
            }))
        }
    }

    /// Ends the SSH session, if one is open.
    pub async fn close(&self) {
        if let Some(session) = self.session.lock().await.take() {
            close(&session).await;
        }
    }

    pub fn remember_error(&self, error: AppError) {
        *self
            .last_error
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(error);
    }

    /// The tunnel failure behind the most recent pool connection error, if any.
    pub fn take_error(&self) -> Option<AppError> {
        self.last_error
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }
}

async fn close(session: &Handle<Client>) {
    if !session.is_closed()
        && let Err(error) = session
            .disconnect(Disconnect::ByApplication, "", "en")
            .await
    {
        tracing::debug!(%error, "ssh disconnect");
    }
}

/// An in-process SSH server for tests: password or one client key, and `direct-tcpip`
/// forwarding, in front of an echo server.
#[cfg(test)]
pub(crate) mod testing {
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use russh::keys::{PrivateKey, PublicKey};

    use super::same_key;

    use russh::keys::ssh_key::private::Ed25519Keypair;
    use russh::server::{Auth, Handler as ServerHandler, VerifiedPublicKey};

    pub const USER: &str = "report";
    pub const PASSWORD: &str = "s3cret-pass";

    pub fn private_key(seed: u8) -> PrivateKey {
        PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))
    }

    /// A minimal SSH server: password or one client key, and `direct-tcpip` forwarding.
    #[derive(Clone)]
    struct TestServer {
        client_key: PublicKey,
    }

    impl ServerHandler for TestServer {
        type Error = russh::Error;

        async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
            Ok(if user == USER && password == PASSWORD {
                Auth::Accept
            } else {
                Auth::reject()
            })
        }

        async fn auth_publickey(
            &mut self,
            user: &str,
            key: VerifiedPublicKey<'_>,
        ) -> Result<Auth, Self::Error> {
            Ok(
                if user == USER && same_key(key.public_key, &self.client_key) {
                    Auth::Accept
                } else {
                    Auth::reject()
                },
            )
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            channel: russh::Channel<russh::server::Msg>,
            host: &str,
            port: u32,
            _originator_address: &str,
            _originator_port: u32,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            let Ok(mut target) =
                tokio::net::TcpStream::connect((host.to_owned(), port as u16)).await
            else {
                drop(reply);
                return Ok(());
            };
            reply.accept().await;
            tokio::spawn(async move {
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut target).await;
            });
            Ok(())
        }
    }

    pub struct Fixture {
        pub ssh_port: u16,
        pub echo_port: u16,
        pub host_key: PublicKey,
        /// Every accepted SSH connection, so a test can cut them all.
        pub sessions: Arc<StdMutex<Vec<tokio::task::AbortHandle>>>,
    }

    /// Starts an echo server and an SSH server in front of it.
    pub async fn fixture(client_key: PublicKey) -> Fixture {
        let echo = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let echo_port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = echo.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let (mut r, mut w) = socket.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });

        let host = private_key(42);
        let host_key = host.public_key().clone();
        let config = Arc::new(russh::server::Config {
            keys: vec![host],
            auth_rejection_time: Duration::from_millis(10),
            ..Default::default()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ssh_port = listener.local_addr().unwrap().port();
        let sessions = Arc::new(StdMutex::new(Vec::new()));
        let tracked = sessions.clone();
        let server = TestServer { client_key };
        tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    break;
                };
                let (config, handler) = (config.clone(), server.clone());
                let task = tokio::spawn(async move {
                    if let Ok(session) = russh::server::run_stream(config, socket, handler).await {
                        let _ = session.await;
                    }
                });
                tracked.lock().unwrap().push(task.abort_handle());
            }
        });
        Fixture {
            ssh_port,
            echo_port,
            host_key,
            sessions,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use russh::keys::ssh_key::public::{Ed25519PublicKey, KeyData};

    fn test_key(byte: u8) -> PublicKey {
        PublicKey::from(KeyData::Ed25519(Ed25519PublicKey([byte; 32])))
    }

    #[test]
    fn keys_round_trip_and_fingerprint_like_openssh() {
        let key = test_key(7);
        let line = encode_key(&key).unwrap();
        assert!(line.starts_with("ssh-ed25519 "));
        assert!(same_key(&decode_key(&line).unwrap(), &key));
        assert!(!same_key(&key, &test_key(8)));
        assert!(fingerprint(&key).starts_with("SHA256:"));
        let mut commented = key.clone();
        commented.set_comment("someone@laptop");
        assert!(same_key(&key, &commented));
    }

    #[test]
    fn hosts_are_normalised() {
        assert_eq!(
            normalise_host(" Bastion.Example.COM "),
            "bastion.example.com"
        );
        assert_eq!(normalise_host("[::1]"), "::1");
    }

    #[test]
    fn unreadable_saved_keys_are_ignored() {
        assert!(decode_key("not a key").is_none());
    }

    #[tokio::test]
    async fn missing_key_file_is_a_clear_error() {
        let err = load_key("Z:\\definitely\\missing_key", &SecretString::from(""))
            .await
            .err()
            .unwrap();
        assert_eq!(err.category, ErrorCategory::SshAuthFailed);
    }

    /* ------------------------- end to end, against an in-process server ------------------------- */

    use super::testing::{PASSWORD, USER, fixture, private_key};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn settings(port: u16, auth: SshAuthMethod, key_path: &str) -> SshTarget {
        SshTarget {
            host: "127.0.0.1".into(),
            port,
            username: USER.into(),
            auth,
            key_path: key_path.into(),
        }
    }

    fn tunnel(target: SshTarget, secret: &str, known_key: Option<PublicKey>) -> Tunnel {
        Tunnel::new(
            target,
            SshAccess {
                secret: SecretString::from(secret),
                known_key,
            },
            Duration::from_secs(5),
        )
    }

    async fn echo_round_trip(stream: &mut TunnelStream, message: &[u8]) {
        stream.write_all(message).await.unwrap();
        stream.flush().await.unwrap();
        let mut back = vec![0; message.len()];
        stream.read_exact(&mut back).await.unwrap();
        assert_eq!(back, message);
    }

    #[tokio::test]
    async fn first_contact_asks_the_user_to_confirm_the_key() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            PASSWORD,
            None,
        );
        let err = t
            .open_stream("127.0.0.1", fx.echo_port)
            .await
            .err()
            .unwrap();
        assert_eq!(err.category, ErrorCategory::SshHostKeyUnknown);
        let prompt = err.ssh_host_key.unwrap();
        assert_eq!(prompt.fingerprint, fingerprint(&fx.host_key));
        assert_eq!(prompt.port, fx.ssh_port);
        assert!(prompt.previous_fingerprint.is_none());
        // What is saved after "Trust" is exactly the key that was shown.
        assert!(same_key(
            &decode_key(&prompt.public_key).unwrap(),
            &fx.host_key
        ));
    }

    #[tokio::test]
    async fn a_different_key_is_refused_as_possible_interception() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let pinned = test_key(9);
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            PASSWORD,
            Some(pinned.clone()),
        );
        let err = t
            .open_stream("127.0.0.1", fx.echo_port)
            .await
            .err()
            .unwrap();
        assert_eq!(err.category, ErrorCategory::SshHostKeyChanged);
        let prompt = err.ssh_host_key.unwrap();
        assert_eq!(prompt.previous_fingerprint, Some(fingerprint(&pinned)));
        assert_eq!(prompt.fingerprint, fingerprint(&fx.host_key));
    }

    #[tokio::test]
    async fn wrong_password_is_rejected() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            "not-it",
            Some(fx.host_key.clone()),
        );
        let err = t
            .open_stream("127.0.0.1", fx.echo_port)
            .await
            .err()
            .unwrap();
        assert_eq!(err.category, ErrorCategory::SshAuthFailed);
        assert!(!err.message.contains("not-it"));
    }

    #[tokio::test]
    async fn password_tunnel_carries_data_and_shares_one_session() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            PASSWORD,
            Some(fx.host_key.clone()),
        );
        let mut a = t.open_stream("127.0.0.1", fx.echo_port).await.unwrap();
        let mut b = t.open_stream("127.0.0.1", fx.echo_port).await.unwrap();
        echo_round_trip(&mut a, b"first channel").await;
        echo_round_trip(&mut b, b"second channel").await;
        assert_eq!(
            fx.sessions.lock().unwrap().len(),
            1,
            "channels share one SSH session"
        );
        t.close().await;
    }

    #[tokio::test]
    async fn key_file_tunnel_works_and_wrong_key_is_rejected() {
        let client = private_key(1);
        let fx = fixture(client.public_key().clone()).await;
        let dir = std::env::temp_dir().join(format!("intalix-ssh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("id_ed25519");
        let bad = dir.join("other_ed25519");
        let ending = russh::keys::ssh_key::LineEnding::LF;
        std::fs::write(&good, client.to_openssh(ending).unwrap().as_bytes()).unwrap();
        std::fs::write(&bad, private_key(2).to_openssh(ending).unwrap().as_bytes()).unwrap();

        let ok = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Key, good.to_str().unwrap()),
            "",
            Some(fx.host_key.clone()),
        );
        let mut stream = ok.open_stream("127.0.0.1", fx.echo_port).await.unwrap();
        echo_round_trip(&mut stream, b"over a key").await;
        ok.close().await;

        let rejected = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Key, bad.to_str().unwrap()),
            "",
            Some(fx.host_key.clone()),
        );
        let err = rejected
            .open_stream("127.0.0.1", fx.echo_port)
            .await
            .err()
            .unwrap();
        assert_eq!(err.category, ErrorCategory::SshAuthFailed);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reconnects_after_the_session_drops() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            PASSWORD,
            Some(fx.host_key.clone()),
        );
        let mut first = t.open_stream("127.0.0.1", fx.echo_port).await.unwrap();
        echo_round_trip(&mut first, b"before").await;

        // The server side goes away (network change, laptop sleep, server restart).
        for session in fx.sessions.lock().unwrap().drain(..) {
            session.abort();
        }
        drop(first);
        tokio::time::sleep(Duration::from_millis(200)).await;

        let mut again = t.open_stream("127.0.0.1", fx.echo_port).await.unwrap();
        echo_round_trip(&mut again, b"after reconnect").await;
        t.close().await;
    }

    #[tokio::test]
    async fn unreachable_database_behind_the_server_is_explained() {
        let fx = fixture(private_key(1).public_key().clone()).await;
        let t = tunnel(
            settings(fx.ssh_port, SshAuthMethod::Password, ""),
            PASSWORD,
            Some(fx.host_key.clone()),
        );
        // Nothing listens on port 1 of the SSH server.
        let err = t.open_stream("127.0.0.1", 1).await.err().unwrap();
        assert_eq!(err.category, ErrorCategory::SshFailed);
        assert!(err.message.contains("127.0.0.1:1"));
        t.close().await;
    }

    #[tokio::test]
    async fn closed_ssh_port_is_a_clear_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let t = tunnel(settings(port, SshAuthMethod::Password, ""), PASSWORD, None);
        let err = t.open_stream("127.0.0.1", 5432).await.err().unwrap();
        assert_eq!(err.category, ErrorCategory::SshFailed);
    }
}
