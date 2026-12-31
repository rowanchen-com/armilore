import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[세션 종료됨]',
  'term.newTab': '새 탭',
  'term.closeTab': '탭 닫기',
  'term.libraryUpdated': '명령 모음을 업데이트했습니다',
  'term.libraryChanged': '다른 기기에서 변경되었습니다. 다시 열어 편집하세요.',
  'term.sessionTarget': '연결 대상',
  'term.noContainers': '연결 가능한 실행 중인 컨테이너가 없습니다',
  'term.snippets': '명령어 모음',
  'term.addSnippet': '명령어 추가',
  'term.snippetName': '이름',
  'term.snippetCommand': '명령어',
  'term.runSnippet': '실행',
  'term.insertSnippet': '입력',
  'term.openHere': '여기서 터미널 열기',
} satisfies Messages<typeof source>;
