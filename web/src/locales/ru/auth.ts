import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': 'Войдите снова.',
  'auth.adminRequired': 'Требуются права администратора',
  'login.username': 'Имя пользователя',
  'login.usernamePlaceholder': 'Введите имя пользователя',
  'login.password': 'Пароль',
  'login.passwordPlaceholder': 'Введите пароль',
  'login.mfaCode': 'Код двухфакторной проверки',
  'login.mfaPlaceholder': 'Введите 6 цифр из приложения',
  'login.submit': 'Войти',
  'login.signingIn': 'Вход…',
  'login.tooMany': 'Слишком много попыток. Повторите вход через 1 минуту.',
  'login.denied': 'Вход для этой учётной записи сейчас недоступен. Обратитесь к администратору.',
  'login.invalidCode': 'Неверный код. Введите актуальный 6-значный код.',
  'login.sessionFailed':
    'Не удалось открыть сеанс. Проверьте, разрешены ли в браузере файлы cookie для этого сайта.',
  'login.unavailable': 'Вход временно недоступен. Повторите попытку позже.',
  'login.error': 'Неверное имя или пароль',
  'factor.code': 'Введите 6 цифр',
  'factor.hint':
    'Отсканируйте QR-код в приложении аутентификации или добавьте секрет вручную. Затем введите 6 цифр для завершения настройки.',
  'factor.setup': 'Настроить двухфакторную проверку',
  'factor.enable': 'Проверить и включить',
  'factor.off': 'Отключить двухфакторную проверку',
  'factor.expired': 'Срок действия QR-кода истёк. Настройте двухфакторную аутентификацию заново.',
} satisfies Messages<typeof source>;
