import type { MessageKey } from '@/lib/i18n';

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

export function getTuneSchema(appId: string): TuneGroupDef[] {
  if (appId === 'nginx') {
    const onOff = [
      { label: 'on', value: 'on' },
      { label: 'off', value: 'off' },
    ];
    const onOffAlways = [...onOff, { label: 'always', value: 'always' }];
    return [
      {
        id: 'general',
        label: '常规设置',
        fields: [
          {
            key: 'worker_processes',
            label: '工作进程数 (worker_processes)',
            type: 'text',
            placeholder: 'auto',
          },
          {
            key: 'worker_connections',
            label: '最大连接数 (worker_connections)',
            type: 'text',
            placeholder: '65535',
          },
          {
            key: 'keepalive_timeout',
            label: '长连接超时 (keepalive_timeout)',
            type: 'text',
            placeholder: '60',
          },
          {
            key: 'client_max_body_size',
            label: '最大上传体积 (client_max_body_size)',
            type: 'text',
            placeholder: '100m',
          },
          {
            key: 'client_body_buffer_size',
            label: '请求体缓冲区 (client_body_buffer_size)',
            type: 'text',
            placeholder: '16k',
          },
          {
            key: 'client_header_buffer_size',
            label: '请求头缓冲区 (client_header_buffer_size)',
            type: 'text',
            placeholder: '32k',
          },
          {
            key: 'server_names_hash_bucket_size',
            label: '域名哈希桶 (server_names_hash_bucket_size)',
            type: 'text',
            placeholder: '512',
          },
          {
            key: 'server_tokens',
            label: '隐藏版本号 (server_tokens)',
            type: 'select',
            options: onOff,
          },
        ],
      },
      {
        id: 'gzip',
        label: 'Gzip 压缩',
        fields: [
          { key: 'gzip', label: '启用 Gzip (gzip)', type: 'select', options: onOff },
          {
            key: 'gzip_min_length',
            label: '最小压缩体积 (gzip_min_length)',
            type: 'text',
            placeholder: '1k',
          },
          {
            key: 'gzip_comp_level',
            label: '压缩级别 1–9 (gzip_comp_level)',
            type: 'text',
            placeholder: '6',
          },
          { key: 'gzip_vary', label: '响应头 Vary (gzip_vary)', type: 'select', options: onOff },
          {
            key: 'gzip_proxied',
            label: '代理压缩 (gzip_proxied)',
            type: 'text',
            placeholder: 'any',
          },
          {
            key: 'gzip_types',
            label: 'MIME 类型 (gzip_types)',
            type: 'text',
            placeholder: 'text/plain application/json ...',
          },
        ],
      },
      {
        id: 'brotli',
        label: 'Brotli / Zstd',
        fields: [
          { key: 'brotli', label: '启用 Brotli (brotli)', type: 'select', options: onOff },
          { key: 'brotli_comp_level', label: 'Brotli 级别 0–11', type: 'text', placeholder: '6' },
          {
            key: 'brotli_static',
            label: 'Brotli 静态预压缩',
            type: 'select',
            options: onOffAlways,
          },
          { key: 'zstd', label: '启用 Zstd (zstd)', type: 'select', options: onOff },
          { key: 'zstd_comp_level', label: 'Zstd 级别 1–22', type: 'text', placeholder: '10' },
          { key: 'zstd_static', label: 'Zstd 静态预压缩', type: 'select', options: onOffAlways },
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
        label: '常规与上传',
        fields: [
          {
            key: 'date_timezone',
            label: '时区 (date.timezone)',
            type: 'text',
            placeholder: 'Asia/Shanghai',
          },
          {
            key: 'short_open_tag',
            label: '短标签 (short_open_tag)',
            type: 'select',
            options: onOff,
          },
          {
            key: 'display_errors',
            label: '显示错误 (display_errors)',
            type: 'select',
            options: onOff,
          },
          {
            key: 'upload_max_filesize',
            label: '最大上传文件 (upload_max_filesize)',
            type: 'text',
            placeholder: '50M',
          },
          {
            key: 'post_max_size',
            label: '最大 POST 数据 (post_max_size)',
            type: 'text',
            placeholder: '50M',
          },
          {
            key: 'memory_limit',
            label: '脚本内存上限 (memory_limit)',
            type: 'text',
            placeholder: '256M',
          },
          {
            key: 'max_execution_time',
            label: '最大执行时间 秒 (max_execution_time)',
            type: 'text',
            placeholder: '120',
          },
          {
            key: 'max_input_vars',
            label: '最大输入变量数 (max_input_vars)',
            type: 'text',
            placeholder: '3000',
          },
        ],
      },
      {
        id: 'fpm',
        label: 'FPM 进程池',
        fields: [
          {
            key: 'pm',
            label: '并发模式 (pm)',
            type: 'select',
            options: [
              { label: 'dynamic（动态均衡）', value: 'dynamic' },
              { label: 'static（固定高性能）', value: 'static' },
              { label: 'ondemand（按需省内存）', value: 'ondemand' },
            ],
          },
          {
            key: 'pm_max_children',
            label: '最大子进程 (pm.max_children)',
            type: 'text',
            placeholder: '32',
          },
          {
            key: 'pm_start_servers',
            label: '起始进程 (pm.start_servers)',
            type: 'text',
            placeholder: '6',
          },
          {
            key: 'pm_min_spare_servers',
            label: '最小空闲 (pm.min_spare_servers)',
            type: 'text',
            placeholder: '4',
          },
          {
            key: 'pm_max_spare_servers',
            label: '最大空闲 (pm.max_spare_servers)',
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
            label: 'OPcache 内存 MB',
            type: 'text',
            placeholder: '128',
          },
          {
            key: 'opcache_interned_strings_buffer',
            label: '字符串缓冲 MB',
            type: 'text',
            placeholder: '16',
          },
          {
            key: 'opcache_max_accelerated_files',
            label: '最大缓存脚本数',
            type: 'text',
            placeholder: '100000',
          },
          { key: 'opcache_revalidate_freq', label: '校验频率 秒', type: 'text', placeholder: '3' },
          {
            key: 'opcache_jit',
            label: 'JIT 模式 (opcache.jit)',
            type: 'select',
            options: [
              { label: 'tracing（推荐）', value: 'tracing' },
              { label: 'function', value: 'function' },
              { label: 'disable（关闭）', value: 'disable' },
            ],
          },
          {
            key: 'opcache_jit_buffer_size',
            label: 'JIT 缓冲大小',
            type: 'text',
            placeholder: '64M',
          },
        ],
      },
      {
        id: 'security',
        label: '禁用函数与 Session',
        fields: [
          {
            key: 'disable_functions',
            label: '禁用危险函数（逗号分隔）',
            type: 'textarea',
            placeholder: 'exec,shell_exec,system,passthru',
          },
          {
            key: 'session_save_handler',
            label: 'Session 存储驱动',
            type: 'select',
            options: [
              { label: 'files', value: 'files' },
              { label: 'redis', value: 'redis' },
              { label: 'memcached', value: 'memcached' },
            ],
          },
          {
            key: 'session_save_path',
            label: 'Session 存储路径',
            type: 'text',
            placeholder: '/tmp',
          },
          {
            key: 'session_gc_maxlifetime',
            label: 'Session 有效期 秒',
            type: 'text',
            placeholder: '1440',
          },
        ],
      },
    ];
  }
  if (appId === 'mysql' || appId === 'mariadb') {
    return [
      {
        id: 'general',
        label: '常规与连接',
        fields: [
          { key: 'port', label: '监听端口 (port)', type: 'text', placeholder: '3306' },
          {
            key: 'max_connections',
            label: '最大连接数 (max_connections)',
            type: 'text',
            placeholder: '200',
          },
          {
            key: 'table_open_cache',
            label: '表缓存数 (table_open_cache)',
            type: 'text',
            placeholder: '4000',
          },
          {
            key: 'max_allowed_packet',
            label: '最大数据包 (max_allowed_packet)',
            type: 'text',
            placeholder: '64M',
          },
          {
            key: 'thread_cache_size',
            label: '线程缓存 (thread_cache_size)',
            type: 'text',
            placeholder: '32',
          },
          {
            key: 'default_storage_engine',
            label: '默认引擎 (default_storage_engine)',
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
        label: 'InnoDB 引擎',
        fields: [
          {
            key: 'innodb_buffer_pool_size',
            label: '缓冲池大小 (innodb_buffer_pool_size)',
            type: 'text',
            placeholder: '1G',
          },
          {
            key: 'innodb_log_buffer_size',
            label: '日志缓冲 (innodb_log_buffer_size)',
            type: 'text',
            placeholder: '32M',
          },
          {
            key: 'innodb_flush_log_at_trx_commit',
            label: '刷盘策略 (innodb_flush_log_at_trx_commit)',
            type: 'select',
            options: [
              { label: '1（最安全 ACID）', value: '1' },
              { label: '2（高性能推荐）', value: '2' },
              { label: '0（极致性能）', value: '0' },
            ],
          },
          { key: 'innodb_read_io_threads', label: '读 IO 线程', type: 'text', placeholder: '4' },
          { key: 'innodb_write_io_threads', label: '写 IO 线程', type: 'text', placeholder: '4' },
          {
            key: 'innodb_lock_wait_timeout',
            label: '锁等待超时 秒',
            type: 'text',
            placeholder: '50',
          },
        ],
      },
      {
        id: 'buffers',
        label: '缓存与慢查询',
        fields: [
          {
            key: 'key_buffer_size',
            label: '索引缓冲 (key_buffer_size)',
            type: 'text',
            placeholder: '16M',
          },
          {
            key: 'sort_buffer_size',
            label: '排序缓冲 (sort_buffer_size)',
            type: 'text',
            placeholder: '1M',
          },
          {
            key: 'join_buffer_size',
            label: '连接缓冲 (join_buffer_size)',
            type: 'text',
            placeholder: '1M',
          },
          {
            key: 'tmp_table_size',
            label: '临时表大小 (tmp_table_size)',
            type: 'text',
            placeholder: '64M',
          },
          {
            key: 'slow_query_log',
            label: '慢查询日志 (slow_query_log)',
            type: 'select',
            options: [
              { label: '开启 (1)', value: '1' },
              { label: '关闭 (0)', value: '0' },
            ],
          },
          {
            key: 'long_query_time',
            label: '慢查询阈值 秒 (long_query_time)',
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
        label: '常规与内存 (PGTune)',
        fields: [
          { key: 'port', label: '端口 (port)', type: 'text', placeholder: '5432' },
          {
            key: 'max_connections',
            label: '最大连接数 (max_connections)',
            type: 'text',
            placeholder: '200',
          },
          {
            key: 'shared_buffers',
            label: '共享缓冲区 (shared_buffers)',
            type: 'text',
            placeholder: '1GB',
          },
          {
            key: 'effective_cache_size',
            label: '有效缓存估算 (effective_cache_size)',
            type: 'text',
            placeholder: '3GB',
          },
          {
            key: 'maintenance_work_mem',
            label: '维护内存 (maintenance_work_mem)',
            type: 'text',
            placeholder: '256MB',
          },
          { key: 'work_mem', label: '单操作内存 (work_mem)', type: 'text', placeholder: '16MB' },
        ],
      },
      {
        id: 'wal',
        label: 'WAL 与 IO',
        fields: [
          {
            key: 'wal_buffers',
            label: 'WAL 缓冲 (wal_buffers)',
            type: 'text',
            placeholder: '16MB',
          },
          {
            key: 'min_wal_size',
            label: '最小 WAL (min_wal_size)',
            type: 'text',
            placeholder: '1GB',
          },
          {
            key: 'max_wal_size',
            label: '最大 WAL (max_wal_size)',
            type: 'text',
            placeholder: '4GB',
          },
          {
            key: 'checkpoint_completion_target',
            label: 'Checkpoint 目标',
            type: 'text',
            placeholder: '0.9',
          },
          {
            key: 'random_page_cost',
            label: '随机页代价 (SSD 1.1 / HDD 4.0)',
            type: 'text',
            placeholder: '1.1',
          },
          {
            key: 'effective_io_concurrency',
            label: '并发 IO (SSD 200 / NVMe 1000)',
            type: 'text',
            placeholder: '200',
          },
        ],
      },
    ];
  }
  if (appId === 'redis') {
    return [
      {
        id: 'general',
        label: '网络与安全',
        fields: [
          { key: 'bind', label: '监听地址 (bind)', type: 'text', placeholder: '127.0.0.1' },
          { key: 'port', label: '监听端口 (port)', type: 'text', placeholder: '6379' },
          { key: 'databases', label: '数据库数量 (databases)', type: 'text', placeholder: '16' },
          {
            key: 'requirepass',
            label: '访问密码 (requirepass)',
            type: 'password',
            placeholder: '留空则无密码',
          },
          { key: 'timeout', label: '空闲断开秒数 (timeout)', type: 'text', placeholder: '0' },
          {
            key: 'tcp_keepalive',
            label: 'TCP 保活秒数 (tcp-keepalive)',
            type: 'text',
            placeholder: '300',
          },
        ],
      },
      {
        id: 'memory',
        label: '内存与持久化',
        fields: [
          { key: 'maxmemory', label: '最大内存 (maxmemory)', type: 'text', placeholder: '512mb' },
          {
            key: 'maxmemory_policy',
            label: '淘汰策略 (maxmemory-policy)',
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
            label: 'AOF 持久化 (appendonly)',
            type: 'select',
            options: [
              { label: 'yes（开启）', value: 'yes' },
              { label: 'no（关闭）', value: 'no' },
            ],
          },
          {
            key: 'appendfsync',
            label: 'AOF 刷盘策略 (appendfsync)',
            type: 'select',
            options: [
              { label: 'everysec（每秒，推荐）', value: 'everysec' },
              { label: 'always（每次写入）', value: 'always' },
              { label: 'no（系统调度）', value: 'no' },
            ],
          },
        ],
      },
    ];
  }
  return [];
}
