import type { InstalledAppInstance } from '@/lib/apps/types';

export function nativeSource(app: InstalledAppInstance, engine: 'mysql' | 'postgres') {
  return {
    kind: 'instance' as const,
    instance: app.install_id,
    package: app.package,
    name: app.name,
    version: app.version,
    installed_at: app.installed_at,
    engine,
  };
}

export type NativeSource = ReturnType<typeof nativeSource>;

export function matchesNativeSource(app: InstalledAppInstance, source?: NativeSource | null) {
  return (
    !!source &&
    app.install_id === source.instance &&
    app.version === source.version &&
    app.name === source.name &&
    app.package === source.package &&
    app.installed_at === source.installed_at &&
    app.sql_backup_engine === source.engine
  );
}

export function nativeDatabaseLink(source: NativeSource, database: string) {
  return (
    '/databases?' +
    new URLSearchParams({
      instance: String(source.instance),
      installed_at: String(source.installed_at),
      package: source.package,
      database,
    })
  );
}

export function matchesInstanceLink(app: InstalledAppInstance, params: URLSearchParams) {
  return (
    (!params.has('installed_at') || params.get('installed_at') === String(app.installed_at)) &&
    (!params.has('package') || params.get('package') === app.package)
  );
}
