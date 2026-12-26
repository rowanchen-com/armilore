/**
 * Production tuning recommendation formulas ported 1:1 from AcePanel (`tunepreset.ts`),
 * computing optimal Nginx, PHP-FPM/OPcache, MySQL/MariaDB, PostgreSQL, and Redis
 * parameters from the host's live CPU core count and RAM capacity.
 */

export interface TuneProfile {
  memoryMB: number;
  cpuCores: number;
  disk?: 'hdd' | 'ssd' | 'nvme';
  scenario?: string;
}

function mbStr(mb: number, unitM = 'M', unitG = 'G'): string {
  if (mb >= 1024 && mb % 1024 === 0) return `${mb / 1024}${unitG}`;
  return `${Math.max(1, Math.floor(mb))}${unitM}`;
}

function kbStr(kb: number, unitK = 'K', unitM = 'M'): string {
  if (kb >= 1024 && kb % 1024 === 0) return `${kb / 1024}${unitM}`;
  return `${Math.max(1, Math.floor(kb))}${unitK}`;
}

export function nginxPreset(p: TuneProfile): Record<string, string> {
  return {
    worker_processes: 'auto',
    worker_connections: p.memoryMB < 2048 ? '10240' : '65535',
    keepalive_timeout: '60',
    client_max_body_size: p.memoryMB < 2048 ? '50m' : '200m',
    server_tokens: 'off',
    gzip: 'on',
    gzip_comp_level: '6',
    brotli: 'on',
    brotli_comp_level: '6',
    brotli_static: 'on',
    zstd: 'on',
    zstd_comp_level: '10',
    zstd_static: 'on',
  };
}

export function phpPreset(p: TuneProfile): Record<string, string> {
  const perProcessMB = Number(p.scenario) || 50;
  const budgetMB = Math.max(256, Math.floor(p.memoryMB * 0.5));
  const maxChildren = Math.min(Math.max(Math.floor(budgetMB / perProcessMB), 8), 256);
  const opcacheMB = Math.min(
    perProcessMB >= 128 ? 512 : perProcessMB >= 80 ? 256 : 128,
    Math.max(Math.floor(budgetMB / 4), 64),
  );
  return {
    pm: 'dynamic',
    pm_max_children: String(maxChildren),
    pm_start_servers: String(Math.max(Math.floor(maxChildren / 4), 2)),
    pm_min_spare_servers: String(Math.max(Math.floor(maxChildren / 8), 2)),
    pm_max_spare_servers: String(Math.max(Math.floor(maxChildren / 2), 4)),
    memory_limit: `${perProcessMB >= 80 ? 512 : 256}M`,
    upload_max_filesize: '100M',
    post_max_size: '100M',
    max_execution_time: '120',
    opcache_memory_consumption: String(opcacheMB),
    opcache_interned_strings_buffer: String(Math.min(Math.floor(opcacheMB / 4), 64)),
    opcache_max_accelerated_files: '100000',
    opcache_revalidate_freq: '3',
    opcache_jit: 'tracing',
    opcache_jit_buffer_size: `${Math.floor(opcacheMB / 2)}M`,
  };
}

export function mysqlPreset(p: TuneProfile): Record<string, string> {
  const mem = Math.max(512, Math.floor(p.memoryMB * 0.75));
  const bufferPoolMB = Math.max(Math.floor((mem * 0.55) / 128) * 128, 128);
  const connections = Math.min(Math.max(Math.ceil(mem / 12 / 50) * 50, 100), 1000);
  const pick = (s: number, m: number, l: number) => (mem < 2048 ? s : mem < 8192 ? m : l);
  const ioThreads = String(Math.max(Math.floor(p.cpuCores / 2), 1));

  return {
    max_connections: String(connections),
    table_open_cache: String(pick(1024, 4000, 8000)),
    thread_cache_size: String(Math.min(Math.max(Math.floor(connections / 8), 8), 100)),
    key_buffer_size: mbStr(pick(8, 16, 32)),
    sort_buffer_size: kbStr(pick(512, 1024, 2048)),
    read_buffer_size: kbStr(pick(256, 512, 1024)),
    read_rnd_buffer_size: kbStr(pick(512, 512, 1024)),
    join_buffer_size: kbStr(pick(512, 512, 2048)),
    thread_stack: '512K',
    myisam_sort_buffer_size: mbStr(pick(8, 16, 32)),
    tmp_table_size: mbStr(pick(32, 64, 256)),
    max_heap_table_size: mbStr(pick(32, 64, 256)),
    innodb_buffer_pool_size: mbStr(bufferPoolMB),
    innodb_log_buffer_size: mbStr(pick(16, 32, 64)),
    innodb_read_io_threads: ioThreads,
    innodb_write_io_threads: ioThreads,
    slow_query_log: '1',
    long_query_time: '3',
  };
}

export function postgresqlPreset(p: TuneProfile): Record<string, string> {
  const mem = Math.max(512, p.memoryMB);
  const sharedMB = Math.floor(mem / 4);
  const effCacheMB = Math.floor((mem * 3) / 4);
  const maintMB = Math.min(Math.floor(mem / 16), 8192);
  const disk = p.disk || 'ssd';
  const ioConc = disk === 'nvme' ? '1000' : disk === 'hdd' ? '2' : '200';

  return {
    max_connections: '200',
    shared_buffers: mbStr(sharedMB, 'MB', 'GB'),
    effective_cache_size: mbStr(effCacheMB, 'MB', 'GB'),
    maintenance_work_mem: mbStr(maintMB, 'MB', 'GB'),
    work_mem: mbStr(Math.max(Math.floor((mem - sharedMB) / 600), 4), 'MB', 'GB'),
    wal_buffers: '16MB',
    min_wal_size: '1GB',
    max_wal_size: '4GB',
    checkpoint_completion_target: '0.9',
    random_page_cost: disk === 'hdd' ? '4.0' : '1.1',
    effective_io_concurrency: ioConc,
  };
}

export function redisPreset(p: TuneProfile): Record<string, string> {
  const scenario = p.scenario || 'mixed';
  const policies: Record<string, string> = {
    cache: 'allkeys-lru',
    mixed: 'volatile-lru',
    persistent: 'noeviction',
  };
  const maxMemMB = Math.max(128, Math.floor(p.memoryMB * 0.35));
  return {
    maxmemory: mbStr(maxMemMB, 'mb', 'gb'),
    maxmemory_policy: policies[scenario] ?? 'volatile-lru',
    appendonly: scenario === 'cache' ? 'no' : 'yes',
    appendfsync: 'everysec',
  };
}
