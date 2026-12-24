import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
  'login.username': '使用者名稱',
  'login.usernamePlaceholder': '請輸入管理員使用者名稱',
  'login.password': '密碼',
  'login.passwordPlaceholder': '請輸入登入密碼',
  'login.mfaCode': '兩步驗證碼',
  'login.mfaPlaceholder': '請輸入 6 位動態驗證碼',
  'login.submit': '立即登入',
  'login.signingIn': '驗證中...',
  'login.error': '使用者名稱或密碼錯誤',
} satisfies Messages<typeof source>;
