import type { Messages } from '../types';
import type source from '../zh-CN/status';
export default {
  'status.running': 'Running',
  'status.pending': 'Pending',
  'status.queued': 'Queued',
  'status.partial': 'Partial',
  'status.success': 'Succeeded',
  'status.failed': 'Failed',
  'status.timeout': 'Timed Out',
  'status.cancelled': 'Canceled',
  'status.draft': 'Not Applied',
  'status.applied': 'Applied',
  'status.error': 'Error',
  'status.valid': 'Valid',
  'status.expiring': 'Expiring Soon',
  'status.expired': 'Expired',
  'status.enabled': 'Enabled',
  'status.disabled': 'Disabled',
  'status.started': 'Started',
} satisfies Messages<typeof source>;
