import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[セッションが終了しました]',
  'term.newTab': '新しいタブ',
  'term.closeTab': 'タブを閉じる',
  'term.snippets': 'コマンド集',
  'term.addSnippet': 'コマンドを追加',
  'term.snippetName': '名前',
  'term.snippetCommand': 'コマンド',
  'term.runSnippet': '実行',
  'term.insertSnippet': '挿入',
  'term.openHere': 'ここでターミナルを開く',
} satisfies Messages<typeof source>;
