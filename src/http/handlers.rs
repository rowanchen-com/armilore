//! Route handlers, one module per API domain. A handler extracts the request, declares its
//! auth policy with an extractor, calls the domain module and shapes the JSON response.

pub mod apps;
pub mod auth;
pub mod backups;
pub mod certificates;
pub mod containers;
pub mod databases;
pub mod files;
pub mod firewall;
pub mod logs;
pub mod mcp;
pub mod members;
pub mod monitor;
pub mod nodes;
pub mod panel;
pub mod schedules;
pub mod tasks;
pub mod terminal;
pub mod tokens;
pub mod websites;
