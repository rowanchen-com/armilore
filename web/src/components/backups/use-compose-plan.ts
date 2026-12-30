import { useRequestReview } from '@/hooks/use-request-review';
import type { ProjectStoragePlan } from './project-backup';

export const composePlanPath = '/backup-records/compose-plan';
interface ComposePlan extends ProjectStoragePlan {
  name: string;
  members: { service: string; name: string; status: string }[];
}
export function useComposePlan(name: string) {
  return useRequestReview<ComposePlan>(composePlanPath, !!name, { body: JSON.stringify({ name }) });
}
