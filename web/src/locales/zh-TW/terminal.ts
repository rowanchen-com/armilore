import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[工作階段已關閉]',
  'term.newTab': '新增分頁',
  'term.closeTab': '關閉分頁',
  'term.snippets': '常用指令',
  'term.addSnippet': '新增指令',
  'term.snippetName': '名稱',
  'term.snippetCommand': '指令內容',
  'term.runSnippet': '立即執行',
  'term.insertSnippet': '填入終端機',
  'term.openHere': '在此開啟終端機',
} satisfies Messages<typeof source>;
