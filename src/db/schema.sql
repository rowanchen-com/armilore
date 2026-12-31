-- Panel access and audit

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    enabled INTEGER NOT NULL DEFAULT 1,
    mfa_enabled INTEGER NOT NULL DEFAULT 0,
    mfa_secret TEXT NOT NULL DEFAULT '',
    mfa_recovery TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    client_ip TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE pending_mfa (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL,
    secret TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE login_failures (
    ip TEXT NOT NULL,
    at INTEGER NOT NULL
);
CREATE INDEX login_failures_time ON login_failures(at);

CREATE TABLE panel_login_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL DEFAULT '',
    client_ip TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'success',
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_panel_login_logs_created ON panel_login_logs(created_at DESC);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('read', 'metrics', 'admin')),
    token_hash TEXT NOT NULL UNIQUE,
    last_used_at INTEGER,
    created_at INTEGER NOT NULL,
    member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER NOT NULL DEFAULT 0,
    allowed_ips TEXT NOT NULL DEFAULT '',
    last_used_ip TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mcp_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    tools_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER NOT NULL,
    last_used_at INTEGER,
    created_at INTEGER NOT NULL
);

CREATE TABLE mcp_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_id INTEGER NOT NULL,
    key_name TEXT NOT NULL,
    actor TEXT NOT NULL,
    tool TEXT NOT NULL,
    status TEXT NOT NULL,
    client_ip TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE operation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL DEFAULT '',
    auth_type TEXT NOT NULL DEFAULT 'session',
    client_ip TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'success',
    created_at INTEGER NOT NULL
);

-- Applications and permissions

CREATE TABLE app_installs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package TEXT NOT NULL,
    name TEXT NOT NULL UNIQUE,
    deployment TEXT NOT NULL CHECK (deployment IN ('standalone', 'container')),
    version TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '{}',
    advanced_json TEXT NOT NULL DEFAULT '{}',
    compose_yaml TEXT NOT NULL DEFAULT '',
    web_ui TEXT NOT NULL DEFAULT '',
    service_status TEXT NOT NULL DEFAULT 'unknown',
    home_position INTEGER UNIQUE CHECK (home_position > 0),
    sort_order INTEGER NOT NULL DEFAULT 0,
    installed_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    app_name TEXT NOT NULL DEFAULT '',
    app_group TEXT NOT NULL DEFAULT '',
    app_kind TEXT NOT NULL DEFAULT '',
    install_dir TEXT NOT NULL DEFAULT '',
    last_probed_at INTEGER NOT NULL DEFAULT 0,
    bundle_digest TEXT NOT NULL CHECK (length(bundle_digest) = 64),
    management_digest TEXT CHECK (length(management_digest) = 64),
    fastcgi_binding TEXT GENERATED ALWAYS AS (
        CASE WHEN fastcgi_socket <> '' THEN 'managed:' || version || ':' || id END
    ) VIRTUAL UNIQUE,
    fastcgi_socket TEXT NOT NULL DEFAULT '',
    ignored_update TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_app_installs_pkg ON app_installs(package);

CREATE TABLE app_selections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package TEXT NOT NULL,
    field TEXT NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    selection TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(package,field,name)
);

CREATE TABLE app_grants (
    member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    install_id INTEGER NOT NULL REFERENCES app_installs(id) ON DELETE CASCADE,
    PRIMARY KEY(member_id,install_id)
);

-- Websites, certificates and database connections

CREATE TABLE website_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    is_default INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_website_groups_default ON website_groups(is_default) WHERE is_default=1;

CREATE TABLE websites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    primary_domain TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    site_type TEXT NOT NULL DEFAULT 'static',
    enabled INTEGER NOT NULL DEFAULT 1,
    remark TEXT NOT NULL DEFAULT '',
    spec_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    custom_config TEXT NOT NULL DEFAULT '',
    group_id INTEGER REFERENCES website_groups(id) ON DELETE RESTRICT,
    expires_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_websites_group ON websites(group_id);
CREATE UNIQUE INDEX idx_websites_fastcgi_pool
    ON websites(json_extract(spec_json,'$.php'), json_extract(spec_json,'$.fastcgi_pool'))
    WHERE site_type='php' AND json_extract(spec_json,'$.fastcgi_pool') <> '';

