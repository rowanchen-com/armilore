import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': '다시 로그인하세요.',
  'auth.adminRequired': '관리자만 이 페이지에 접근할 수 있습니다.',
  'login.username': '사용자 이름',
  'login.usernamePlaceholder': '사용자 이름 입력',
  'login.password': '비밀번호',
  'login.passwordPlaceholder': '비밀번호 입력',
  'login.mfaCode': '2단계 인증 코드',
  'login.mfaPlaceholder': '인증 앱의 6자리 코드 입력',
  'login.submit': '로그인',
  'login.signingIn': '로그인 중…',
  'login.tooMany': '로그인 시도 횟수가 너무 많습니다. 1분 후 다시 시도하세요.',
  'login.denied': '현재 이 계정으로 로그인할 수 없습니다. 관리자에게 문의하세요.',
  'login.invalidCode': '인증 코드가 올바르지 않습니다. 최신 6자리 코드를 입력하세요.',
  'login.sessionFailed':
    '세션을 시작할 수 없습니다. 브라우저가 이 사이트의 쿠키를 허용하는지 확인하세요.',
  'login.unavailable': '현재 로그인할 수 없습니다. 잠시 후 다시 시도하세요.',
  'login.error': '사용자 이름 또는 비밀번호가 올바르지 않습니다.',
  'factor.code': '6자리 인증 코드 입력',
  'factor.hint':
    '인증 앱으로 QR 코드를 스캔하거나 비밀 키를 직접 추가한 후 6자리 코드를 입력해 설정을 완료하세요.',
  'factor.setup': '2단계 인증 설정',
  'factor.enable': '확인 후 사용',
  'factor.off': '2단계 인증 끄기',
  'factor.expired': 'QR 코드가 만료되었습니다. 2단계 인증을 다시 설정하세요.',
} satisfies Messages<typeof source>;
