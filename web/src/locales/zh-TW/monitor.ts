import type { Messages } from '../types';
import type source from '../zh-CN/monitor';

export default {
  'mon.readOnly': '閾值規則僅管理員可修改，目前為唯讀顯示。',
  'mon.cpuCores': 'CPU ({count} 核心)',
  'mon.topCpu': 'CPU 使用排行',
  'mon.topMemory': '記憶體使用排行',
  'mon.pid': 'PID',
  'mon.cpu': 'CPU',
  'mon.rss': 'RSS',
  'mon.thresholdRules': '閾值告警規則',
  'mon.alertEvents': '告警事件記錄',
  'mon.metric': '指標',
  'mon.value': '數值',
  'mon.threshold': '閾值',
  'mon.raisedAt': '觸發時間',
  'mon.resolved': '已恢復',
  'mon.firing': '告警中',
} satisfies Messages<typeof source>;
