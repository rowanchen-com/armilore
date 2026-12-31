import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[工作階段已關閉]',
  'term.newTab': '新增分頁',
  'term.closeTab': '關閉分頁',
  'term.libraryUpdated': '快速指令庫已更新',
  'term.libraryChanged': '指令已在其他裝置修改，請重新開啟後再編輯。',
  'term.sessionTarget': '連線目標',
  'term.noContainers': '沒有可連線的執行中容器',
  'term.snippets': '常用指令',
  'term.addSnippet': '新增指令',
  'term.snippetName': '名稱',
  'term.snippetCommand': '指令內容',
  'term.runSnippet': '立即執行',
  'term.insertSnippet': '填入終端機',
  'term.openHere': '在此開啟終端機',
} satisfies Messages<typeof source>;
