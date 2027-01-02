import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

export const templatePath = '/containers/templates';

export interface ComposeTemplate {
  id: number;
  name: string;
  description: string;
  content: string;
  created_at: number;
  updated_at: number;
}

export function useComposeTemplates(revision = 0) {
  const [templates, setTemplates] = useState<ComposeTemplate[]>();
  const load = useCallback(async (read: PollFetcher) => {
    // YAML may contain secrets. Never retain it in the shared query cache.
    const data = await read<{ templates: ComposeTemplate[] }>(templatePath, null);
    setTemplates(data.templates);
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, refreshKey: revision });
  return { templates, loading, loadError, refresh };
}
