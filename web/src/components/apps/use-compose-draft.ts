import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useRequestReview } from '@/hooks/use-request-review';
import type { StoreSettings } from '@/lib/apps/types';

type Draft = { yaml: string; base: string };
type ComposeTemplate = { docker_compose: string; compose_revision: string; image: string };

// Each version owns its draft. Fetching a new template must not silently
// replace the content or approve the revision on which the draft was based.
export function useComposeDraft(id: string, version: string, enabled: boolean, store?: StoreSettings) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const template = useRequestReview<ComposeTemplate>(
    `/apps/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/compose`,
    enabled,
    { timeout: 30000 },
  );
  // An automatic sync may replace the image or template without changing
  // the selected version. Recheck the revision and preserve edited YAML.
  const checkout = store && store.last_sync_success_at + '/' + store.last_sync_commit;
  const previous = useRef(checkout);
  const refresh = useEffectEvent(template.refresh);
  useEffect(() => {
    if (previous.current === checkout) return;
    previous.current = checkout;
    if (checkout) refresh();
  }, [checkout]);
  const source = template.review;
  const raw = source?.docker_compose ?? '';
  const revision = source?.compose_revision ?? '';
  const draft = drafts[version];
  const changed = !!(enabled && draft && revision && draft.base !== revision && draft.yaml !== raw);

  function edit(yaml: string) {
    setDrafts((prev) => {
      if (yaml === raw) {
        const next = { ...prev };
        delete next[version];
        return next;
      }
      return { ...prev, [version]: { yaml, base: prev[version]?.base ?? revision } };
    });
  }
  function accept() {
    if (!draft || !revision) return;
    setDrafts((prev) => ({ ...prev, [version]: { ...draft, base: revision } }));
  }
  return {
    image: source?.image,
    raw,
    revision,
    changed,
    edit,
    accept,
    yaml: draft?.yaml ?? raw,
    loading: template.loading,
    error: template.error,
    retry: template.refresh,
  };
}
