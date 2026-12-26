import type { MessageKey, Translate } from '@/lib/i18n';

export type WorkbenchTab = 'status' | 'tune' | 'config' | 'extensions' | 'tools' | 'logs';

export interface TuneFieldDef {
  key: string;
  label: string;
  type: 'text' | 'select' | 'textarea' | 'password';
  placeholder?: string;
  options?: { label: string; value: string }[];
}

export interface TuneGroupDef {
  id: string;
  label: string;
  fields: TuneFieldDef[];
}

export const SERVICE_ACTION_IDS = ['start', 'reload', 'restart', 'stop'] as const;

export const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

export function getTuneSchema(appId: string, t: Translate): TuneGroupDef[] {
  if (appId === 'nginx') {
    const onOff = [
      { label: 'on', value: 'on' },
      { label: 'off', value: 'off' },
    ];
    const onOffAlways = [...onOff, { label: 'always', value: 'always' }];
    return [
      {
        id: 'general',
        label: t('tune.General'),
        fields: [
          {
            key: 'worker_processes',
            label: t('tune.Workers'),
            type: 'text',
            placeholder: 'auto',
          },
          {
            key: 'worker_connections',
            label: t('tune.ConnectionLimit'),
            type: 'text',
            placeholder: '65535',
          },
          {
            key: 'keepalive_timeout',
            label: t('tune.KeepAliveTimeout'),
            type: 'text',
            placeholder: '60',
          },
          {
            key: 'client_max_body_size',
            label: t('tune.UploadLimit'),
            type: 'text',
            placeholder: '100m',
          },
          {
            key: 'client_body_buffer_size',
            label: t('tune.BodyBuffer'),
            type: 'text',
            placeholder: '16k',
          },
          {
            key: 'client_header_buffer_size',
            label: t('tune.HeaderBuffer'),
            type: 'text',
            placeholder: '32k',
          },
          {
            key: 'server_names_hash_bucket_size',
            label: t('tune.NameHashBucket'),
            type: 'text',
            placeholder: '512',
          },
          {
            key: 'server_tokens',
            label: t('tune.ShowVersion'),
            type: 'select',
            options: onOff,
          },
        ],
      },
      {
        id: 'gzip',
        label: t('tune.GzipCompression'),
        fields: [
          { key: 'gzip', label: t('tune.EnableGzip'), type: 'select', options: onOff },
          {
            key: 'gzip_min_length',
            label: t('tune.MinimumSize'),
            type: 'text',
            placeholder: '1k',
          },
          {
            key: 'gzip_comp_level',
            label: t('tune.Level19'),
            type: 'text',
            placeholder: '6',
          },
          { key: 'gzip_vary', label: t('tune.VaryHeader'), type: 'select', options: onOff },
          {
            key: 'gzip_proxied',
            label: t('tune.ProxyCompression'),
            type: 'text',
            placeholder: 'any',
          },
          {
            key: 'gzip_types',
            label: t('tune.MIMETypes'),
            type: 'text',
            placeholder: 'text/plain application/json ...',
          },
        ],
      },
      {
        id: 'brotli',
        label: 'Brotli / Zstd',
        fields: [
          { key: 'brotli', label: t('tune.EnableBrotli'), type: 'select', options: onOff },
          {
            key: 'brotli_comp_level',
            label: t('tune.BrotliLevel011'),
            type: 'text',
            placeholder: '6',
          },
          {
            key: 'brotli_static',
            label: t('tune.StaticBrotli'),
            type: 'select',
            options: onOffAlways,
          },
          { key: 'zstd', label: t('tune.EnableZstd'), type: 'select', options: onOff },
          {
            key: 'zstd_comp_level',
            label: t('tune.ZstdLevel122'),
            type: 'text',
            placeholder: '10',
          },
          { key: 'zstd_static', label: t('tune.StaticZstd'), type: 'select', options: onOffAlways },
        ],
      },
    ];
  }
  if (appId === 'php') {
    const onOff = [
      { label: 'On', value: 'On' },
      { label: 'Off', value: 'Off' },
    ];
    return [
      {
        id: 'general',
        label: t('tune.GeneralAndUploads'),
        fields: [
          {
            key: 'date_timezone',
            label: t('tune.Timezone'),
            type: 'text',
            placeholder: 'Asia/Shanghai',
          },
          {
            key: 'short_open_tag',
            label: t('tune.ShortTags'),
            type: 'select',
            options: onOff,
          },
          {
            key: 'display_errors',
            label: t('tune.DisplayErrors'),
            type: 'select',
            options: onOff,
          },
          {
            key: 'upload_max_filesize',
            label: t('tune.UploadFileLimit'),
            type: 'text',
            placeholder: '50M',
          },
          {
            key: 'post_max_size',
            label: t('tune.POSTSizeLimit'),
            type: 'text',
            placeholder: '50M',
          },
          {
            key: 'memory_limit',
            label: t('tune.ScriptMemoryLimit'),
            type: 'text',
            placeholder: '256M',
          },
          {
            key: 'max_execution_time',
            label: t('tune.TimeLimit'),
            type: 'text',
            placeholder: '120',
          },
          {
            key: 'max_input_vars',
            label: t('tune.InputVariableLimit'),
            type: 'text',
            placeholder: '3000',
          },
        ],
      },
      {
        id: 'fpm',
        label: t('tune.FPMPool'),
        fields: [
          {
            key: 'pm',
            label: t('tune.ProcessManager'),
            type: 'select',
            options: [
              { label: t('tune.dynamic'), value: 'dynamic' },
              { label: t('tune.static'), value: 'static' },
              { label: t('tune.ondemand'), value: 'ondemand' },
            ],
          },
          {
            key: 'pm_max_children',
            label: t('tune.ChildLimit'),
            type: 'text',
            placeholder: '32',
          },
          {
            key: 'pm_start_servers',
            label: t('tune.InitialWorkers'),
            type: 'text',
            placeholder: '6',
          },
          {
            key: 'pm_min_spare_servers',
            label: t('tune.MinimumIdle'),
            type: 'text',
            placeholder: '4',
          },
          {
            key: 'pm_max_spare_servers',
            label: t('tune.MaximumIdle'),
            type: 'text',
            placeholder: '16',
          },
        ],
      },
      {
        id: 'opcache',
        label: 'OPcache / JIT',
        fields: [
          {
            key: 'opcache_memory_consumption',
            label: t('tune.OPcacheMemory'),
            type: 'text',
            placeholder: '128',
          },
          {
            key: 'opcache_interned_strings_buffer',
            label: t('tune.StringBuffer'),
            type: 'text',
            placeholder: '16',
          },
          {
            key: 'opcache_max_accelerated_files',
            label: t('tune.CachedScriptLimit'),
            type: 'text',
            placeholder: '100000',
          },
          {
            key: 'opcache_revalidate_freq',
            label: t('tune.RecheckInterval'),
            type: 'text',
            placeholder: '3',
          },
          {
            key: 'opcache_jit',
            label: t('tune.JITMode'),
            type: 'select',
            options: [
              { label: t('tune.tracing'), value: 'tracing' },
              { label: 'function', value: 'function' },
              { label: t('tune.disable'), value: 'disable' },
            ],
          },
          {
            key: 'opcache_jit_buffer_size',
            label: t('tune.JITBuffer'),
            type: 'text',
            placeholder: '64M',
          },
        ],
      },
      {
        id: 'security',
        label: t('tune.FunctionsAndSessions'),
        fields: [
          {
            key: 'disable_functions',
            label: t('tune.DisabledFunctions'),
            type: 'textarea',
            placeholder: 'exec,shell_exec,system,passthru',
          },
          {
            key: 'session_save_handler',
            label: t('tune.SessionDriver'),
            type: 'select',
            options: [
              { label: 'files', value: 'files' },
              { label: 'redis', value: 'redis' },
              { label: 'memcached', value: 'memcached' },
            ],
          },
          {
            key: 'session_save_path',
            label: t('tune.SessionPath'),
            type: 'text',
            placeholder: '/tmp',
          },
          {
            key: 'session_gc_maxlifetime',
            label: t('tune.SessionLifetime'),
            type: 'text',
            placeholder: '1440',
          },
        ],
      },
    ];
  }
  if (['mysql', 'mariadb', 'percona'].includes(appId)) {
    return [
      {
        id: 'general',
        label: t('tune.GeneralAndConnections'),
        fields: [
          { key: 'port', label: t('tune.ListenPort'), type: 'text', placeholder: '3306' },
          {
            key: 'max_connections',
            label: t('tune.MaxConnections'),
            type: 'text',
            placeholder: '200',
          },
          {
            key: 'table_open_cache',
            label: t('tune.TableCache'),
            type: 'text',
            placeholder: '4000',
          },
          {
            key: 'max_allowed_packet',
            label: t('tune.PacketLimit'),
            type: 'text',
            placeholder: '64M',
          },
          {
            key: 'thread_cache_size',
            label: t('tune.ThreadCache'),
            type: 'text',
            placeholder: '32',
          },
          {
            key: 'default_storage_engine',
            label: t('tune.DefaultEngine'),
            type: 'select',
            options: [
              { label: 'InnoDB', value: 'InnoDB' },
              { label: 'MyISAM', value: 'MyISAM' },
            ],
          },
        ],
      },
      {
        id: 'innodb',
        label: t('tune.InnoDBEngine'),
        fields: [
          {
            key: 'innodb_buffer_pool_size',
            label: t('tune.BufferPool'),
            type: 'text',
            placeholder: '1G',
          },
          {
            key: 'innodb_log_buffer_size',
            label: t('tune.LogBuffer'),
            type: 'text',
            placeholder: '32M',
          },
          {
            key: 'innodb_flush_log_at_trx_commit',
            label: t('tune.FlushPolicy'),
            type: 'select',
            options: [
              { label: t('tune.1'), value: '1' },
              { label: t('tune.2'), value: '2' },
              { label: t('tune.0'), value: '0' },
            ],
          },
          {
            key: 'innodb_read_io_threads',
            label: t('tune.ReadThreads'),
            type: 'text',
            placeholder: '4',
          },
          {
            key: 'innodb_write_io_threads',
            label: t('tune.WriteThreads'),
            type: 'text',
            placeholder: '4',
          },
          {
            key: 'innodb_lock_wait_timeout',
            label: t('tune.LockTimeout'),
            type: 'text',
            placeholder: '50',
          },
        ],
      },
      {
        id: 'buffers',
        label: t('tune.CacheAndSlowQueries'),
        fields: [
          {
            key: 'key_buffer_size',
            label: t('tune.IndexBuffer'),
            type: 'text',
            placeholder: '16M',
          },
          {
            key: 'sort_buffer_size',
            label: t('tune.SortBuffer'),
            type: 'text',
            placeholder: '1M',
          },
          {
            key: 'join_buffer_size',
            label: t('tune.JoinBuffer'),
            type: 'text',
            placeholder: '1M',
          },
          {
            key: 'tmp_table_size',
            label: t('tune.TemporaryTableSize'),
            type: 'text',
            placeholder: '64M',
          },
          {
            key: 'slow_query_log',
            label: t('tune.SlowQueryLog'),
            type: 'select',
            options: [
              { label: t('tune.Enabled'), value: '1' },
              { label: t('tune.Disabled'), value: '0' },
            ],
          },
          {
            key: 'long_query_time',
            label: t('tune.SlowQueryThreshold'),
            type: 'text',
            placeholder: '3',
          },
        ],
      },
    ];
  }
  if (appId === 'postgresql') {
    return [
      {
        id: 'general',
        label: t('tune.GeneralAndMemory'),
        fields: [
          { key: 'port', label: t('tune.Port'), type: 'text', placeholder: '5432' },
          {
            key: 'max_connections',
            label: t('tune.MaxConnections'),
            type: 'text',
            placeholder: '200',
          },
          {
            key: 'shared_buffers',
            label: t('tune.SharedBuffers'),
            type: 'text',
            placeholder: '1GB',
          },
          {
            key: 'effective_cache_size',
            label: t('tune.CacheEstimate'),
            type: 'text',
            placeholder: '3GB',
          },
          {
            key: 'maintenance_work_mem',
            label: t('tune.MaintenanceMemory'),
            type: 'text',
            placeholder: '256MB',
          },
          {
            key: 'work_mem',
            label: t('tune.MemoryPerOperation'),
            type: 'text',
            placeholder: '16MB',
          },
        ],
      },
      {
        id: 'wal',
        label: t('tune.WALAndIO'),
        fields: [
          {
            key: 'wal_buffers',
            label: t('tune.WALBuffers'),
            type: 'text',
            placeholder: '16MB',
          },
          {
            key: 'min_wal_size',
            label: t('tune.MinimumWAL'),
            type: 'text',
            placeholder: '1GB',
          },
          {
            key: 'max_wal_size',
            label: t('tune.MaximumWAL'),
            type: 'text',
            placeholder: '4GB',
          },
          {
            key: 'checkpoint_completion_target',
            label: t('tune.CheckpointTarget'),
            type: 'text',
            placeholder: '0.9',
          },
          {
            key: 'random_page_cost',
            label: t('tune.RandomPageCost'),
            type: 'text',
            placeholder: '1.1',
          },
          {
            key: 'effective_io_concurrency',
            label: t('tune.ConcurrentIO'),
            type: 'text',
            placeholder: '200',
          },
        ],
      },
    ];
  }
  if (['redis', 'valkey'].includes(appId)) {
    return [
      {
        id: 'general',
        label: t('tune.NetworkAndSecurity'),
        fields: [
          { key: 'bind', label: t('tune.BindAddress'), type: 'text', placeholder: '127.0.0.1' },
          { key: 'port', label: t('tune.ListenPort'), type: 'text', placeholder: '6379' },
          { key: 'databases', label: t('tune.DatabaseCount'), type: 'text', placeholder: '16' },
          {
            key: 'requirepass',
            label: t('tune.AccessPassword'),
            type: 'password',
            placeholder: t('tune.BlankForNoPassword'),
          },
          { key: 'timeout', label: t('tune.IdleTimeout'), type: 'text', placeholder: '0' },
          {
            key: 'tcp_keepalive',
            label: t('tune.TCPKeepalive'),
            type: 'text',
            placeholder: '300',
          },
        ],
      },
      {
        id: 'memory',
        label: t('tune.MemoryAndPersistence'),
        fields: [
          { key: 'maxmemory', label: t('tune.MaxMemory'), type: 'text', placeholder: '512mb' },
          {
            key: 'maxmemory_policy',
            label: t('tune.EvictionPolicy'),
            type: 'select',
            options: [
              { label: 'volatile-lru', value: 'volatile-lru' },
              { label: 'allkeys-lru', value: 'allkeys-lru' },
              { label: 'allkeys-lfu', value: 'allkeys-lfu' },
              { label: 'noeviction', value: 'noeviction' },
              { label: 'volatile-ttl', value: 'volatile-ttl' },
            ],
          },
          {
            key: 'appendonly',
            label: t('tune.AOFPersistence'),
            type: 'select',
            options: [
              { label: t('tune.yes'), value: 'yes' },
              { label: t('tune.no'), value: 'no' },
            ],
          },
          {
            key: 'appendfsync',
            label: t('tune.AOFSyncPolicy'),
            type: 'select',
            options: [
              { label: t('tune.everysec'), value: 'everysec' },
              { label: t('tune.always'), value: 'always' },
              { label: t('tune.noPg'), value: 'no' },
            ],
          },
        ],
      },
    ];
  }
  return [];
}
