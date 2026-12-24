import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.all': 'All Apps',
  'apps.installed': 'Installed',
  'apps.sortMode': 'Reorder',
  'apps.sortDone': 'Done',
  'apps.sortHint': 'Drag cards or use move buttons to reorder; changes save automatically.',
  'apps.pinHome': 'Show on Home',
  'apps.install': 'Install',
  'apps.manage': 'Manage',
  'apps.searchPlaceholder': 'Search applications...',
  'apps.actionParams': 'Action Parameters',
  'apps.actionRun': 'Run',
  'apps.actionRunning': 'Running...',
  'apps.actionQueued': 'Action queued',
  'apps.actionFailed': 'Action failed',
  'apps.actionSuccess': 'Action succeeded',
  'apps.adminOnly': 'Admin only',
  'apps.requiredFields': 'Please fill in the required parameters: {fields}',
} satisfies Messages<typeof source>;
