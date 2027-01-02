import type { AppActionField, AppPackage, InstalledAppInstance } from '@/lib/apps/types';

type RuntimeSource = AppPackage | InstalledAppInstance;

// Extension management augments a protocol. It does not get its own language tab.
export function runtimeProtocol({ capabilities }: RuntimeSource) {
  if (capabilities.includes('runtime.fastcgi')) return 'runtime.fastcgi';
  return capabilities.find(
    (capability) =>
      /^runtime\.[a-z][a-z0-9_-]*$/.test(capability) && capability !== 'runtime.extensions',
  );
}

export function runtimeTab(protocol: string) {
  if (protocol === 'runtime.fastcgi') return 'php';
  const language = protocol.slice('runtime.'.length);
  // Keep the existing FastCGI and host project routes unambiguous.
  return language === 'projects' || language === 'php' ? protocol : language;
}

export function runtimeOptions(source: RuntimeSource, fields: AppActionField[]) {
  const protocol = runtimeProtocol(source);
  // Older FastCGI recipes only support sockets and cannot apply container mappings.
  return !!protocol && (protocol !== 'runtime.fastcgi' || fields.some((f) => f.key === 'fpm_port'));
}

export function runtimeTypes(sources: RuntimeSource[]) {
  // Keep the existing FastCGI deep links usable even before the first store sync.
  const types = new Map<string, { tab: string; label: string }>();
  for (const source of sources) {
    const protocol = runtimeProtocol(source);
    if (!protocol || types.has(protocol)) continue;
    const tab = runtimeTab(protocol);
    const label = 'app_name' in source ? source.app_name : source.name;
    types.set(protocol, { tab, label });
  }
  if (!types.size) types.set('runtime.fastcgi', { tab: 'php', label: 'PHP' });
  return [...types]
    .map(([protocol, type]) => ({ protocol, ...type }))
    .sort(
      (a, b) => Number(b.protocol === 'runtime.fastcgi') - Number(a.protocol === 'runtime.fastcgi'),
    );
}
