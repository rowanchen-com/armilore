//! Websites served by the managed standalone or system Nginx: validated presets
//! ([`presets`]), config validation and rendering ([`nginx`]), and transactional apply
//! with automatic rollback ([`apply`]).

pub mod apply;
pub mod nginx;
pub mod presets;
pub mod workbench;
