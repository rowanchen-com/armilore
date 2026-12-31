import type { Messages } from '../types';
import type source from '../zh-CN/runtimes';

export default {
  'sql.searchConnections': 'Name, Engine, Host oder Benutzer',
  'sql.invalidConnectionName':
    'Name mit bis zu 128 Byte eingeben. Keine Schrägstriche und weder . noch ..',
  'sql.invalidHost': 'Hostnamen oder IP-Adresse eingeben. Den Port separat angeben.',
  'sql.invalidUsername': 'Gültigen Benutzernamen mit maximal 128 Byte eingeben.',
  'sql.local': 'Lokale Datenbanken',
  'sql.objects': 'Datenbanken',
  'sql.accounts': 'Konten',
  'sql.archives': 'Datenbank-Backups',
  'sql.encoding': 'Zeichensatz',
  'sql.collation': 'Sortierfolge',
  'sql.owner': 'Eigentümer',
  'sql.access': 'Zugriffsrechte',
  'sql.expiry': 'Gültig bis',
  'sql.tables': 'Tabellen',
  'sql.create': 'Datenbank erstellen',
  'sql.user': 'Konto erstellen',
  'sql.grant': 'Berechtigung erteilen',
  'sql.revoke': 'Berechtigung entziehen',
  'sql.password': 'Passwort ändern',
  'sql.dump': 'Sichern',
  'sql.restore': 'Datenbank wiederherstellen',
  'sql.exists': 'Dieser Name ist bereits vergeben. Wählen Sie einen anderen Datenbanknamen.',
  'sql.drop': 'Sichern und löschen',
  'sql.database': 'Datenbankname',
  'sql.emptyTarget':
    'Wählen Sie eine vorhandene, leere Datenbank aus. Stellen Sie nur Backups aus vertrauenswürdigen Quellen wieder her.',
  'sql.dropHint':
    'Vor dem Löschen wird ein Backup der Datenbank erstellt. Dienste, die diese Datenbank verwenden, werden unterbrochen.',
  'sql.noInstance': 'Keine lokalen SQL-Instanzen',
  'sql.linuxOnly':
    'Die Verwaltung lokaler SQL-Instanzen, Konten und Backups erfordert einen Linux-Host. Unter Linux wird sie automatisch aktiviert.',
  'sql.passwordRule': '12–100 Zeichen aus Buchstaben, Ziffern und _!@%+=.:-',
  'sql.nameRule':
    'Beginnen Sie mit einem Kleinbuchstaben. Erlaubt sind Kleinbuchstaben, Ziffern und Unterstriche.',
  'sql.editProfile': 'Verbindung bearbeiten',
  'sql.keepPassword':
    'Leer lassen, um das Passwort beizubehalten. Bei einem anderen Ziel müssen Sie es erneut eingeben.',
  'sql.clear': 'Gespeichertes Passwort löschen',
  'sql.profileOnly':
    'Beim Test wird mit diesen Zugangsdaten eine Leseabfrage oder ein PING ausgeführt. Beim Speichern wird nur das Verbindungsprofil im Panel aktualisiert.',
  'sql.testConnection': 'Verbindung testen',
  'sql.reachable': 'Geprüft',
  'sql.unreachable': 'Prüfung fehlgeschlagen',
  'sql.testSuccess': 'Verbindung geprüft ({ms} ms)',
  'sql.testFailed': 'Verbindung fehlgeschlagen – {error}',
  'sql.timeout': 'Die Aufgabe läuft möglicherweise noch. Prüfen Sie den Status unter „Aufgaben“.',
  'sql.selectTarget': 'Datenbank auswählen',
  'sql.syncHost': 'Vom Host synchronisieren',
  'sql.localHost': 'Nur lokal',
  'sql.sourceIp': 'Bestimmte IP',
  'sql.source': 'Datenbankinstanz',
  'sql.unmanaged': 'Das Format dieses Namens wird nicht unterstützt. Er kann nur angezeigt werden.',
  'runtime.dbProfiles': 'Externe Datenbanken',
  'runtime.addConnection': 'Verbindung hinzufügen',
  'runtime.engine': 'Datenbanksystem',
  'runtime.address': 'Adresse',
  'runtime.username': 'Benutzername',
  'runtime.password': 'Passwort',
  'runtime.addRemoteDb': 'Externe Datenbank hinzufügen',
  'runtime.connectionName': 'Verbindungsname',
  'runtime.deleteProfileTitle': 'Verbindung „{name}“ löschen?',
  'runtime.deleteProfileDesc':
    'Nur die gespeicherte Verbindung wird entfernt. Die Datenbank bleibt unverändert.',
  'project.checking': 'Projekt wird gespeichert…',
  'project.create': 'Neues Projekt',
  'project.destination': 'Veröffentlichen auf',
  'project.dynamic': 'Dynamischer Benutzer',
  'project.empty':
    'Fügen Sie einen lokalen HTTP-Dienst hinzu, um seinen Status zu prüfen und eine Domain zu verbinden.',
  'project.endpoint': 'Endpunkt und Websites',
  'project.endpointHint':
    'Die Anwendung muss hier lauschen. Beim Start muss der Prüfpfad HTTP 2xx zurückgeben.',
  'project.portBusy': 'Der Port ist bereits belegt. Wähle einen freien lokalen Port.',
  'project.executable':
    'Die Startdatei fehlt oder ist keine reguläre Datei. Prüfe den absoluten Pfad.',
  'project.permission': 'Die Startdatei ist nicht ausführbar. Prüfe die Dateirechte.',
  'project.separateDir':
    'Die Versionsverzeichnisse müssen getrennt sein und dürfen nicht ineinander liegen.',
  'project.oldCommand': 'Der Startbefehl verweist auf die vorherige Version.',
  'project.invalidUser':
    'Wähle einen vorhandenen Benutzer ohne Root-Rechte oder lass das Feld leer.',
  'project.health': 'Status prüfen',
  'project.impact': 'Anfragen an diese Websites werden unterbrochen.',
  'project.linked':
    'Ändern Sie zuerst das Proxy-Ziel oder entfernen Sie die verknüpften Websites, bevor Sie den Port ändern oder das Projekt löschen.',
  'project.path': 'Prüfpfad',
  'project.port': 'Lokaler Port',
  'project.publish': 'Website veröffentlichen',
  'project.return': 'Zu diesem Projekt zurückwechseln',
  'project.switch': 'Projekt wechseln',
  'project.detach':
    'Eine manuelle Konfiguration oder ein anderes Proxy-Ziel löst die Verknüpfung mit {name}. Das Projekt läuft weiter.',
  'project.switchHint':
    'Nur das primäre Proxy-Ziel ändert sich. Zertifikate und andere Regeln bleiben erhalten. Das bisherige Projekt läuft für einen möglichen Wechsel zurück weiter.',
  'project.userHint':
    'Für einen eigenen dynamischen Benutzer leer lassen oder einen vorhandenen Benutzer ohne Root-Rechte eingeben. Dauerhafte Daten gehören in STATE_DIRECTORY.',
  'project.prepare': 'Neue Version vorbereiten',
  'project.prepareHint':
    'Verwenden Sie ein separates Verzeichnis und einen freien Port. Die neue Version erhält ein eigenes Datenverzeichnis. Die Websites bleiben bis zur Freigabe auf der aktuellen Version.',
  'project.from': 'Erstellt aus {name}',
  'project.nameTaken': 'Dieser Dienstname ist bereits vergeben.',
  'project.portTaken': 'Dieser Port gehört zu {name}.',
  'project.restoreTo': 'Zurück zu {name}',
  'project.startPrevious': 'Starten Sie zuerst das vorherige Projekt.',
  'project.local': 'Lokales Verzeichnis',
  'project.inspect': 'Commit prüfen',
  'project.repoFolder': 'Unterverzeichnis',
  'project.repoRoot': 'Stammverzeichnis',
  'project.invalidFolder': 'Gib einen relativen Pfad wie services/api an.',
  'project.missingFolder': 'Im gewählten Commit fehlt dieses Verzeichnis.',
  'project.gitLinks':
    'Der Ordner enthält symbolische Links oder Submodule. Verwende ein vorbereitetes lokales Verzeichnis.',
  'project.gitHint':
    'Das öffentliche HTTPS-Repository muss direkt startbereit sein. Nur der gewählte Commit wird abgerufen. Es werden keine Abhängigkeiten installiert oder Builds ausgeführt. Verwenden Sie für Submodule und Symlinks ein lokales Verzeichnis.',
  'project.keepFiles':
    'Der Projektdienst wird entfernt. Code und Laufzeitdaten bleiben erhalten. Arbeitsverzeichnis ist {path}.',
  'project.fetch': 'Git-Commit abrufen',
  'project.stage': 'Separates Verzeichnis vorbereiten',
  'project.ready': 'Projekt bereit. Die Website-Zuordnung bleibt unverändert.',
  'project.gitChanged': 'Der Branch wurde aktualisiert. Prüfen Sie den Commit erneut.',
  'project.gitMissing':
    'Installieren Sie Git auf dem Server oder verwenden Sie ein lokales Verzeichnis.',
  'project.gitReadFailed':
    'Branch nicht lesbar. Prüfen Sie die öffentliche HTTPS-URL, den Branch und den Netzwerkzugriff.',
  'project.gitExists':
    'Das Verzeichnis existiert bereits. Wählen Sie einen anderen Namen oder das vorhandene lokale Verzeichnis.',
  'runtime.projectHosting': 'Projektverwaltung',
} satisfies Messages<typeof source>;
