import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': '請重新登入。',
  'auth.adminRequired': '僅管理員可存取此頁面',
  'login.username': '使用者名稱',
  'login.usernamePlaceholder': '請輸入使用者名稱',
  'login.password': '密碼',
  'login.passwordPlaceholder': '請輸入登入密碼',
  'login.mfaCode': '兩步驗證碼',
  'login.mfaPlaceholder': '請輸入 6 位動態驗證碼',
  'login.submit': '立即登入',
  'login.signingIn': '驗證中...',
  'login.tooMany': '嘗試次數過多，請等待 1 分鐘再登入。',
  'login.denied': '此帳號暫時無法登入，請聯絡管理員。',
  'login.invalidCode': '驗證碼無效，請輸入最新的 6 位驗證碼。',
  'login.sessionFailed': '無法建立登入工作階段，請檢查瀏覽器是否允許此網站使用 Cookie。',
  'login.unavailable': '登入服務暫時無法使用，請稍後再試。',
  'login.error': '使用者名稱或密碼錯誤',
  'factor.code': '請輸入 6 位驗證碼',
  'factor.hint': '請用驗證器應用程式掃描 QR 碼，或手動新增密鑰，再輸入 6 位驗證碼完成綁定。',
  'factor.setup': '設定兩步驗證',
  'factor.enable': '驗證並啟用',
  'factor.off': '關閉兩步驗證',
  'factor.expired': 'QR Code 已過期，請重新設定兩步驗證。',
} satisfies Messages<typeof source>;
