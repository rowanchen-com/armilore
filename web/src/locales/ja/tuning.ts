import type { Messages } from '../types';
import type source from '../zh-CN/tuning';

export default {
  'tune.swapHint': '変更するのは /swapfile のみです。他のスワップデバイスは変更されません。',
  'tune.dump': 'バックアップフラグ (dump)',
  'tune.fsck': 'チェック順序 (fsck)',
} satisfies Messages<typeof source>;
