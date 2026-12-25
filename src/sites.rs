//! Websites served by the managed standalone Nginx: config validation and rendering
//! ([`nginx`]) and the transactional apply that writes, tests and reloads it ([`apply`]).

pub mod apply;
pub mod nginx;
