import type { Messages } from '../types';
import type source from '../zh-CN/status';

export default {
  'status.running': '実行中',
  'status.pending': '待機中',
  'status.queued': 'キュー待ち',
  'status.partial': '一部完了',
  'status.success': '成功',
  'status.failed': '失敗',
  'status.timeout': 'タイムアウト',
  'status.cancelled': 'キャンセル済み',
  'status.draft': '未適用',
  'status.applied': '適用済み',
  'status.error': 'エラー',
  'status.valid': '有効',
  'status.expiring': 'まもなく期限切れ',
  'status.expired': '期限切れ',
  'status.enabled': '有効',
  'status.disabled': '無効',
  'status.started': '起動済み',
} satisfies Messages<typeof source>;
