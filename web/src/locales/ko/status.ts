import type { Messages } from '../types';
import type source from '../zh-CN/status';

export default {
  'status.running': '실행 중',
  'status.pending': '대기 중',
  'status.queued': '대기열에 추가됨',
  'status.partial': '일부 완료',
  'status.success': '성공',
  'status.failed': '실패',
  'status.timeout': '시간 초과',
  'status.cancelled': '취소됨',
  'status.draft': '미적용',
  'status.applied': '적용됨',
  'status.error': '오류',
  'status.valid': '유효',
  'status.expiring': '곧 만료',
  'status.expired': '만료됨',
  'status.enabled': '사용',
  'status.disabled': '사용 안 함',
  'status.started': '시작됨',
} satisfies Messages<typeof source>;
