import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[セッションが終了しました]',
  'term.newTab': '新しいタブ',
  'term.closeTab': 'タブを閉じる',
  'term.libraryUpdated': 'コマンドライブラリを更新しました',
  'term.libraryChanged': '他の端末で変更されました。再度開いて編集してください。',
  'term.sessionTarget': '接続先',
  'term.noContainers': '接続可能な稼働中のコンテナがありません',
  'term.snippets': 'コマンド集',
  'term.addSnippet': 'コマンドを追加',
  'term.snippetName': '名前',
  'term.snippetCommand': 'コマンド',
  'term.runSnippet': '実行',
  'term.insertSnippet': '挿入',
  'term.openHere': 'ここでターミナルを開く',
} satisfies Messages<typeof source>;
