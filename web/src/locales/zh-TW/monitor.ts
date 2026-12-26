import type { Messages } from '../types';
import type source from '../zh-CN/monitor';

export default {
  'mon.disk': '磁碟',
  'mon.range': '請輸入 10 到 99 之間的百分比。',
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
  'mon.killProcess': '結束程序',
  'mon.killTitle': '結束程序 {name} (PID {pid})？',
  'mon.killDesc': '僅於 Linux 正式主機生效；系統關鍵程序與面板本身受保護無法終止。',
  'mon.killed': '已向程序 PID {pid} 傳送終止訊號',
} satisfies Messages<typeof source>;