CREATE TABLE certificates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    domains_json TEXT NOT NULL DEFAULT '[]',
    issuer TEXT NOT NULL DEFAULT '',
    fingerprint TEXT NOT NULL DEFAULT '',
    not_before INTEGER NOT NULL DEFAULT 0,
    not_after INTEGER NOT NULL DEFAULT 0,
    cert_pem TEXT NOT NULL DEFAULT '',
    key_pem TEXT NOT NULL DEFAULT '',
    bound_panel INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE website_applications (
    website_id INTEGER PRIMARY KEY REFERENCES websites(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'draft',
    config_path TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    applied_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    certificate_fingerprint TEXT NOT NULL DEFAULT ''
);

CREATE TABLE acme_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'letsencrypt',
    directory_url TEXT NOT NULL,
    key_pem TEXT NOT NULL,
    account_url TEXT NOT NULL DEFAULT '',
    eab_kid TEXT NOT NULL DEFAULT '',
    eab_hmac TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);

CREATE TABLE acme_dns_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    credentials_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);

CREATE TABLE acme_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    certificate_id INTEGER NOT NULL DEFAULT 0,
    account_id INTEGER NOT NULL,
    dns_provider_id INTEGER NOT NULL DEFAULT 0,
    domains_json TEXT NOT NULL DEFAULT '[]',
    challenge_type TEXT NOT NULL DEFAULT 'http01',
    auto_renew INTEGER NOT NULL DEFAULT 1,
    renew_before_days INTEGER NOT NULL DEFAULT 30,
    status TEXT NOT NULL DEFAULT 'pending',
    last_error TEXT NOT NULL DEFAULT '',
    last_attempt_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_task_id INTEGER NOT NULL DEFAULT 0,
    pending_sites TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE database_profiles (
    name TEXT PRIMARY KEY,
    engine TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    username TEXT NOT NULL,
    password TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Host resources and remote nodes

CREATE TABLE terminal_libraries (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL
);

CREATE TABLE file_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);

CREATE TABLE firewall_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    port TEXT NOT NULL,
    protocol TEXT NOT NULL DEFAULT 'tcp',
    action TEXT NOT NULL DEFAULT 'allow',
    source TEXT NOT NULL DEFAULT '0.0.0.0/0',
    comment TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    backend TEXT NOT NULL DEFAULT '',
    marker TEXT NOT NULL DEFAULT '',
    zone TEXT NOT NULL DEFAULT ''
);

CREATE TABLE firewall_ip_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    address TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT 'deny',
    comment TEXT NOT NULL DEFAULT '',
    backend TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    marker TEXT NOT NULL DEFAULT '',
    zone TEXT NOT NULL DEFAULT ''
);

CREATE TABLE firewall_forwards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    protocol TEXT NOT NULL DEFAULT 'tcp',
    src_port INTEGER NOT NULL,
    target_ip TEXT NOT NULL,
    target_port INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    backend TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    marker TEXT NOT NULL DEFAULT '',
    zone TEXT NOT NULL DEFAULT ''
);

CREATE TABLE host_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 22,
    ssh_user TEXT NOT NULL DEFAULT 'root',
    endpoint TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'unknown',
    latency_ms INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER NOT NULL DEFAULT 0,
    agent_status TEXT NOT NULL DEFAULT 'unknown',
    agent_latency_ms INTEGER NOT NULL DEFAULT 0,
    ssh_status TEXT NOT NULL DEFAULT 'unknown',
    ssh_latency_ms INTEGER NOT NULL DEFAULT 0,
    ssh_last_seen INTEGER NOT NULL DEFAULT 0,
    agent_endpoint TEXT NOT NULL DEFAULT ''
);

CREATE TABLE node_agent_tokens (
    node_id INTEGER PRIMARY KEY REFERENCES host_nodes(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    ca_pem TEXT NOT NULL,
    client_cert_pem TEXT NOT NULL,
    sealed_client_key TEXT NOT NULL,
    server_cert_pem TEXT NOT NULL,
    agent_version TEXT NOT NULL DEFAULT '',
    os_info TEXT NOT NULL DEFAULT '',
    last_heartbeat_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    sealed_token TEXT NOT NULL
);

-- Tasks and schedules

CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    output TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    finished_at INTEGER
);
CREATE INDEX tasks_running ON tasks(id) WHERE status='running';
CREATE INDEX tasks_completed ON tasks(finished_at DESC, id DESC) WHERE status<>'running';

CREATE TABLE task_owners (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    install_id INTEGER NOT NULL,
    FOREIGN KEY(member_id,install_id) REFERENCES app_grants(member_id,install_id) ON DELETE CASCADE
);

