import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.all': '全部應用',
  'apps.installed': '已安裝',
  'apps.sortMode': '排序模式',
  'apps.sortDone': '完成排序',
  'apps.sortHint': '拖曳卡片或點擊移動按鈕即可調整順序，將自動儲存。',
  'apps.pinHome': '顯示於首頁',
  'apps.install': '安裝',
  'apps.manage': '管理',
  'apps.searchPlaceholder': '搜尋應用名稱或分類...',
  'apps.actionParams': '動作參數',
  'apps.actionRun': '執行',
  'apps.actionRunning': '執行中...',
  'apps.actionQueued': '已加入佇列',
  'apps.actionFailed': '操作失敗',
  'apps.actionSuccess': '操作成功',
  'apps.adminOnly': '僅限管理員操作',
  'apps.requiredFields': '請填寫必填參數: {fields}',
  'apps.confirmTitle': '{action} {app}？',
  'apps.confirmDestructive': '此操作可能無法復原。',
  'apps.installTitle': '安裝 {app}？',
  'apps.installDesc': '將在背景安裝 {app} v{version}。',
} satisfies Messages<typeof source>;
