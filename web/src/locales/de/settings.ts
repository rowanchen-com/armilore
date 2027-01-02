import type { Messages } from '../types';
import type source from '../zh-CN/settings';

export default {
  'set.scopeMetrics': 'Nur Metriken',
  'set.metricsHint':
    'Nur für die Erfassung von Metriken durch Prometheus. Als Bearer-Token verwenden.',
  'set.editToken': 'API-Token bearbeiten',
  'set.tokenOnce': 'Das Token wird nur einmal angezeigt. Vor dem Schließen sicher speichern.',
  'set.tokenScopeHint': 'Der Berechtigungsumfang lässt sich nach der Ausstellung nicht ändern.',
  'set.noExpiry': 'Unbefristet',
  'set.tokenIps': 'Erlaubte Quell-IPs',
  'set.addIp': 'Aktuelle IP {ip} hinzufügen',
  'set.tokenIpsHint':
    'Eine IP oder ein CIDR-Netz pro Zeile. Leer lassen, um alle Quellen zuzulassen. Bei einem Reverse-Proxy sieht das Panel in der Regel die IP des Proxys.',
  'set.anyIp': 'Alle',
  'set.tokenSearch': 'Nach Name, Inhaber oder IP suchen',
  'set.tokenInvalidExpiry': 'Wählen Sie einen Ablaufzeitpunkt in der Zukunft.',
  'set.tokenInvalidIps': 'Geben Sie eine gültige IP oder CIDR-Netzadresse wie 192.0.2.0/24 ein.',
  'set.tokenChanged':
    'Das Token wurde geändert oder gelöscht. Schließen Sie den Dialog und prüfen Sie die Liste erneut.',
  'set.tokenInvalidName': 'Geben Sie einen gültigen Token-Namen ein.',
  'set.releaseNotes': 'Versionshinweise',
  'set.checkedAt': 'Zuletzt geprüft',
  'set.publishedAt': 'Veröffentlicht',
  'set.checkHelp':
    'Neueste stabile Version auf GitHub suchen. Es wird nichts automatisch installiert.',
  'set.localHelp': 'Lokale Builds sind mit keinem stabilen Update-Kanal verbunden.',
  'set.localBuild': 'Lokaler Build',
  'set.stable': 'Stabil',
  'set.releasePage': 'Alle Versionen',
  'set.environment': 'Umgebung',
  'set.commit': 'Quellcode-Commit',
  'set.builtAt': 'Erstellt am',
  'set.buildId': 'Build',
  'set.brandSaved': 'Erscheinungsbild gespeichert',
  'set.logoInvalid': 'Wählen Sie ein gültiges Bild aus.',
  'set.logoDefault': 'Logo zurücksetzen',
  'set.changeLogo': 'Logo ändern',
  'set.panelName': 'Panelname',
  'set.general': 'Allgemein & Design',
  'set.access': 'Sicherheit & HTTPS',
  'set.members': 'Mitglieder',
  'set.tokens': 'API-Tokens',
  'set.theme': 'Farbschema',
  'set.light': 'Hell',
  'set.dark': 'Dunkel',
  'set.accent': 'Akzentfarbe',
  'set.language': 'Sprache',
  'set.cache.title': 'Cache-Einstellungen',
  'set.cache.summary': '{count} von {total} aktiviert · {duration}',
  'set.cache.configure': 'Konfigurieren',
  'set.cache.tabs': 'Aktive Tabs merken',
  'set.cache.pagination': 'Einträge pro Seite merken',
  'set.cache.refresh': 'Aktualisierungsintervalle merken',
  'set.cache.search': 'Suchbegriffe merken',
  'set.cache.duration': 'Speicherdauer',
  'set.cache.helper':
    'Die Dauer beginnt für jeden Wert mit der letzten Änderung. Danach gilt wieder der Standardwert.',
  'set.cache.24h': '24 Stunden',
  'set.cache.week': 'Eine Woche',
  'set.cache.month': 'Ein Monat',
  'set.cache.forever': 'Unbegrenzt',
  'set.cache.defaults': 'Standardwerte wiederherstellen',
  'set.cache.clear': 'Cache der Panel-Oberfläche in diesem Browser leeren',
  'set.cache.cleared': 'Cache der Panel-Oberfläche geleert',
  'set.cache.invalid':
    'Ungültige Cache-Einstellungen. Prüfen Sie die Optionen und die Speicherdauer.',
  'set.https': 'HTTPS für das Panel aktivieren',
  'set.httpsDesc':
    'Das Panel ist ausschließlich per TLS erreichbar. Sie können ein 20 Jahre gültiges, selbstsigniertes Zertifikat oder ein eigenes Zertifikat verwenden. Bei deaktiviertem HTTPS erfolgt die Verbindung per unverschlüsseltem HTTP.',
  'set.entrance': 'Geschützter Zugangspfad',
  'set.entranceReserved':
    'Dieser Pfad ist für das Panel reserviert. Wählen Sie einen anderen Pfad.',
  'set.entranceChange':
    'Beim Speichern wird der alte Zugang sofort ungültig und alle anderen Sitzungen werden beendet. Speichern Sie die neue Adresse als Lesezeichen.',
  'set.entranceHint': '6–64 lateinische Buchstaben, Ziffern, Binde- oder Unterstriche.',
  'set.listenHint': 'IP-Adresse und Port angeben, etwa 0.0.0.0:18080 oder [::]:18080.',
  'set.domainHint': 'Nur den Domainnamen eingeben, etwa panel.example.com.',
  'set.newAccess': 'Neue Panel-Adresse',
  'set.addressNow': 'Die alte Adresse wird beim Speichern ungültig. Notieren Sie die neue Adresse.',
  'set.domainNow':
    'Prüfen Sie, ob die neue Domain auf diesen Server verweist. Melden Sie sich nach dem Wechsel erneut an.',
  'set.listenerPending':
    'Änderungen an der Listen-Adresse oder an HTTPS werden nach einem Neustart des Panels wirksam.',
  'set.accessSaved': 'Zugriffseinstellungen gespeichert',
  'set.systemIp': 'Server-IP-Adresse',
  'set.systemIpHint':
    'Öffentliche oder private IP-Adresse eingeben. Für die automatische Erkennung leer lassen.',
  'set.systemIpInvalid':
    'Eine gültige IPv4- oder IPv6-Adresse eingeben. Loopback- und unspezifizierte Adressen sind unzulässig.',
  'set.listen': 'Adresse und Port',
  'set.bindDomain': 'Zugriff nur über die zugewiesene Domain',
  'set.password': 'Administratorpasswort ändern',
  'set.mfa': 'Zwei-Faktor-Authentifizierung (TOTP)',
  'set.updateTitle': 'Version & Updates',
  'set.currentVersion': 'Installierte Version',
  'set.upToDate': 'Auf dem neuesten Stand',
  'set.checkUpdate': 'Nach Updates suchen',
  'set.updateCheckFailed':
    'Versionsdaten sind derzeit nicht verfügbar. Versuchen Sie es später erneut.',
  'set.account': 'Konto & Sicherheit',
  'set.accountPassword': 'Passwort ändern',
  'set.accountHint':
    'Hier können Sie Ihr Anmeldepasswort ändern und die Zwei-Faktor-Authentifizierung (TOTP) einrichten oder deaktivieren.',
  'set.readOnly':
    'Mit Lesezugriff können Sie freigegebene Inhalte ansehen und Ihr Passwort sowie Ihre Zwei-Faktor-Authentifizierung verwalten. Alle weiteren Änderungen erfordern Administratorrechte.',
  'set.accentInk': 'Obsidianschwarz',
  'set.accentCobalt': 'Kobaltblau',
  'set.accentGold': 'Champagnergold',
  'set.accentIndigo': 'Indigo',
  'set.accentEmerald': 'Smaragdgrün',
  'set.accentRose': 'Rosenrot',
  'set.savedRestart':
    'Gespeichert. Starten Sie den Panelprozess neu, um die Änderungen zu übernehmen.',
  'set.passwordInvalid':
    'Geben Sie Ihr aktuelles Passwort und ein neues Passwort mit mindestens 12 Zeichen ein.',
  'set.currentPassword': 'Aktuelles Passwort',
  'set.newPassword': 'Neues Passwort (mindestens 12 Zeichen)',
  'set.updatePassword': 'Passwort aktualisieren',
  'set.addMember': 'Mitglied hinzufügen',
  'set.memberNameRule':
    'Der Benutzername muss mindestens 3 Zeichen und höchstens 100 Byte lang sein. Steuerzeichen sind unzulässig.',
  'set.passwordRule':
    'Das Passwort muss mindestens {min} Zeichen und höchstens {max} Byte lang sein. Es darf nicht nur aus Leerzeichen bestehen.',
  'set.usernameTaken': 'Dieser Benutzername ist bereits vergeben.',
  'set.passwordIncorrect': 'Das aktuelle Passwort ist falsch.',
  'set.username': 'Benutzername',
  'set.role': 'Rolle',
  'set.memberMfa': '2FA',
  'set.mfaOn': 'Ein',
  'set.mfaOff': 'Aus',
  'set.issueToken': 'Token ausstellen',
  'set.tokenScope': 'Berechtigungen',
  'set.initialPassword': 'Anfangspasswort (mindestens 8 Zeichen)',
  'set.roleOperator': 'Operator',
  'set.roleViewer': 'Betrachter',
  'set.roleAdmin': 'Administrator',
  'set.issueTokenTitle': 'API-Token ausstellen',
  'set.tokenName': 'Tokenname',
  'set.scopeRead': 'Nur Lesen',
  'set.scopeAdmin': 'Administrator',
  'set.memberDeleteTitle': 'Mitglied „{name}“ löschen?',
  'set.memberDeleteDesc':
    'Dieses Konto und alle zugehörigen API-Tokens und MCP-Schlüssel werden endgültig gelöscht.',
  'set.rbacHint':
    'Administratoren verwalten das Panel. Operatoren steuern zugewiesene Dienste. Betrachter haben nur Lesezugriff.',
  'set.allowedServices': 'Zugewiesene Instanzen',
  'set.operatorHint':
    'Operatoren können zugewiesene Instanzen starten, stoppen, neu starten und neu laden. Für alle anderen Instanzen haben sie nur Lesezugriff.',
  'set.manageMember': 'Verwalten',
  'set.editMemberTitle': 'Mitglied verwalten – {name}',
  'set.memberActive': 'Anmeldung erlaubt',
  'set.memberActiveDesc':
    'Wenn Sie das Konto deaktivieren, die Rolle ändern oder das Passwort bzw. die Zwei-Faktor-Authentifizierung zurücksetzen, enden alle Sitzungen des Mitglieds. Zugehörige API-Tokens werden widerrufen und MCP-Schlüssel deaktiviert.',
  'set.resetPasswordLabel': 'Passwort zurücksetzen (optional)',
  'set.resetPasswordPlaceholder': 'Für bestehendes Passwort leer lassen (sonst mind. 8 Zeichen)',
  'set.resetMfaLabel':
    'Zwei-Faktor-Authentifizierung bei Verlust des Authentifikators zurücksetzen',
  'set.memberUpdated': 'Mitgliedsrechte aktualisiert',
  'set.tokenDeleteTitle': 'Token „{name}“ löschen?',
  'set.tokenDeleteDesc': 'Clients, die dieses Token verwenden, verlieren sofort den Zugriff.',
  'set.replaceCert': 'Panel-Zertifikat ersetzen',
  'set.chooseCert': 'Zertifikat auswählen',
  'set.certApplied': 'Neue Verbindungen verwenden das neue Zertifikat',
  'set.certStored': 'Zertifikat für die nächste HTTPS-Aktivierung gespeichert',
  'set.certFollows':
    'Verknüpfte ACME-Zertifikate werden nach der Verlängerung automatisch im Panel aktualisiert.',
  'set.certLiveHint':
    'Die bisherige Zuordnung wird ersetzt. Neue Verbindungen nutzen das neue Zertifikat sofort.',
  'set.certOfflineHint': 'Das Panel verwendet derzeit HTTP. Der Austausch aktiviert HTTPS nicht.',
  'set.certOutOfSync':
    'Das Panel-Zertifikat weicht vom verknüpften Zertifikat ab. Bitte erneut bereitstellen.',
  'set.certSaveFirst': 'Zuerst die geänderten Zugriffseinstellungen speichern oder zurücksetzen.',
  'set.regenCertDesc':
    'Ein selbstsigniertes Zertifikat mit 20 Jahren Laufzeit wird erstellt. Browser können eine Warnung anzeigen.',
  'set.regenCertConfirm': 'Neu ausstellen',
  'set.updateAvailable': 'Update verfügbar',
  'set.installUpdate': 'Update installieren',
  'set.updateSpace':
    'Für das Dateisystem von {path} werden ca. {required} benötigt. Verfügbar sind {available}.',
  'set.updateSpaceLow': 'Speicherplatz freigeben und vor dem Update aktualisieren.',
  'set.updateTasksRunning':
    'Laufende Aufgaben: {count}. Warten Sie vor dem Update, bis sie abgeschlossen sind.',
  'set.updateRestartRequired':
    'Starten Sie das Panel zuerst neu und prüfen Sie die Anmeldung mit den neuen Zugriffseinstellungen.',
  'set.installUpdateTitle': 'Armilore-Update installieren?',
  'set.installUpdateDesc':
    'Datenbank und Konfiguration werden gesichert. Das Panel startet kurz neu und wird bei einem Startfehler zurückgerollt.',
  'set.updateStarted': 'Update gestartet. Das Panel wird kurz neu gestartet.',
  'set.updateRunning': 'Panel wird aktualisiert',
  'set.updateDownloading': 'Update wird heruntergeladen',
  'set.updateVerifying': 'Download und Build werden geprüft',
  'set.updateBackup': 'Sicherung der Datenbank und Konfiguration wird vorbereitet',
  'set.updateRestart': 'Panel wird neu gestartet und geprüft',
  'set.updateRestored': 'Update fehlgeschlagen. Die vorherige Version läuft wieder.',
  'set.updateSuccess': 'Update abgeschlossen',
  'set.updateFailed': 'Update fehlgeschlagen',
  'set.updateReconnect': 'Verbindung zum Panel wird wiederhergestellt…',
  'set.installerBusy':
    'Eine Installation, ein Update oder eine Änderung der Zugriffseinstellungen läuft. Bitte später erneut versuchen.',
  'set.updateChanged':
    'Das verfügbare Update hat sich geändert. Prüfen Sie vor der Installation die aktuelle Build-Nummer.',
  'set.updateUnknown':
    'Kein passender Update-Eintrag gefunden. Prüfen Sie die aktuelle Build-Nummer und das Update-Protokoll des Panels.',
  'set.updateUnconfirmed': 'Update-Status prüfen',
  'set.updateTimeout':
    'Nach zwei Minuten konnte keine Verbindung hergestellt werden. Das Update läuft möglicherweise noch. Prüfen Sie den Panel-Dienst und aktualisieren Sie den Status.',
  'set.updateRefreshHint':
    'Das Panel verwendet jetzt einen anderen Build. Speichern Sie Ihre Änderungen, bevor Sie die Seite neu laden.',
  'set.updateRefreshPage': 'Seite neu laden',
  'set.updateTarget': 'Ziel-Build',
  'set.updateFinishedAt': 'Beendet',
  'tkx.cancel': 'Abbrechen',
  'tkx.retry': 'Erneut versuchen',
  'tkx.stopping': 'Wird gestoppt',
  'tkx.stopWarning':
    'Beim Stoppen des Skripts können bereits vorgenommene Änderungen auf diesem Host bestehen bleiben. Prüfen Sie den Host vor einem erneuten Versuch.',
  'tkx.cancelled': 'Stopp angefordert. Warten auf das Prozessende.',
  'tkx.retried': 'Aufgabe für erneuten Versuch erfasst',
} satisfies Messages<typeof source>;
