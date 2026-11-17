//! PostgreSQL adapter: everything specific to talking to customer databases.

pub mod connect;
pub mod decode;
pub mod errors;
pub mod introspect;
pub mod policy;
pub mod query;
pub mod ssh;
pub mod tls;
pub mod values;
pub mod variables;

#[cfg(test)]
mod integration_tests;
