import type { Messages } from '../types';
import type source from '../zh-CN/status';
export default {
  'status.running': '執行中',
  'status.pending': '等待中',
  'status.queued': '排隊中',
  'status.partial': '部分完成',
  'status.success': '成功',
  'status.failed': '失敗',
  'status.timeout': '已逾時',
  'status.cancelled': '已取消',
  'status.draft': '未套用',
  'status.applied': '已套用',
  'status.error': '異常',
  'status.valid': '有效',
  'status.expiring': '即將到期',
  'status.expired': '已過期',
  'status.enabled': '已啟用',
  'status.disabled': '已停用',
  'status.started': '已啟動',
} satisfies Messages<typeof source>;
