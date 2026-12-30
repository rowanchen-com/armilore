import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
  'login.username': 'ユーザー名',
  'login.usernamePlaceholder': 'ユーザー名を入力',
  'login.password': 'パスワード',
  'login.passwordPlaceholder': 'パスワードを入力',
  'login.mfaCode': '2 要素認証コード',
  'login.mfaPlaceholder': '認証アプリの 6 桁のコードを入力',
  'login.submit': 'ログイン',
  'login.signingIn': '認証中…',
  'login.tooMany': 'ログイン試行回数が多すぎます。1 分後にもう一度お試しください。',
  'login.denied': 'このアカウントでは現在ログインできません。管理者にお問い合わせください。',
  'login.invalidCode': '認証コードが無効です。最新の 6 桁のコードを入力してください。',
  'login.sessionFailed':
    'セッションを開始できません。このサイトの Cookie がブラウザーで許可されているか確認してください。',
  'login.unavailable': '現在ログインできません。しばらくしてからお試しください。',
  'login.error': 'ユーザー名またはパスワードが正しくありません',
} satisfies Messages<typeof source>;
