import type { Messages } from '../types';
import type source from '../zh-CN/tuning';

export default {
  'tune.swapHint': 'Seul /swapfile sera modifié. Les autres espaces d’échange seront conservés.',
  'tune.dump': 'Sauvegarde (dump)',
  'tune.fsck': 'Ordre de vérification (fsck)',
} satisfies Messages<typeof source>;
