import { useRequestReview } from '@/hooks/use-request-review';
import type { UserExtensionPreset } from '@/lib/apps/types';

export function useExtensionPresets(enabled = true) {
  return useRequestReview<UserExtensionPreset[]>('/runtimes/extension-presets', enabled);
}
