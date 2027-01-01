import { useRequestReview } from '@/hooks/use-request-review';

export function useDeploymentReview<T>(
  installId: number,
  action: 'rollback' | 'rebuild' | 'upgrade-backup' | 'project-backup',
  enabled = true,
) {
  return useRequestReview<T>('/apps/installed/' + installId + '/' + action, enabled);
}
