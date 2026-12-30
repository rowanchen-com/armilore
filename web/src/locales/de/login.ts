import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
  'login.username': 'Benutzername',
  'login.usernamePlaceholder': 'Benutzernamen eingeben',
  'login.password': 'Passwort',
  'login.passwordPlaceholder': 'Passwort eingeben',
  'login.mfaCode': 'Zwei-Faktor-Code',
  'login.mfaPlaceholder': '6-stelligen Code aus der Authenticator-App eingeben',
  'login.submit': 'Anmelden',
  'login.signingIn': 'Anmeldung läuft …',
  'login.tooMany': 'Zu viele Versuche. Bitte nach 1 Minute erneut anmelden.',
  'login.denied':
    'Eine Anmeldung mit diesem Konto ist derzeit nicht möglich. Wenden Sie sich an die Administration.',
  'login.invalidCode': 'Ungültiger Code. Geben Sie den aktuellen 6-stelligen Code ein.',
  'login.sessionFailed':
    'Sitzung konnte nicht gestartet werden. Prüfen Sie, ob Ihr Browser Cookies für diese Website zulässt.',
  'login.unavailable':
    'Die Anmeldung ist vorübergehend nicht verfügbar. Versuchen Sie es später erneut.',
  'login.error': 'Benutzername oder Passwort falsch',
} satisfies Messages<typeof source>;