CREATE TABLE task_archives (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    install_id INTEGER NOT NULL REFERENCES app_installs(id) ON DELETE CASCADE,
    revision TEXT NOT NULL
);
CREATE INDEX idx_task_archive_install ON task_archives(install_id);

CREATE TABLE task_checkpoints (
    task_id INTEGER PRIMARY KEY,
    payload_json TEXT NOT NULL DEFAULT '{}',
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 3,
    recoverable INTEGER NOT NULL DEFAULT 0,
    snapshot_dir TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    retried_by INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    expression TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('backup','verify','object_backup','http','shell','log_cleanup','cert_renew')),
    target TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    retain INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    active_from INTEGER NOT NULL DEFAULT 0,
    storage_id INTEGER NOT NULL DEFAULT 0,
    backup_scope TEXT NOT NULL DEFAULT '',
    database_name TEXT NOT NULL DEFAULT '',
    website_id INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    install_id INTEGER NOT NULL DEFAULT 0,
    directory_excludes TEXT NOT NULL DEFAULT '',
    directory_identity TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    project_revision TEXT NOT NULL DEFAULT '',
    local_retain INTEGER NOT NULL DEFAULT -1,
    website_database TEXT,
    include_site_databases INTEGER NOT NULL DEFAULT 0,
    native_database TEXT,
    CHECK ((backup_scope = 'website') = (website_id > 0)),
    CHECK ((backup_scope = 'app') = (install_id > 0))
);

CREATE TABLE schedule_runs (
    schedule_id INTEGER NOT NULL,
    minute INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    schedule_revision INTEGER NOT NULL DEFAULT 0,
    superseded INTEGER NOT NULL DEFAULT 0,
    notifiable INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(schedule_id, minute)
);
CREATE INDEX idx_schedule_runs_history ON schedule_runs(schedule_id, task_id DESC);
CREATE INDEX idx_schedule_runs_task ON schedule_runs(task_id);

CREATE TABLE schedule_scripts (
    schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    payload TEXT NOT NULL
);

CREATE TABLE schedule_http_requests (
    schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    payload TEXT NOT NULL
);

CREATE TABLE schedule_site_targets (
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    group_id INTEGER REFERENCES website_groups(id) ON DELETE RESTRICT,
    website_id INTEGER,
    label TEXT NOT NULL,
    CHECK ((group_id IS NULL) <> (website_id IS NULL)),
    UNIQUE(schedule_id,group_id),
    UNIQUE(schedule_id,website_id)
);
CREATE INDEX idx_schedule_site_groups ON schedule_site_targets(group_id);

CREATE TABLE schedule_database_targets (
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    profile TEXT NOT NULL REFERENCES database_profiles(name) ON DELETE RESTRICT,
    database_name TEXT NOT NULL,
    PRIMARY KEY(schedule_id,profile,database_name)
);
CREATE INDEX idx_schedule_database_profile ON schedule_database_targets(profile);

-- Backups and restore records

