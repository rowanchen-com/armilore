import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[сеанс завершён]',
  'term.newTab': 'Новая вкладка',
  'term.closeTab': 'Закрыть вкладку',
  'term.libraryUpdated': 'Библиотека команд обновлена',
  'term.libraryChanged': 'Команда изменена на другом устройстве. Откройте её заново.',
  'term.sessionTarget': 'Цель подключения',
  'term.noContainers': 'Нет доступных запущенных контейнеров',
  'term.snippets': 'Команды',
  'term.addSnippet': 'Добавить команду',
  'term.snippetName': 'Название',
  'term.snippetCommand': 'Команда',
  'term.runSnippet': 'Выполнить',
  'term.insertSnippet': 'Вставить',
  'term.openHere': 'Открыть терминал здесь',
} satisfies Messages<typeof source>;
