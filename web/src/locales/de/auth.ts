import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': 'Bitte melden Sie sich erneut an.',
  'auth.adminRequired': 'Administratorrechte erforderlich',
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
  'factor.code': '6-stelligen Code eingeben',
  'factor.hint':
    'Scannen Sie den QR-Code mit Ihrer Authenticator-App oder geben Sie den Schlüssel manuell ein. Geben Sie anschließend den 6-stelligen Code ein, um die Einrichtung abzuschließen.',
  'factor.setup': 'Zwei-Faktor-Authentifizierung einrichten',
  'factor.enable': 'Prüfen und aktivieren',
  'factor.off': 'Zwei-Faktor-Authentifizierung deaktivieren',
  'factor.expired':
    'Der QR-Code ist abgelaufen. Richten Sie die Zwei-Faktor-Authentifizierung erneut ein.',
} satisfies Messages<typeof source>;
