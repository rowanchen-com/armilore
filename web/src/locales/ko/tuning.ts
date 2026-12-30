import type { Messages } from '../types';
import type source from '../zh-CN/tuning';

export default {
  'tune.swapHint': '/swapfile만 변경됩니다. 다른 스왑 장치에는 영향이 없습니다.',
  'tune.dump': '백업 플래그 (dump)',
  'tune.fsck': '검사 순서 (fsck)',
} satisfies Messages<typeof source>;
