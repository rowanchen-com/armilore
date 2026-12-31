import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[세션 종료됨]',
  'term.newTab': '새 탭',
  'term.closeTab': '탭 닫기',
  'term.snippets': '명령어 모음',
  'term.addSnippet': '명령어 추가',
  'term.snippetName': '이름',
  'term.snippetCommand': '명령어',
  'term.runSnippet': '실행',
  'term.insertSnippet': '입력',
  'term.openHere': '여기서 터미널 열기',
} satisfies Messages<typeof source>;
