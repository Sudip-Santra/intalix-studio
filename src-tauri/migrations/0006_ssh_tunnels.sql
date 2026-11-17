-- SSH tunnels. Settings live on the connection; the SSH password or key passphrase lives in
-- Windows Credential Manager like the database password (never here).
ALTER TABLE connection_profiles ADD COLUMN ssh_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE connection_profiles ADD COLUMN ssh_host TEXT NOT NULL DEFAULT '';
ALTER TABLE connection_profiles ADD COLUMN ssh_port INTEGER NOT NULL DEFAULT 22 CHECK (ssh_port BETWEEN 1 AND 65535);
ALTER TABLE connection_profiles ADD COLUMN ssh_username TEXT NOT NULL DEFAULT '';
ALTER TABLE connection_profiles ADD COLUMN ssh_auth TEXT NOT NULL DEFAULT 'key' CHECK (ssh_auth IN ('key', 'password'));
ALTER TABLE connection_profiles ADD COLUMN ssh_key_path TEXT NOT NULL DEFAULT '';
ALTER TABLE connection_profiles ADD COLUMN has_stored_ssh_secret INTEGER NOT NULL DEFAULT 0;

-- SSH server keys the user has confirmed, one per host and port (like OpenSSH known_hosts).
-- A connection is refused when the server presents any other key.
CREATE TABLE ssh_host_keys (
    host       TEXT    NOT NULL,
    port       INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    public_key TEXT    NOT NULL,
    trusted_at TEXT    NOT NULL,
    PRIMARY KEY (host, port)
);
