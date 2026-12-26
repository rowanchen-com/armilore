import type { Messages } from '../types';
import type source from '../zh-CN/monitor';

export default {
  'mon.disk': 'Disk',
  'mon.range': 'Enter a percentage from 10 to 99.',
  'mon.readOnly': 'Threshold rules are read-only. Only administrators can change them.',
  'mon.cpuCores': 'CPU ({count} Cores)',
  'mon.topCpu': 'Top CPU',
  'mon.topMemory': 'Top Memory',
  'mon.pid': 'PID',
  'mon.cpu': 'CPU',
  'mon.rss': 'RSS',
  'mon.thresholdRules': 'Threshold Alert Rules',
  'mon.alertEvents': 'Alert Events',
  'mon.metric': 'Metric',
  'mon.value': 'Value',
  'mon.threshold': 'Threshold',
  'mon.raisedAt': 'Triggered At',
  'mon.resolved': 'Resolved',
  'mon.firing': 'Active',
  'mon.killProcess': 'Terminate',
  'mon.killTitle': 'Terminate process {name} (PID {pid})?',
  'mon.killDesc':
    'Requires Linux host access. PID 1 and the Armilore panel process are always protected.',
  'mon.killed': 'Terminated process PID {pid}',
} satisfies Messages<typeof source>;
