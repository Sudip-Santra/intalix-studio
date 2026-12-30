//! Connection secrets: the database password, and the SSH password or key passphrase of a
//! connection that uses an SSH tunnel.
//!
//! - "Remember password" → Windows Credential Manager, with Local persistence so the secret
//!   stays on this machine and does not roam with a domain profile. On a Mac: the login
//!   Keychain.
//! - Otherwise → kept in memory for this session only, wiped when the app exits.
//!
//! Secrets never touch SQLite, logs, error messages or anything sent back to the UI.

use std::collections::HashMap;
use std::sync::Mutex;

use secrecy::{ExposeSecret, SecretString};

use crate::error::{AppError, AppResult, ErrorCategory};

const SERVICE: &str = "Intalix Studio";

/// The system's credential store, as named in error messages.
#[cfg(not(target_os = "macos"))]
const STORE_NAME: &str = "Windows Credential Manager";
#[cfg(target_os = "macos")]
const STORE_NAME: &str = "macOS Keychain";

#[cfg(not(target_os = "macos"))]
const STORE_HINT: &str = "Check that Credential Manager is available for your Windows account.";
#[cfg(target_os = "macos")]
const STORE_HINT: &str =
    "Check that your login keychain is unlocked, and allow Intalix Studio if macOS asks.";

/// Options for each entry. The Keychain store rejects options it does not know.
#[cfg(not(target_os = "macos"))]
const ENTRY_OPTIONS: &[(&str, &str)] = &[("persistence", "Local")];
#[cfg(target_os = "macos")]
const ENTRY_OPTIONS: &[(&str, &str)] = &[];

/// Which secret of a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretKind {
    /// The database user's password.
    Database,
    /// The SSH password, or the private key's passphrase.
    Ssh,
}

pub struct Secrets {
    /// Session-only secrets, keyed by Credential Manager account name.
    session: Mutex<HashMap<String, SecretString>>,
}

fn account(kind: SecretKind, profile_id: &str) -> String {
    match kind {
        SecretKind::Database => format!("connection:{profile_id}"),
        SecretKind::Ssh => format!("ssh:{profile_id}"),
    }
}

fn credential_error(action: &str, error: impl std::fmt::Display) -> AppError {
    tracing::error!(%action, %error, "credential store failure");
    AppError::new(
        ErrorCategory::CredentialError,
        format!("{STORE_NAME} could not {action} the password."),
    )
    .with_hint(STORE_HINT)
}

/// Registers the system credential store as the default keyring backend.
pub fn init_credential_store() -> AppResult<()> {
    #[cfg(windows)]
    {
        let store =
            windows_native_keyring_store::Store::new().map_err(|e| credential_error("open", e))?;
        keyring_core::set_default_store(store);
    }
    #[cfg(target_os = "macos")]
    {
        let store = apple_native_keyring_store::keychain::Store::new()
            .map_err(|e| credential_error("open", e))?;
        keyring_core::set_default_store(store);
    }
    Ok(())
}

fn entry(account: &str) -> AppResult<keyring_core::Entry> {
    let modifiers = ENTRY_OPTIONS.iter().copied().collect::<HashMap<_, _>>();
    keyring_core::Entry::new_with_modifiers(SERVICE, account, &modifiers)
        .map_err(|e| credential_error("access", e))
}

impl Secrets {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(HashMap::new()),
        }
    }

    fn session(&self) -> std::sync::MutexGuard<'_, HashMap<String, SecretString>> {
        self.session
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Stores a secret: persistently when `remember`, otherwise for this session only.
    /// Switching `remember` off deletes any persisted copy.
    pub fn store_kind(
        &self,
        kind: SecretKind,
        profile_id: &str,
        secret: &SecretString,
        remember: bool,
    ) -> AppResult<()> {
        let account = account(kind, profile_id);
        if remember {
            entry(&account)?
                .set_password(secret.expose_secret())
                .map_err(|e| credential_error("save", e))?;
            self.session().remove(&account);
        } else {
            delete_persisted(&account)?;
            self.session().insert(account, secret.clone());
        }
        Ok(())
    }

    /// A secret from this session or Credential Manager.
    pub fn get_kind(&self, kind: SecretKind, profile_id: &str) -> AppResult<Option<SecretString>> {
        let account = account(kind, profile_id);
        if let Some(secret) = self.session().get(&account) {
            return Ok(Some(secret.clone()));
        }
        match entry(&account)?.get_password() {
            Ok(secret) => Ok(Some(SecretString::from(secret))),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(credential_error("read", e)),
        }
    }

    /// Removes a secret from this session and from Credential Manager.
    pub fn forget_kind(&self, kind: SecretKind, profile_id: &str) -> AppResult<()> {
        let account = account(kind, profile_id);
        self.session().remove(&account);
        delete_persisted(&account)
    }

    /* The database password, as before SSH secrets existed. */

    pub fn store(
        &self,
        profile_id: &str,
        password: &SecretString,
        remember: bool,
    ) -> AppResult<()> {
        self.store_kind(SecretKind::Database, profile_id, password, remember)
    }

    pub fn get(&self, profile_id: &str) -> AppResult<Option<SecretString>> {
        self.get_kind(SecretKind::Database, profile_id)
    }

    pub fn require(&self, profile_id: &str) -> AppResult<SecretString> {
        self.get(profile_id)?.ok_or_else(|| {
            AppError::new(
                ErrorCategory::AuthenticationFailed,
                "No password is saved for this connection.",
            )
            .with_hint("Open the connection, enter the password and connect again.")
        })
    }

    /// Removes every secret of a connection.
    pub fn forget(&self, profile_id: &str) -> AppResult<()> {
        self.forget_kind(SecretKind::Database, profile_id)?;
        self.forget_kind(SecretKind::Ssh, profile_id)
    }
}

fn delete_persisted(account: &str) -> AppResult<()> {
    match entry(account)?.delete_credential() {
        Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
        Err(e) => Err(credential_error("delete", e)),
    }
}
