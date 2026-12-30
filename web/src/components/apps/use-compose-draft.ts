import { useState } from 'react';
import { useRequestReview } from '@/hooks/use-request-review';

type Draft = { yaml: string; base: string };

// Each version owns its draft. Fetching a new template must not silently
// replace the content or approve the revision on which the draft was based.
export function useComposeDraft(id: string, version: string, enabled: boolean) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const template = useRequestReview<{ docker_compose: string; compose_revision: string }>(
    `/apps/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/compose`,
    enabled,
    { timeout: 30000 },
  );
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