CREATE TABLE backup_artifacts (
    name TEXT PRIMARY KEY,
    schedule_id INTEGER NOT NULL,
    digest TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX artifacts_source ON backup_artifacts(schedule_id, created_at);

CREATE TABLE backup_targets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    endpoint TEXT NOT NULL DEFAULT '',
    bucket TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '',
    prefix TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    secret TEXT NOT NULL DEFAULT '',
    extra_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE backup_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    target_name TEXT NOT NULL,
    storage_id INTEGER NOT NULL DEFAULT 0,
    filename TEXT NOT NULL,
    remote_path TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'success',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    source_ref TEXT NOT NULL DEFAULT '',
    restore_state TEXT NOT NULL DEFAULT '',
    restore_error TEXT NOT NULL DEFAULT '',
    restore_time INTEGER NOT NULL DEFAULT 0,
    safety_id INTEGER NOT NULL DEFAULT 0,
    database_name TEXT NOT NULL DEFAULT '',
    schedule_id INTEGER NOT NULL DEFAULT 0,
    website_id INTEGER NOT NULL DEFAULT 0,
    database_defaults TEXT,
    install_id INTEGER NOT NULL DEFAULT 0,
    app_version TEXT NOT NULL DEFAULT '',
    app_settings TEXT,
    directory_identity TEXT NOT NULL DEFAULT '',
    directory_excludes TEXT NOT NULL DEFAULT '',
    restored_directory TEXT NOT NULL DEFAULT '',
    project_revision TEXT NOT NULL DEFAULT '',
    resume_failed INTEGER NOT NULL DEFAULT 0,
    remote_checked_at INTEGER NOT NULL DEFAULT 0,
    remote_check_ok INTEGER NOT NULL DEFAULT 0,
    remote_check_task INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    local_released_at INTEGER NOT NULL DEFAULT 0,
    website_database TEXT,
    native_restore_target TEXT,
    native_inventory TEXT,
    native_restore_instance TEXT,
    CHECK ((scope = 'website') = (website_id > 0)),
    CHECK (scope <> 'website' OR source_ref <> ''),
    CHECK (scope <> 'native_database' OR (
        install_id > 0 AND database_name <> '' AND source_ref <> ''
        AND database_defaults IS NOT NULL AND native_inventory IS NOT NULL
    )),
    CHECK (scope <> 'app' OR (install_id > 0 AND app_version <> '' AND source_ref <> '' AND app_settings IS NOT NULL))
);
CREATE INDEX idx_backup_records_created ON backup_records(created_at DESC);
CREATE INDEX idx_backup_records_target ON backup_records(scope, target_name, database_name, id DESC);
CREATE INDEX idx_backup_records_website ON backup_records(website_id, id DESC) WHERE scope='website';
CREATE INDEX idx_backup_records_install ON backup_records(install_id, id DESC) WHERE scope='app';
CREATE INDEX idx_backup_check_task ON backup_records(remote_check_task) WHERE remote_check_task IS NOT NULL;
CREATE INDEX idx_backup_records_retention ON backup_records(schedule_id, storage_id, scope, id DESC);
CREATE INDEX idx_backup_records_safety ON backup_records(safety_id);

CREATE TABLE backup_task_records (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    record_id INTEGER NOT NULL REFERENCES backup_records(id) ON DELETE CASCADE
);
CREATE INDEX idx_backup_task_record ON backup_task_records(record_id);

CREATE TABLE manual_backup_sets (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    storage_id INTEGER NOT NULL,
    storage_revision INTEGER NOT NULL,
    include_site_databases INTEGER NOT NULL,
    sql_profile TEXT,
    retried_by INTEGER
);

CREATE TABLE schedule_backup_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    website_id INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    target TEXT NOT NULL,
    database_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    record_id INTEGER,
    retried_by INTEGER,
    detail TEXT NOT NULL DEFAULT '',
    website_database TEXT,
    native_archive TEXT,
    UNIQUE(task_id,website_id,target,database_name)
);
CREATE INDEX idx_schedule_result_record ON schedule_backup_results(record_id) WHERE record_id IS NOT NULL;

-- Monitoring and notifications

CREATE TABLE metric_samples (
    ts INTEGER PRIMARY KEY,
    cpu REAL NOT NULL,
    memory REAL NOT NULL,
    load REAL NOT NULL,
    download REAL NOT NULL,
    upload REAL NOT NULL,
    disk_read REAL NOT NULL,
    disk_write REAL NOT NULL
);

CREATE TABLE metric_devices (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('network','disk')),
    name TEXT NOT NULL,
    UNIQUE(kind,name)
);

