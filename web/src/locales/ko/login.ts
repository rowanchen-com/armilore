import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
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
} satisfies Messages<typeof source>;
