import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': 'Panel-Snapshots',
  'backups.scopeHint': 'Enthält SQLite, Einstellungen und private Schlüssel. Sicher verwahren. Websites, Datenbanken und Volumes separat sichern.',
  'backups.trust': 'Nur vertrauenswürdige Snapshots bis 1 GiB importieren. Die Wiederherstellung erfolgt separat.',
  'backups.restartRestore': 'Snapshot wiederherstellen und Panel neu starten',
  'bk.ftpWarning': 'FTP überträgt Passwörter und Sicherungen im Klartext. Verwenden Sie möglichst SFTP.',
  'bk.importApp': 'Backup importieren',
  'bk.manageApp': 'Anwendungssicherungen',
  'bk.appArchiveHint':
    'Stellen Sie einen Eintrag unten wieder her oder laden Sie ein vertrauenswürdiges Backup von {name} hoch. Ohne den ursprünglichen Eintrag müssen Verzeichnisname, Compose-Dateien, .env und Einhängepunkte zur aktuellen Instanz passen. Stoppen Sie die App und bestätigen Sie die Wiederherstellung.',
  'bk.appArchiveLimit':
    'Wählen Sie eine Datei im Format .tar.gz, .tar.zst oder .zip mit bis zu 2 GiB.',
  'bk.appArchiveReady': 'Backup #{id} wurde geprüft und kann unten wiederhergestellt werden.',
  'backups.business': 'Backups von Anwendungsdatenbanken',
  'backups.verified': 'Snapshot geprüft',
  'backups.unregistered': 'Keine Prüfsumme hinterlegt',
  'backups.restore': 'Offline-Wiederherstellung',
  'backups.warning':
    'Die Wiederherstellung setzt Benutzer und Einstellungen zurück, löscht Sitzungen, API-Tokens und Operatorrechte für Instanzen und deaktiviert MCP-Schlüssel sowie Zeitpläne. Melden Sie sich erneut an und prüfen Sie Berechtigungen und Aufgaben.',
  'backups.procedure':
    'Vergewissern Sie sich, dass Sie Zugriff auf ein Administratorkonto im Snapshot haben. Führen Sie jede Zeile einzeln in einem unabhängigen Serverterminal aus. Vor der Wiederherstellung wird die Schemakompatibilität geprüft und das aktuelle Panel gesichert.',
  'backups.fileName': 'Dateiname',
  'backups.size': 'Größe',
  'backups.time': 'Zeitpunkt',
  'backups.download': 'Snapshot herunterladen',
  'backups.deleted': 'Backup-Snapshot gelöscht',
  'backups.deleteTitle': 'Snapshot „{name}“ löschen?',
  'backups.deleteDesc': 'Entfernt diese Backupdatei und ihre hinterlegte Prüfsumme endgültig.',
  'bk.pair': 'Websitedateien und Datenbank',
  'bk.includeDatabase': 'Verknüpfte Datenbank einbeziehen',
  'bk.pairHint':
    'Die Dateien werden vor dem Datenbankexport kopiert. Unterbrechen Sie Schreibzugriffe, damit die Daten konsistent bleiben. Im Panel gespeicherte Websiteeinstellungen und Zertifikate sind vom Archiv ausgeschlossen.',
  'bk.pairMaintenance':
    'Deaktivieren Sie vor der Wiederherstellung die Website oder aktivieren Sie den Wartungsmodus. Schließen Sie außerdem die Datenbanksitzungen.',
  'bk.pairRestore':
    'Vor dem Ersetzen des Websiteverzeichnisses und dem Import in die verknüpfte Datenbank werden die vorhandenen Daten gesichert. Gleichnamige Objekte können überschrieben werden. Schlägt der Import fehl, versucht das Panel, die Dateien zurückzusetzen. Prüfen Sie vor der Freigabe des Datenverkehrs, ob die Datenbank nur teilweise importiert wurde.',
  'bk.filesRecovered': 'Nur Dateien. Prüfen Sie die Datenbank separat.',
  'bk.pairFiles': 'Websitedateien werden gesichert',
  'bk.pairSql': 'Verknüpfte Datenbank wird exportiert',
  'bk.pairPack': 'Beide Kopien werden geprüft und gepackt',
  'bk.pairApply': 'Websitedateien und Datenbank werden wiederhergestellt',
  'bk.bindingChanged':
    'Die verknüpfte Datenbank hat sich geändert oder ist nicht verfügbar. Wählen Sie sie erneut aus.',
  'bk.siteFiles': 'Websitedateien',
  'bk.chooseSite': 'Website auswählen',
  'bk.filesOnly':
    'Enthält nur das Websiteverzeichnis. Datenbank und Websitekonfiguration werden separat verwaltet.',
  'bk.databaseOnly': 'Nur die oben angezeigte verknüpfte Datenbank wird gesichert.',
  'bk.history': 'Alle Backup-Einträge',
  'bk.targetHistory': 'Backups für dieses Ziel',
  'bk.siteUnavailable':
    'Die ursprüngliche Website oder das Verzeichnis hat sich geändert. Eine direkte Wiederherstellung ist nicht möglich.',
  'bk.previousDomain': 'Gespeichert als {domain}',
  'bk.selectAgain': 'Website nicht verfügbar. Wählen Sie eine andere Website.',
  'bk.schedule': 'Backup planen',
  'bk.scheduleSaved': 'Backup-Zeitplan gespeichert. Sie können ihn unter „Zeitpläne“ verwalten.',
  'bk.afterDeletion':
    'Die Zeitpläne für Dateibackups dieser Website werden pausiert. Vorhandene Kopien können Sie weiterhin herunterladen. Eine neue Website mit derselben Domain kann diese Backups nicht direkt wiederherstellen.',
  'bk.tabSnapshots': 'Panel-Snapshots',
  'bk.tabObjects': 'Objekt-Backups',
  'bk.tabCloud': 'Cloud-Speicher',
  'bk.createObject': 'Backup erstellen',
  'bk.scope': 'Backup-Umfang',
  'bk.scopePanel': 'Paneldatenbank',
  'bk.scopeWebsite': 'Websiteverzeichnis',
  'bk.scopeDatabase': 'SQL-Datenbank',
  'bk.scopeApp': 'Anwendungsverzeichnis',
  'bk.scopeDirectory': 'Benutzerdefiniertes Verzeichnis',
  'bk.previousDirectory':
    'Dieses Backup stammt aus einem früheren Verzeichnis unter demselben Pfad.',
  'bk.invalidDirectory':
    'Geben Sie einen absoluten Pfad an. Das Stammverzeichnis ist ausgeschlossen.',
  'bk.directoryReady': 'Quelle geprüft. Unterbrechen Sie Schreibzugriffe während des Backups.',
  'bk.directoryReplaced':
    'Der Pfad verweist jetzt auf ein anderes Verzeichnis. Prüfen Sie dessen Inhalt und das Uploadziel.',
  'bk.acceptDirectory': 'Dieses Verzeichnis für künftige Backups verwenden',
  'bk.directoryExcludes': 'Ausschlüsse',
  'bk.excludeHint':
    'Ein Muster pro Zeile, bis zu 128. Verwenden Sie cache/tmp relativ zur Quelle oder *.log für alle Verzeichnisebenen.',
  'bk.lastDirectory': 'Letzter Wiederherstellungsort',
  'bk.backupDirectory': 'Verzeichnis sichern',
  'bk.directoryPath': 'Quellverzeichnis',
  'bk.directoryHint':
    'Versteckte Dateien sind enthalten. Wählen Sie ein echtes Verzeichnis außerhalb der Paneldaten und Backups, das keine weiteren Einhängepunkte enthält.',
  'bk.restoreDirectory': 'In neuem Verzeichnis wiederherstellen',
  'bk.restoreParent': 'Übergeordnetes Zielverzeichnis',
  'bk.restoredName': 'Neuer Verzeichnisname',
  'bk.restoreDirectoryHint':
    'Das geprüfte Archiv wird in ein neues Verzeichnis entpackt. Quelle und vorhandene Ziele bleiben unverändert.',
  'bk.chooseApp': 'Installierte Anwendung auswählen',
  'bk.noApps': 'Keine geeigneten Anwendungen.',
  'bk.appMissing': 'Die ursprüngliche Instanz wurde entfernt. Wählen Sie eine andere Instanz.',
  'bk.appUnavailable':
    'Die ursprüngliche Instanz wurde entfernt oder ihre Version hat sich geändert. Eine direkte Wiederherstellung ist nicht möglich.',
  'bk.coldApp':
    'Stoppen Sie den Dienst, bevor Sie sein Datenverzeichnis sichern. Auch geplante Backups werden abgebrochen, wenn der Dienst läuft.',
  'bk.liveSql': 'Einzelne Datenbank im laufenden Betrieb sichern',
  'bk.sqlUnavailable':
    'Die angeforderte Datenbankinstanz ist nicht verfügbar. Wählen Sie eine andere Instanz.',
  'bk.appFiles':
    'Das Archiv enthält dieses Verzeichnis. Die Instanzeinstellungen bleiben im Backup-Eintrag des Panels gespeichert. Sichern Sie externe Einhängepunkte, Docker-Volumes und Datenbanken separat.',
  'bk.appBusy': '{name} vor der Wiederherstellung stoppen',
  'bk.appBusyHint':
    'Stoppen Sie diese Dienste oder Container im Tab „Status“ und versuchen Sie die Wiederherstellung erneut.\n\n{services}',
  'bk.unpacking': 'Verzeichnis wird entpackt und geprüft',
  'bk.appSettings':
    'Das gesamte App-Verzeichnis und die Instanzeinstellungen werden aus diesem Backup wiederhergestellt.',
  'bk.rollbackStopped': 'Ohne Start zurücksetzen',
  'bk.rollbackBeforeRestore':
    'Setzen Sie zuerst das Image und die Einstellungen zurück und bestätigen Sie dann die Datenwiederherstellung.',
  'bk.externalSources': 'Enthaltene externe Datenquellen · {count}',
  'bk.projectDowntime':
    'Während der Archivierung wird der Container gestoppt. Das Panel versucht, ihn vor dem Hochladen wieder zu starten.',
  'bk.remainStopped': 'Der Container ist gestoppt und bleibt gestoppt.',
  'bk.projectSchedule':
    'Jeder Durchlauf stoppt den Container, falls er läuft, und versucht, ihn nach der Archivierung wieder zu starten. Gestoppte Container bleiben gestoppt. Prüfen Sie den Zeitplan erneut, wenn sich Image, Einstellungen oder Einhängepunkte ändern.',
  'bk.projectScope':
    'Enthält die Projektdateien und die aufgeführten Einhängepunkte. Die beschreibbare Schicht und das Image sind ausgeschlossen. Die Wiederherstellung erfordert die ursprüngliche Installation, das Image und den Backup-Eintrag im Panel.',
  'bk.projectChanged':
    'Image, Einstellungen oder Einhängepunkte haben sich geändert. Ich habe den neuen Backup-Umfang geprüft und akzeptiere ihn.',
  'bk.resuming': 'Ursprünglicher Container wird wieder gestartet',
  'bk.resumed': 'Ursprünglicher Container läuft',
  'bk.resumeFailed': 'Neustart konnte nicht bestätigt werden. Prüfen Sie den Dienst.',
  'bk.notEnoughSpace':
    'Geben Sie Speicherplatz auf dem Backup-Datenträger frei und aktualisieren Sie die Ansicht.',
  'bk.archiveCapacity':
    'Einschließlich einer Reserve von 512 MiB werden voraussichtlich {required} benötigt. Verfügbar sind {available}.',
  'bk.scopeCompose': 'Compose-Projekt',
  'bk.composeEntry': 'Backup und Wiederherstellung',
  'bk.pickCompose': 'Lokales Projekt auswählen',
  'bk.noCompose': 'Keine verwalteten lokalen Projekte',
  'bk.composeMembers': 'Container: {count} · Davon aktiv: {running}',
  'bk.composePause':
    'Beim Backup werden laufende Container gestoppt. Nach der Archivierung wird versucht, sie in der Reihenfolge ihrer Abhängigkeiten wieder zu starten. Gestoppte Container bleiben gestoppt.',
  'bk.composeScope':
    'Enthält den Projektordner, .env und die Daten der aufgeführten Einhängepunkte. Diese können Passwörter enthalten. Images und beschreibbare Containerschichten sind ausgeschlossen.',
  'bk.restoreCompose': 'Als neues Projekt wiederherstellen',
  'bk.newCompose': 'Neuer Projektname',
  'bk.composeNameHint':
    'Wählen Sie einen anderen Namen, der mit einem Kleinbuchstaben oder einer Ziffer beginnt. Binde- und Unterstriche sind erlaubt.',
  'bk.composeRestoreHint':
    'Die Daten werden in neuen Verzeichnissen und Volumes wiederhergestellt. Die Quelle bleibt unverändert. Prüfen Sie Ports, .env und externe Verbindungen, bevor Sie das neue Projekt manuell starten.',
  'bk.cloudCopies': 'Kopien verwalten',
  'bk.localPresent': 'Lokale Datei vorhanden',
  'bk.unchecked': 'Cloud-Kopie noch nicht geprüft',
  'bk.verifyLocal': 'Lokale Kopie prüfen',
  'bk.savedDigest': 'Gespeicherter SHA-256-Wert',
  'bk.localDigest': 'Lokaler SHA-256-Wert',
  'bk.localMismatch':
    'Die Datei weicht vom Backup-Eintrag ab. Prüfen Sie die lokale Datei oder laden Sie eine verifizierte Cloud-Kopie herunter.',
  'bk.verifyCloud': 'Cloud-Kopie prüfen',
  'bk.cloudVerified': 'Cloud-Prüfung erfolgreich',
  'bk.cloudFailed': 'Cloud-Prüfung fehlgeschlagen',
  'bk.localReleased': 'Lokale Kopie entfernt',
  'bk.releaseLocal': 'Lokale Kopie entfernen',
  'bk.readCost':
    'Jede Aktion liest {size} aus dem Speicher, um die Größe und den SHA-256-Wert zu prüfen. Für die Übertragung können Kosten anfallen. SFTP erfordert außerdem temporären Speicherplatz.',
  'bk.releaseConfirm':
    'Beide Kopien erneut prüfen. Bestehen beide die Prüfung, wird die lokale Datei „{name}“ gelöscht. Die Cloud-Kopie und der Eintrag bleiben erhalten.',
  'bk.removeLastCloud':
    'Die lokale Datei fehlt. Wenn Sie „{name}“ aus dem Cloud-Speicher löschen und den Eintrag entfernen, bleibt keine Kopie für die Wiederherstellung über dieses Panel.',
  'bk.upgradeImage':
    'Das Panel sichert das aktuelle Projekt und die eingehängten Daten. Anschließend erstellt es den Container mit dem ursprünglichen Image „{image}“ neu.',
  'bk.restoreStorage':
    'Die Daten werden in neuen Docker-Volumes oder Verzeichnissen im Projekt wiederhergestellt. Compose verwendet die neuen Einhängepunkte. Die ursprünglichen Volumes und externen Verzeichnisse bleiben erhalten.',
  'bk.appRestore':
    'Unterbrechen Sie andere Schreibzugriffe. Starten Sie die App nach der Wiederherstellung manuell.',
  'bk.manualName': 'Manuell eingeben',
  'bk.keepAgents': 'Bestehende Agentenregistrierungen beibehalten',
  'bk.keepHint':
    'Standardmäßig werden alle Agentenregistrierungen gelöscht. Behalten Sie nur übereinstimmende Knoten mit geprüften lokalen Zugangsdaten. Die wiederhergestellten Paneladministratoren können diese Knoten steuern.',
  'bk.profile': 'Datenbankprofil',
  'bk.single': 'Datenbankname',
  'bk.byName': 'Einzelne Datenbank',
  'bk.instance': 'Gesamte Instanz (eine Datei)',
  'bk.instanceHint':
    'Alle Datenbanken dieser Verbindung werden gemeinsam in einem Archiv gesichert. Die Wiederherstellung betrifft die gesamte Instanz.',
  'bk.listDatabases': 'Datenbanken auflisten',
  'bk.planChanged':
    'Backup oder Ziel hat sich geändert. Aktualisieren Sie die Liste und versuchen Sie es erneut.',
  'bk.recreateTitle': '„{name}“ neu erstellen und die Daten wiederherstellen?',
  'bk.recreateDefaults':
    'Die Datenbank wird mit den gespeicherten Einstellungen für Zeichencodierung und Sortierung erstellt ({settings}).',
  'bk.instanceDestination': 'Zielinstanz',
  'bk.instanceChoose':
    'Die ursprüngliche Instanz wurde geändert oder entfernt. Wählen Sie bei der Wiederherstellung ein Ziel.',
  'bk.instanceAbsent':
    'Keine Instanz von {package} verfügbar. Installieren Sie Version {version} oder höher und aktualisieren Sie die Ansicht.',
  'bk.instanceSwitch':
    'Das Ziel hat sich geändert. Prüfen Sie nach der Wiederherstellung die Kontoberechtigungen und Websiteverbindungen. Bestehende Verbindungen bleiben unverändert.',
  'bk.instanceTotals':
    'Tabellen {tables} · Ansichten {views} · Sequenzen {sequences} · Routinen {routines} · Trigger {triggers} · Ereignisse {events}',
  'bk.instanceOlder':
    'Die Zielversion ist älter als die Version der Backup-Quelle. Wählen Sie dieselbe oder eine neuere Version.',
  'bk.instanceCase':
    'Die Regeln für die Groß- und Kleinschreibung von Tabellennamen unterscheiden sich. Wählen Sie eine Instanz mit derselben Einstellung für lower_case_table_names wie an der Quelle.',
  'bk.instanceGone':
    'Die Datenbank „{name}“ wurde auf dieser Instanz nicht gefunden. Aktualisieren Sie die Ansicht oder zeigen Sie alle Datenbanken an.',
  'bk.instanceCheck': 'Anzahl der Datenbankobjekte wird nach Typ geprüft',
  'bk.instanceChecked': 'Objektanzahl stimmt für jeden Typ überein',
  'bk.instanceFetch':
    'Die Aufgabe ruft das Backup von {storage} ab, prüft es und behält eine lokale Kopie.',
  'bk.instanceAlternate': 'Neuen Namen verwenden',
  'bk.instanceOriginal': 'Ursprünglichen Namen verwenden',
  'bk.instanceOccupied':
    'Das Ziel enthält Objekte. Wählen Sie eine neue oder leere Datenbank, um keine Daten zu überschreiben.',
  'bk.instanceSettings':
    'Das Ziel verwendet {current}, das Backup hingegen {archived}. Wählen Sie eine neue Datenbank.',
  'bk.instanceEmpty':
    'Das Backup wird in der vorhandenen leeren Datenbank „{name}“ wiederhergestellt.',
  'bk.instanceCreate': 'Die Aufgabe erstellt „{name}“ und stellt das Backup darin wieder her.',
  'bk.restoreInstanceHint':
    'Stellen Sie nur vertrauenswürdige Backups wieder her. Unterbrechen Sie zuerst externe Schreibzugriffe und prüfen Sie anschließend die Kontoberechtigungen. Bei einem Fehler bleibt das Ziel zur Prüfung erhalten.',
  'bk.instanceFetchRestore': 'Abrufen und wiederherstellen',
  'bk.recreateHint':
    'Die ursprüngliche Datenbank fehlt oder ist für dieses Konto nicht sichtbar. Ist der Name bereits vergeben, wird die Erstellung abgebrochen. Bei einem Importfehler bleibt die neue Datenbank zur Prüfung erhalten. Prüfen Sie nach der Wiederherstellung die Kontoberechtigungen.',
  'bk.differentDefaults':
    'Die aktuellen Einstellungen ({current}) weichen von denen im Backup ({archived}) ab. Beim Import bleiben die aktuellen Einstellungen erhalten.',
  'bk.recreate': 'Neu erstellen und wiederherstellen',
  'bk.verifying': 'Backup-Datei wird geprüft',
  'bk.safeguard': 'Sicherungskopie vor der Wiederherstellung wird erstellt',
  'bk.recreating': 'Datenbank wird neu erstellt',
  'bk.importing': 'Daten werden importiert',
  'bk.recreated': 'Datenbank neu erstellt',
  'bk.restoreSingle':
    'Nur diese Datenbank wird wiederhergestellt. Vorhandene Objekte können ersetzt werden. Zuerst wird eine lokale Sicherungskopie erstellt. Stoppen Sie Schreibzugriffe und geben Sie zur Bestätigung den Datenbanknamen ein.',
  'bk.storage': 'Ziel für Cloud-Uploads',
  'bk.localOnly': 'Nur lokal',
  'bk.addStorage': 'Speicherziel hinzufügen',
  'bk.editStorage': 'Remotespeicher bearbeiten',
  'bk.storageSaved': 'Remotespeicher gespeichert',
  'bk.keepSecret': 'Leer lassen, um die Zugangsdaten zu behalten',
  'bk.storageUsage': '{schedules} Zeitpläne · {copies} Sicherungen',
  'bk.storageLinked':
    'Dieser Speicherort wird von {schedules} Zeitplänen und {copies} Sicherungen verwendet. Sie können die Zugangsdaten ändern. Legen Sie für einen anderen Ort ein neues Ziel an.',
  'bk.deleteStorage': 'Remotespeicher „{name}“ löschen?',
  'bk.sftpKeyPath': 'Pfad zur privaten Schlüsseldatei (optional)',
  'bk.sftpKeyPem': 'Oder privaten OpenSSH-Schlüssel einfügen',
  'bk.virtualHost': 'Bucket-Subdomain verwenden',
  'bk.storageType': 'Protokoll',
  'bk.endpoint': 'Endpunkt / Host',
  'bk.region': 'Region',
  'bk.bucket': 'Bucket',
  'bk.prefix': 'Pfadpräfix auf dem Zielserver',
  'bk.testTarget': 'Verbindung testen',
  'bk.testOk': 'Speicherziel erreichbar',
  'bk.restore': 'Wiederherstellen',
  'bk.restoreDatabase':
    'Alle Datenbanken des Profils werden importiert. Zuerst wird eine lokale Sicherungskopie erstellt. Bei einem Abbruch können Änderungen teilweise bestehen bleiben und eine manuelle Wiederherstellung erfordern. Geben Sie zur Bestätigung den Profilnamen ein.',
  'bk.removeCopies':
    'Den Eintrag, die Kopie auf dem Zielserver und die lokale Objektdatei für „{name}“ löschen. Panel-Snapshots werden separat verwaltet.',
  'bk.remoteOnly': 'Nur in der Cloud',
  'bk.missing': 'Datei fehlt',
  'bk.protected': 'Sicherungskopie geschützt',
  'bk.applying': 'Wiederherstellung läuft',
  'bk.interrupted': 'Wiederherstellung unterbrochen',
  'bk.restoreFailed': 'Wiederherstellung fehlgeschlagen',
  'bk.recovered': 'Sicherungskopie wiederhergestellt',
  'bk.safety': 'Sicherungskopie #{id}',
  'bk.recover': 'Sicherungskopie wiederherstellen',
  'bk.recoverHint':
    'Die aktuellen Daten für „{name}“ durch die Sicherungskopie #{id} ersetzen. Bestätigen Sie, dass keine Schreibzugriffe mehr erfolgen.',
  'bk.retrieve': 'Abrufen',
  'bk.retrieved': 'Cloud-Kopie abgerufen und geprüft.',
  'bk.restoreTitle': '„{name}“ aus Backup wiederherstellen?',
  'bk.restoreDesc':
    'Prüft zuerst die Integrität per SHA-256 und stellt dann das Zielverzeichnis oder die Zieldatenbank wieder her.',
  'bk.restored': 'Backup erfolgreich wiederhergestellt',
  'bk.sftpPort': 'SSH-Port',
} satisfies Messages<typeof source>;