CREATE TABLE device_samples (
    device_id INTEGER NOT NULL REFERENCES metric_devices(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL REFERENCES metric_samples(ts) ON DELETE CASCADE,
    input REAL NOT NULL,
    output REAL NOT NULL,
    PRIMARY KEY(device_id,ts)
) WITHOUT ROWID;
CREATE INDEX idx_device_ts ON device_samples(ts);

CREATE TABLE notification_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    origin TEXT NOT NULL,
    secret TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE schedule_notices (
    schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE RESTRICT,
    mode TEXT NOT NULL CHECK(mode IN ('failed','success','both','incident')),
    threshold INTEGER NOT NULL CHECK(threshold BETWEEN 1 AND 100),
    streak INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    revision INTEGER NOT NULL DEFAULT 1,
    name TEXT NOT NULL DEFAULT '',
    metric TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL DEFAULT 'gte',
    threshold REAL NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    hits INTEGER NOT NULL DEFAULT 1,
    clear_hits INTEGER NOT NULL DEFAULT 1,
    repeat_minutes INTEGER NOT NULL DEFAULT 0,
    repeat_limit INTEGER NOT NULL DEFAULT 3,
    silence_revision INTEGER NOT NULL DEFAULT 0,
    silence_until INTEGER NOT NULL DEFAULT 0,
    silence_by TEXT NOT NULL DEFAULT '',
    silence_note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE alert_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    metric TEXT NOT NULL,
    value REAL NOT NULL,
    threshold REAL NOT NULL,
    raised_at INTEGER NOT NULL,
    resolved_at INTEGER,
    rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
    name TEXT NOT NULL DEFAULT '',
    target TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL DEFAULT 'gte',
    extreme REAL,
    resolved_value REAL,
    reason TEXT NOT NULL DEFAULT '',
    ack_at INTEGER,
    ack_by TEXT,
    last_notified INTEGER,
    reminders INTEGER NOT NULL DEFAULT 0,
    trigger_samples TEXT,
    recovery_samples TEXT,
    silenced INTEGER NOT NULL DEFAULT 0,
    resume_pending INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_alert_open ON alert_events(rule_id, target) WHERE resolved_at IS NULL;
CREATE INDEX idx_alert_metric ON alert_events(metric, id);
CREATE INDEX idx_alert_resolved ON alert_events(resolved_at, id) WHERE resolved_at IS NOT NULL;

CREATE TABLE alert_subscriptions (
    rule_id INTEGER NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE RESTRICT,
    PRIMARY KEY(rule_id,channel_id)
) WITHOUT ROWID;

CREATE TABLE notification_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    schedule_id INTEGER REFERENCES schedules(id) ON DELETE CASCADE,
    alert_id INTEGER REFERENCES alert_events(id) ON DELETE CASCADE,
    alert_key TEXT,
    payload TEXT,
    channel_id INTEGER REFERENCES notification_channels(id) ON DELETE SET NULL,
    channel_name TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    event TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '',
    next_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL,
    superseded INTEGER NOT NULL DEFAULT 0,
    CHECK((task_id IS NOT NULL AND schedule_id IS NOT NULL AND alert_id IS NULL AND alert_key IS NULL AND payload IS NULL) OR (task_id IS NULL AND schedule_id IS NULL AND alert_id IS NOT NULL AND alert_key IS NOT NULL AND payload IS NOT NULL))
);
CREATE INDEX idx_notifications_due ON notification_deliveries(next_at, id) WHERE state='queued';
CREATE INDEX idx_notifications_schedule ON notification_deliveries(schedule_id, state, id);
CREATE INDEX idx_notifications_alert ON notification_deliveries(alert_id, id);
CREATE INDEX idx_notifications_stream ON notification_deliveries(alert_key, state, id) WHERE alert_key IS NOT NULL;

-- Monitoring starts with three inactive rules. Activation is explicit.
INSERT INTO alert_rules (metric, threshold) VALUES ('cpu', 90), ('disk', 90), ('memory', 90);

CREATE TRIGGER schedules_revision AFTER UPDATE ON schedules
WHEN OLD.revision = NEW.revision
BEGIN
  UPDATE schedules SET revision=OLD.revision+1 WHERE id=NEW.id;
END;

CREATE TRIGGER schedule_notification AFTER UPDATE OF status ON tasks
WHEN OLD.status='running' AND NEW.status IN ('success','failed','partial','interrupted','cancelled')
BEGIN
  INSERT INTO notification_deliveries(task_id,schedule_id,channel_id,channel_name,
    event_id,event,failures,updated_at)
  SELECT NEW.id,n.schedule_id,c.id,c.name,lower(hex(randomblob(16))),
     CASE WHEN NEW.status='success' AND n.mode='incident' THEN 'recovered' ELSE NEW.status END,
     CASE WHEN NEW.status IN ('success','cancelled') THEN n.streak ELSE n.streak+1 END,unixepoch()
  FROM schedule_runs r JOIN schedule_notices n ON n.schedule_id=r.schedule_id
    JOIN notification_channels c ON c.id=n.channel_id
  WHERE r.task_id=NEW.id AND r.notifiable=1 AND (
     n.mode='both' OR
     (NEW.status='success' AND (n.mode='success' OR (n.mode='incident' AND n.streak>=n.threshold))) OR
     (NEW.status IN ('partial','failed','interrupted') AND
        ((n.mode='incident' AND n.streak+1=n.threshold) OR
         (n.mode='failed' AND n.streak+1>=n.threshold)))
  );
  UPDATE schedule_notices SET streak=CASE
     WHEN NEW.status='cancelled' THEN streak
     WHEN NEW.status='success' THEN 0 ELSE streak+1 END
  WHERE schedule_id=(SELECT schedule_id FROM schedule_runs WHERE task_id=NEW.id AND notifiable=1);
END;
