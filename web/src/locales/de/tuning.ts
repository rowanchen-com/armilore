import type { Messages } from '../types';
import type source from '../zh-CN/tuning';

export default {
  'tune.swapHint': 'Nur /swapfile wird geändert. Andere Swap-Geräte bleiben unverändert.',
  'tune.dump': 'Backup-Kennzeichen (dump)',
  'tune.fsck': 'Prüfreihenfolge (fsck)',
} satisfies Messages<typeof source>;
