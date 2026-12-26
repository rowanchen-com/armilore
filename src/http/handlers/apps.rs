//! App Store HTTP handler facade organized by responsibility:
//! - [`store`]: catalog listing, sync settings, logos, README details, read-only configs
//! - [`install`]: multi-instance installation & container reconfiguration
//! - [`operate`]: lifecycle actions, operator grants, uninstall dependency check
//! - [`native`]: deep native software workbench endpoints
//! - [`preferences`]: home pinning & instance ordering

pub(crate) use operate::check_instance_removal;
mod install;
mod native;
mod operate;
mod preferences;
mod store;

pub use install::{InstallAppRequest, install_app, update_app_config, update_installed_config};
pub use native::{
    clear_native_log, get_native_profile, get_native_usage, instance_logs, save_native_config,
    save_native_tune,
};
pub(super) use operate::enqueue_instance;
pub use operate::{OperateAppRequest, delete_check, operate_app, operate_installed};
pub use preferences::{save_installed_order, save_order, save_preference, set_installed_home};
pub use store::{
    app_detail, app_logo, get_app_config, get_installed_config, get_store_settings, host_limits,
    list_apps, list_installed, sync_app_store, update_store_settings,
};
