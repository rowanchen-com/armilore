import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.runtimeOptions': 'Versionen verwalten',
  'apps.runtimeChanged':
    'Die Installation lässt sich nicht eindeutig bestimmen. Aktualisieren Sie die Liste der installierten Apps.',
  'apps.rebuildScope':
    'Beim Neuerstellen wird diese Version ersetzt und der Dienst unterbrochen. Beim Wechsel der Websites bleibt diese Installation erhalten.',
  'apps.chooseRuntime': 'Zielversion auswählen',
  'apps.noRuntime': 'Keine weiteren Versionen verfügbar. Synchronisieren Sie zuerst den App-Store.',
  'apps.switchScope':
    '{count} Websites nutzen diese Version. Wählen Sie eine andere Version aus, um Erweiterungen zu vergleichen und Websites auszuwählen.',
  'apps.runtimeStopped':
    'Der FPM-Socket der Zielversion ist nicht verfügbar. Starten Sie die Version und aktualisieren Sie die Ansicht.',
  'apps.moduleReportEmpty': 'Keine geladenen Erweiterungen gemeldet.',
  'apps.moduleReportFailed': 'Erweiterungen konnten nicht geprüft werden.',
  'apps.missingModules': 'In der Zielversion fehlen folgende Erweiterungen – {modules}',
  'apps.modulesMatch': 'Alle {count} geladenen Erweiterungen sind in der Zielversion vorhanden.',
  'apps.reviewModules':
    'Ich habe die Anforderungen der Websites geprüft. Mir ist bewusst, dass fehlende Erweiterungen zu Ausfällen führen können.',
  'apps.parallelInstall':
    'Installiert die Version parallel zur aktuellen. Unterstützte Build-Optionen und Erweiterungen sind vorausgewählt. Die Konfigurationsdateien bleiben getrennt. Kehren Sie anschließend hierher zurück, um die Websites zu prüfen und umzustellen.',
  'apps.noBoundSites': 'Keine Website nutzt diese Version.',
  'apps.confirmSwitch':
    '{count} Websites von {from} auf {to} umstellen. Jede Website wird einzeln geprüft und neu geladen. Beide Versionen bleiben verfügbar, sodass Sie zurückwechseln können.',
  'apps.templates': 'Vorlagen',
  'apps.templateScope':
    'Verwenden Sie diese Auswahl für mehrere Versionen von {app} auf diesem Host. Das Anwenden einer Vorlage ändert nur die Auswahl.',
  'apps.saveChoices': 'Als neue Vorlage speichern',
  'apps.chooseFirst': 'Wählen Sie Einträge aus, bevor Sie eine Vorlage speichern.',
  'apps.useCurrentChoices': 'Inhalt durch die aktuelle Auswahl ersetzen',
  'apps.templateConflict':
    'Prüfen Sie die aktualisierte Liste. Die Vorlage wurde geändert, der Name ist vergeben oder das Limit von 64 Vorlagen ist erreicht.',
  'apps.templateUnavailable': 'Einige Optionen sind in dieser Liste nicht verfügbar.',
  'apps.applySelection': 'Anwenden',
  'apps.deleteTemplateHint': 'Installierte Apps und Module bleiben unverändert.',
  'apps.allModules': 'Alle Erweiterungen',
  'apps.skippedExtensions':
    'Für {count} geladene Erweiterungen wurden die aktuellen Versionen beibehalten.',
  'apps.addBuildModules': 'Zusätzliche Module – {items}',
  'apps.removeBuildModules':
    'Wenn Sie {items} aus diesem Build entfernen, können abhängige Dienste eventuell nicht mehr starten.',
  'apps.buildModulesChanged':
    'Die Build-Module haben sich geändert. Aktualisieren Sie die Instanz und prüfen Sie Ihre Auswahl.',
  'apps.checkExtension': 'Prüfen Sie vor der Installation die Kompatibilität mit {version}.',
  'apps.notPreselected':
    'Prüfen Sie die folgenden, nicht vorausgewählten Erweiterungen manuell – {items}',
  'apps.installMissing': 'Fehlende Erweiterungen für {version} installieren',
  'apps.extensionScope':
    'Nur {version} wird geändert. Anschließend werden die Erweiterungen erneut geprüft. Die Websites behalten ihre aktuelle Version.',
  'apps.snap.title': 'Konfigurationsverlauf',
  'apps.snap.create': 'Snapshot der aktuellen Konfiguration erstellen',
  'apps.snap.scope':
    'Enthält nur die Konfiguration. Websitedateien und Datenbankinhalte sind ausgeschlossen. Die letzten 20 automatisch vor Änderungen erstellten Snapshots werden aufbewahrt.',
  'apps.snap.unavailable':
    '{count} Einträge sind nicht lesbar oder gehören zu einer anderen Installation.',
  'apps.snap.manual': 'Manuell',
  'apps.snap.upgrade': 'Vor dem Upgrade',
  'apps.snap.reconfigure': 'Vor der Neukonfiguration',
  'apps.snap.restore': 'Vor der Wiederherstellung',
  'apps.snap.edit': 'Vor der Bearbeitung',
  'apps.snap.compare': 'Vergleichen',
  'apps.snap.apply': 'Konfiguration wiederherstellen',
  'apps.snap.confirm':
    'Zuerst wird die aktuelle Konfiguration gesichert. Die ausgewählten Dateien werden nach den üblichen Speicherregeln der App wiederhergestellt. Die App-Daten bleiben unverändert.',
  'apps.snap.useDraft': 'Als Entwurf laden',
  'apps.snap.draftConfirm':
    'Ersetzt den ungespeicherten Entwurf. Prüfen und speichern Sie ihn, um die App neu zu erstellen.',
  'apps.snap.draftNote':
    'Lädt gespeicherte Parameter und Compose-YAML. Beim Neuerstellen werden .env und die Overrides aus den Parametern neu erzeugt. Manuelle Änderungen an diesen Dateien und Volume-Daten werden nicht wiederhergestellt.',
  'apps.snap.list': 'Zurück zum Verlauf',
  'apps.snap.layout': 'Dateipfade oder Parameter wurden geändert. Nur ein Vergleich ist möglich.',
  'apps.snap.version':
    'Versionskompatibilität kann nicht geprüft werden. Nur ein Vergleich ist möglich.',
  'apps.snap.stale':
    'Die Konfiguration wurde geändert. Öffnen Sie die App-Einstellungen erneut und wiederholen Sie den Vergleich.',
  'apps.snap.noRevision': 'Zum Neuerstellen muss die aktuelle Konfiguration lesbar sein.',
  'apps.snap.delete': 'Diesen Konfigurations-Snapshot löschen?',
  'apps.snap.direction': 'Aktuell → Snapshot. Kann Passwörter enthalten.',
  'apps.snap.reveal': 'Inhalt anzeigen',
  'apps.snap.hide': 'Inhalt ausblenden',
  'apps.snap.same': 'Die aktuelle Konfiguration entspricht diesem Snapshot.',
  'apps.storeSettings.uninstallDeleteBackup':
    'Löschen von Konfigurations-Snapshots bei der Deinstallation vorauswählen',
  'apps.storeSettings.uninstallDeleteBackupDesc':
    'Sie können die Auswahl bei der Deinstallation aufheben. Backups von Websites, Datenbanken und Volumes bleiben erhalten.',
  'apps.snap.purge': '{count} Konfigurations-Snapshots löschen ({size})',
  'apps.snap.purgeHint':
    'Auch manuell und vor Upgrades erstellte Snapshots werden endgültig gelöscht. Andere Backups bleiben erhalten.',
  'apps.snap.keepHint': 'Die Snapshots bleiben unter „Backups → App-Konfigurationen“ verfügbar.',
  'apps.snap.tab': 'App-Konfigurationen',
  'apps.snap.filter': 'Instanz, ID oder Version suchen',
  'apps.snap.library':
    'Enthält auch nach der Deinstallation aufbewahrte Snapshots. Vergleichen und Wiederherstellen ist in den Einstellungen einer installierten App möglich.',
  'apps.snap.secrets':
    'Die komprimierte JSON-Datei enthält die Originaleinstellungen samt möglicher Passwörter und Schlüssel. Bewahren Sie sie vor fremdem Zugriff geschützt auf.',
  'apps.initialFields':
    'Diese Felder gelten nur für die Initialisierung und behalten beim Neuerstellen ihre bisherigen Werte. {fields}',
  'apps.composeChanged':
    'Die Compose-Datei wurde außerhalb des Panels geändert. Der Editor zeigt die aktuelle Datei. Wenn Sie die manuelle Bearbeitung ausschalten, wird die installierte Vorlage wiederhergestellt.',
  'apps.beforeUpgrade': 'Backup vor dem Upgrade',
  'apps.skipArchive': 'Backup überspringen',
  'apps.backupConfigOnly': 'Nur Einstellungen',
  'apps.backupProject': 'App stoppen und mit eingehängten Daten sichern',
  'apps.checkDirectory': 'Einhängepunkte und freier Speicherplatz werden geprüft …',
  'apps.archiveRunning':
    'Für Backup und Upgrade wird der Container gestoppt. Schlägt das Backup fehl, wird das Upgrade abgebrochen und Armilore versucht, den ursprünglichen Container neu zu starten.',
  'apps.archiveStopped':
    'Der Container ist gestoppt. Bei fehlgeschlagenem Backup bleibt er gestoppt. Beim Upgrade wird er gestartet.',
  'apps.stoppingForBackup': 'Container wird gestoppt. Warten auf Abschluss der Schreibvorgänge …',
  'apps.archivingProject': 'Projektverzeichnis und Einstellungen werden komprimiert',
  'apps.projectBackupReady': 'Backup vor dem Upgrade abgeschlossen',
  'apps.archiveSpace':
    'Pausieren Sie andere Schreibvorgänge. Die Speicherplatzprüfung berücksichtigt temporäre Dateien und das fertige Archiv.',
  'apps.archiveScope':
    'Enthält Projektdateien, Einstellungen und die aufgeführten Einhängepunkte. Die beschreibbare Containerschicht ist ausgeschlossen. Das ursprüngliche Image bleibt lokal. Führen Sie das Rollback ohne Containerstart aus und stellen Sie anschließend das Archiv aus dem Backup-Verlauf wieder her.',
  'apps.keepStopped': 'Container nach dem Rollback gestoppt lassen',
  'apps.stoppedRollbackHint':
    'Nur Image und Einstellungen werden zurückgesetzt. Stellen Sie bei Bedarf die Daten aus dem Backup-Verlauf wieder her und starten Sie dann den Container manuell.',
  'apps.startRollbackHint':
    'Der Dienst wird kurz unterbrochen. Das vorherige Image startet mit den aktuellen Daten. Prüfen Sie zuerst die Kompatibilität, denn die Daten werden nicht zurückgesetzt.',
  'apps.upgradeBackupHint':
    'Sichern Sie die aktuelle Konfiguration für einen Vergleich nach dem Upgrade. Sichern Sie Datenbanken und Websitedateien separat.',
  'apps.storeSettings.upgradeBackupDesc':
    'Erstellen Sie vor dem Upgrade einen Konfigurations-Snapshot. In den App-Einstellungen können Sie Versionen vergleichen und kompatible Konfigurationen wiederherstellen.',
  'apps.snap.files': 'Dateien · {count}',
  'apps.snap.onlySaved': 'Nur im Snapshot enthalten. Kann Passwörter enthalten.',
  'apps.snap.onlyLive': 'Nur in der aktuellen Konfiguration enthalten. Kann Passwörter enthalten.',
  'apps.storeSettings.upgradeDeleteImageDesc':
    'Das alte Tag nur entfernen, wenn der Registry-Digest gespeichert wurde. Beim Rollback kann ein Download erforderlich sein.',
  'apps.recoveryInProgress':
    'Die vorherige Bereitstellung wird wiederhergestellt. Warten Sie auf den Abschluss.',
  'apps.recoveryStopped':
    'Das ursprüngliche Image und die Einstellungen wurden wiederhergestellt. Der Container ist gestoppt, da das Upgrade Daten geändert haben könnte. Prüfen Sie das verknüpfte Backup, stellen Sie es bei Bedarf wieder her und starten Sie den Container manuell.',
  'apps.recoveryRestored':
    'Die Änderung wurde nicht übernommen. Die vorherige Bereitstellung wurde wiederhergestellt.',
  'apps.recoveryUnconfirmed':
    'Die Wiederherstellung konnte nicht bestätigt werden. Prüfen Sie vor einem erneuten Versuch Dienst, Konfiguration und Daten.',
  'apps.rollbackAction': 'Vorherige Bereitstellung',
  'apps.rollbackTarget': 'Container {name} · Vorlage {version} · Image {tag} ({image})',
  'apps.rollbackNone': 'Keine geprüfte vorherige Bereitstellung verfügbar.',
  'apps.rollbackLocal': 'Ursprüngliches Image lokal gefunden.',
  'apps.rollbackPull':
    'Das ursprüngliche Image wird anhand seines Digests abgerufen und seine ID geprüft.',
  'apps.rollbackMissing':
    'Das ursprüngliche Image fehlt und es ist kein Registry-Digest verfügbar.',
  'apps.rollbackScope':
    'Der Container wird mit dem vorherigen Image und der vorherigen Konfiguration neu erstellt. Der Dienst wird kurz unterbrochen. Sichern Sie eingehängte Daten und Datenbanken vorab. Sie werden nicht zurückgesetzt.',
  'apps.managedImage': 'Das aktuelle Image hat das Tag {tag}. Ändern Sie es über „Upgrade“.',
  'apps.rollbackMigration':
    'Die vorherige Version liegt außerhalb des unterstützten Bereichs. Migrieren Sie vor dem Versionswechsel die Daten oder stellen Sie sie wieder her.',
  'apps.rebuildImage': 'Image-Tag',
  'apps.rebuildExternal':
    'Die Compose-Datei wurde außerhalb des Panels bearbeitet. Prüfen und speichern Sie sie zuerst unter „Einstellungen“.',
  'apps.rebuildUnavailable':
    'Im Zustand „{state}“ kann der Container nicht neu erstellt werden. Aktualisieren Sie die Ansicht, sobald er bereit ist.',
  'apps.rebuildMissing':
    'Der Container fehlt. Erstellen und starten Sie ihn anhand der gespeicherten Compose-Dateien neu. Gelöschte Daten können so nicht wiederhergestellt werden.',
  'apps.rebuildStopped':
    'Der gestoppte Container startet nach dem Neuerstellen. Eingehängte Verzeichnisse bleiben erhalten. Änderungen außerhalb dieser Verzeichnisse gehen verloren.',
  'apps.rebuildRunning':
    'Der Dienst wird kurz unterbrochen. Eingehängte Verzeichnisse bleiben erhalten. Änderungen außerhalb dieser Verzeichnisse gehen verloren.',
  'apps.rebuildPinned':
    'Das beim Rollback fixierte lokale Image wird wiederverwendet. Ändern Sie es über „Upgrade“.',
  'apps.rebuildPull':
    'Dasselbe Tag erneut aus der Registry abrufen. Der Inhalt kann sich geändert haben. Sichern Sie zuerst die App-Daten.',
  'apps.rebuildLocalTag':
    'Verwendet das auf diesem Host mit dem Tag verknüpfte Image. Falls es fehlt, aktivieren Sie den Abruf.',
  'apps.rebuildLocal': 'Aktuelles Image anhand seiner ID ohne erneuten Download verwenden.',
  'apps.selectionCount': '{count} ausgewählt',
  'apps.clearSelection': 'Auswahl aufheben',
  'apps.editPackages': 'Pakete und Versionen bearbeiten',
  'apps.packageHelp': 'Trennen Sie Paketnamen durch Kommas.',
  'apps.fixedModules':
    'Die Schnellinstallation verwendet Standardmodule. Für eine eigene Auswahl kompilieren Sie aus dem Quellcode.',
  'apps.recommended': 'Empfohlen',
  'apps.versionInUse':
    'Diese Version ist installiert. Wählen Sie eine andere aus oder erstellen Sie sie unter „Installiert“ neu.',
  'apps.trySource': 'Aus dem Quellcode kompilieren, wenn kein Paket verfügbar ist',
  'apps.quickHelp': 'Passendes Paket für dieses System und diese Version herunterladen.',
  'apps.compileHelp': 'Auf diesem Server kompilieren. Dauert länger.',
  'apps.deploy.prebuilt': 'Schnellinstallation',
  'apps.deploy.source': 'Aus Quellcode kompilieren',
  'apps.all': 'Alle Apps',
  'apps.installed': 'Installiert',
  'apps.nativeTab': 'Native Apps & Laufzeiten',
  'apps.containerTab': 'Docker-Apps',
  'apps.settingsTab': 'Store-Einstellungen',
  'apps.sortMode': 'Sortieren',
  'apps.sortDone': 'Reihenfolge speichern',
  'apps.sortCancel': 'Abbrechen',
  'apps.sortHint':
    'Ordnen Sie installierte Apps per Ziehen oder mit den Pfeiltasten an und speichern Sie die Reihenfolge.',
  'apps.pinHome': 'Auf Startseite anzeigen',
  'apps.install': 'Installieren',
  'apps.installNew': 'Neue Instanz',
  'apps.installedCount': '{count} installiert',
  'apps.singleInstanceInstalledHint':
    'Diese App ist bereits installiert und unterstützt nur eine Instanz. Verwalten Sie sie unter „Installiert“.',
  'apps.manage': 'Verwalten',
  'apps.settings': 'Einstellungen',
  'apps.params': 'Parameter',
  'apps.detail': 'Details',
  'apps.upgrade': 'Upgrade',
  'apps.rollback': 'Rollback',
  'apps.uninstall': 'Deinstallieren',
  'apps.rebuild': 'Neu erstellen',
  'apps.start': 'Starten',
  'apps.stop': 'Stoppen',
  'apps.restart': 'Neu starten',
  'apps.reload': 'Neu laden',
  'apps.refresh': 'Aktualisieren',
  'apps.syncStore': 'Store synchronisieren',
  'apps.syncLocal': 'Lokal neu einlesen',
  'apps.syncTaskTitle': 'App-Store synchronisieren',
  'apps.searchPlaceholder': 'Apps suchen …',
  'apps.actionRun': 'Ausführen',
  'apps.actionRunning': 'Wird ausgeführt …',
  'apps.actionQueued': 'Hintergrundaufgabe eingereiht',
  'apps.actionFailed': 'Aktion fehlgeschlagen – prüfen Sie das Aufgabenprotokoll',
  'apps.actionSuccess': 'Aktion erfolgreich',
  'apps.adminOnly': 'Nur für Administratoren',
  'apps.requiredFields': 'Ergänzen Sie die erforderlichen Angaben – {fields}',
  'apps.confirmTitle': '{action} · {app}?',
  'apps.confirmDestructive': 'Diese Aktion kann laufende Dienste unterbrechen.',
  'apps.group.cert': 'Zertifikate',
  'apps.group.container': 'Container',
  'apps.group.database': 'Datenbanken',
  'apps.group.runtime': 'Laufzeiten',
  'apps.group.system': 'System',
  'apps.group.web': 'Web',
  'apps.installModalTitle': 'Installation · {app}',
  'apps.paramsModalTitle': 'Parameter · {app}',
  'apps.detailModalTitle': 'Details · {app}',
  'apps.upgradeModalTitle': 'Upgrade · {app}',
  'apps.uninstallModalTitle': 'Deinstallation · {app}',
  'apps.startInstall': 'Installation bestätigen',
  'apps.installing': 'Wird installiert …',
  'apps.deploy.standalone': 'Nativ',
  'apps.deploy.container': 'Container',
  'apps.instanceName': 'Name',
  'apps.instanceNamePlaceholder': 'Instanzkennung (Buchstaben, Ziffern, Bindestriche)',
  'apps.multipleVersions': 'Mehrere Versionen',
  'apps.unknownVersion': 'Unbekannte Version',
  'apps.version': 'Version',
  'apps.generatePassword': 'Generieren',
  'apps.mounts': 'Daten- und Konfigurationspfade',
  'apps.requires': 'Benötigt {items}',
  'apps.requiresMissing':
    'Benötigt {items}. Installieren und starten Sie zuerst die Abhängigkeiten.',
  'apps.goInstallDep': 'Jetzt installieren',
  'apps.conflicts':
    'Konflikt mit nativer Installation von {items} (Docker-Container können parallel laufen)',
  'apps.conflictsInstalled':
    '{items} ist bereits nativ installiert und verwendet dieselben Pfade oder Ports auf dem Host. Deinstallieren Sie die vorhandene Instanz oder verwenden Sie für den Parallelbetrieb einen Docker-Container mit einem anderen Port.',
  'apps.switchToContainer': 'Docker-Container verwenden',
  'apps.serviceControl': 'Dienststeuerung',
  'apps.output': 'Aufgabenprotokoll',
  'apps.back': 'Zurück',
  'apps.advanced': 'Erweiterte Einstellungen',
  'apps.containerName': 'Containername',
  'apps.containerNamePlaceholder': 'Optional, wird sonst automatisch erzeugt (armilore-{id})',
  'apps.allowPort': 'Externer Portzugriff',
  'apps.allowPortHint':
    'Gibt den Port nach außen frei. Deaktivieren, um ihn nur an 127.0.0.1 zu binden (hinter Nginx empfohlen).',
  'apps.specifyIP': 'IP-Adresse zum Binden',
  'apps.specifyIPPlaceholder': 'Leer lassen für 0.0.0.0 oder IP einer Hostschnittstelle angeben',
  'apps.restartPolicy': 'Neustartverhalten',
  'apps.restart.always': 'Immer (always)',
  'apps.restart.unlessStopped': 'Außer bei manuellem Stopp (unless-stopped)',
  'apps.restart.onFailure': 'Bei Fehler (on-failure)',
  'apps.restart.no': 'Nie (no)',
  'apps.cpuQuota': 'CPU-Limit',
  'apps.cpuUnit': 'Kerne',
  'apps.cpuLimitHint': '0 für unbegrenzt. Maximal {max} Kerne auf diesem Host',
  'apps.memoryLimit': 'Speicherlimit',
  'apps.memoryLimitHint': '0 für unbegrenzt. Maximal {max} {unit} auf diesem Host',
  'apps.pullImage': 'Image abrufen',
  'apps.pullImageHint': 'Vor dem Containerstart docker compose pull ausführen.',
  'apps.editCompose': 'Compose-Datei bearbeiten',
  'apps.editComposeHint': 'docker-compose.yml vor der Bereitstellung direkt anpassen.',
  'apps.resetCompose': 'Vorlage zurücksetzen',
  'apps.showDiff': 'Änderungen anzeigen',
  'apps.composeDiffTitle': 'Docker-Compose-Vergleich',
  'apps.catalogBusy': 'Der App-Store ist beschäftigt. Versuchen Sie es gleich noch einmal.',
  'apps.releaseUnavailable':
    'Diese App oder Version ist nicht mehr verfügbar. Aktualisieren Sie die App-Liste.',
  'apps.updates': 'App-Updates',
  'apps.updateChanged':
    'Die Instanz oder Version hat sich geändert. Aktualisieren und erneut auswählen.',
  'apps.submitUpdates': 'Auswahl aktualisieren ({count})',
  'apps.skipBackup': 'Es wird kein Konfigurationssnapshot gespeichert.',
  'apps.updateAvailable': 'Verfügbare Updates ({count})',
  'apps.selectUpdates': 'Geeignete Instanzen auswählen',
  'apps.oneUpdatePerPackage': 'Pro App kann jeweils nur eine Instanz aktualisiert werden.',
  'apps.ignoredUpdate': 'Ignoriert',
  'apps.showUpdate': 'Wieder anzeigen',
  'apps.ignoreUpdate': 'Version ignorieren',
  'apps.manualUpdate': 'Einzeln aktualisieren',
  'apps.updateOptions': 'Update-Optionen',
  'apps.updateSubmitted': 'Aufträge übermittelt ({count})',
  'apps.batchUpdateHint':
    'Die Build-Optionen bleiben erhalten. Container laden das neue Image und behalten das alte. Konfigurationssnapshots enthalten keine Anwendungsdaten. Für eine Offline-Sicherung einzeln aktualisieren.',
  'apps.templateChanged':
    'Die Compose-Vorlage wurde aktualisiert. Vergleichen Sie die Änderungen und behalten Sie Ihren Entwurf oder laden Sie die aktuelle Vorlage.',
  'apps.keepComposeDraft': 'Entwurf behalten',
  'apps.updateHistoryGone': 'Auftrag nicht mehr verfügbar',
  'apps.composeUnavailable':
    'Die Compose-Vorlage für diese Version wurde geändert oder ist nicht verfügbar. Bitte aktualisieren und erneut versuchen.',
  'apps.composeEmpty': 'docker-compose.yml darf nicht leer sein.',
  'apps.status.running': 'Läuft',
  'apps.status.stopped': 'Gestoppt',
  'apps.status.error': 'Fehler',
  'apps.openFolder': 'Verzeichnis öffnen',
  'apps.openLogs': 'Protokolle anzeigen',
  'apps.openTerminal': 'Terminal',
  'apps.openWebUI': 'URL öffnen',
  'apps.webUI': 'URL der Weboberfläche',
  'apps.webUICustom': 'Benutzerdefiniert',
  'apps.webUIPlaceholder': 'z. B. example.com:4224 oder 192.168.1.10:4224',
  'apps.editParams': 'Parameter bearbeiten',
  'apps.saveAndRebuild': 'Speichern und neu erstellen',
  'apps.resetComposeWarn':
    'Beim Speichern wird Ihre eigene Compose-Datei durch die Standardvorlage der installierten Version ersetzt und der Container neu erstellt.',
  'apps.reconfigureWarn':
    'Beim Speichern der geänderten Parameter wird die App neu erstellt und neu gestartet.',
  'apps.portRange': 'Geben Sie einen ganzzahligen Port von 1 bis 65535 ein.',
  'apps.portConflict': 'Wählen Sie für jeden Dienst einen eigenen Hostport.',
  'apps.port': 'Port',
  'apps.installedAt': 'Installiert am',
  'apps.homepage': 'Projektwebsite',
  'apps.requirements': 'Voraussetzungen',
  'apps.panelMismatch': 'Diese Anwendung benötigt eine andere Panelversion.',
  'apps.platformMismatch': 'Für diese Systemversion und Architektur ist kein Paket verfügbar.',
  'apps.architectures': 'Architekturen',
  'apps.readme': 'Dokumentation',
  'apps.noReadme': 'Keine Dokumentation verfügbar.',
  'apps.tab.status': 'Status',
  'apps.tab.tune': 'Optimierung',
  'apps.tab.config': 'Konfiguration',
  'apps.tab.extensions': 'Erweiterungen',
  'apps.recipe': 'Verwaltungsskripte',
  'apps.recipeCheck': 'Lokalen Store prüfen',
  'apps.recipeOriginal': 'Originalskripte wiederherstellen',
  'apps.recipeUpdate': 'Skripte aktualisieren',
  'apps.recipeHint':
    'Künftige Aktionen können Skripte aus dem lokalen Store mit Administratorrechten ausführen. Prüfen Sie, ob Sie dieser Quelle vertrauen. Die Softwareversion und laufende Dienste bleiben beim Skriptwechsel unverändert.',
  'apps.recipeRevertHint':
    'Künftige Aktionen verwenden die bei der Installation oder beim letzten Upgrade gespeicherten Skripte. Software und Daten bleiben unverändert.',
  'apps.recipeSaved': 'Verwaltungsskripte gewechselt',
  'apps.recipeUnavailable': 'Kein kompatibles Rezept für diese Version im Store',
  'apps.recipeCurrent': 'Entspricht dem lokalen Store',
  'apps.recipeAvailable': 'Kompatibles Update verfügbar',
  'apps.recipeStoreOriginal': 'Der lokale Store entspricht den ursprünglichen Skripten',
  'apps.recipeMissing': 'Dieses Paket fehlt im lokalen Store',
  'apps.recipeUnreadable': 'Lokales Rezept nicht lesbar. Store synchronisieren und erneut prüfen.',
  'apps.recipeDamaged':
    'Die aktiven Skripte konnten nicht verifiziert werden. Ein Dateivergleich ist nicht möglich. Die geprüften Originalskripte können wiederhergestellt werden.',
  'apps.recipeLost':
    'Originalrezept nicht verfügbar. Passende Sicherung der Installation wiederherstellen.',
  'apps.recipeRepairable': 'Das Originalrezept fehlt. Eine identische lokale Kopie ist verfügbar.',
  'apps.recipeRepair': 'Originalrezept wiederherstellen',
  'apps.recipeRepairHint':
    'Nur die fehlende Kopie wird ergänzt. Der SHA-256-Wert muss dem Installationseintrag entsprechen. Skriptauswahl und laufender Dienst bleiben unverändert.',
  'apps.recipeRepaired': 'Originalrezept wiederhergestellt',
  'apps.recipeFiles': 'Dateiänderungen',
  'apps.recipeAdded': 'Neu',
  'apps.recipeModified': 'Geändert',
  'apps.recipeRemoved': 'Entfernt',
  'apps.tab.tools': 'Aktionen',
  'apps.tab.logs': 'Protokolle',
  'apps.tab.readme': 'Anleitung',
  'apps.refreshLogs': 'Protokolle aktualisieren',
  'apps.clearLogs': 'Protokoll leeren',
  'apps.upgradeTarget': 'Zielversion',
  'apps.upgradeBackup': 'Konfiguration vor dem Upgrade sichern',
  'apps.upgradeWarn': 'Während des Upgrades wird der Dienst kurz neu gestartet.',
  'apps.confirmUpgrade': 'Upgrade bestätigen',
  'apps.uninstallForce': 'Deinstallation erzwingen',
  'apps.uninstallForceHint':
    'Fehler beim Stoppen oder Bereinigen des Containers ignorieren und Entfernung erzwingen.',
  'apps.uninstallDeleteImage': 'Docker-Image entfernen',
  'apps.uninstallDeleteImageHint': 'Entfernt auch das lokale Container-Image.',
  'apps.uninstallDeleteData': 'Persistentes Datenverzeichnis löschen',
  'apps.uninstallDeleteDataHint':
    'Zum Schutz der Daten standardmäßig deaktiviert. Löscht {dir} endgültig!',
  'apps.uninstallRefsWarn':
    'Lösen Sie diese Verknüpfungen oder pausieren Sie die aufgeführten Sicherungen vor der Deinstallation.',
  'apps.pauseBackupHint':
    'Die automatischen Sicherungen werden angehalten. Auch bei Abbruch der Deinstallation bleibt der Zeitplan pausiert. Sie können ihn in den geplanten Aufgaben fortsetzen.',
  'apps.backupPaused': 'Sicherungszeitplan „{name}“ pausiert',
  'apps.uninstallConfirmLabel': 'Geben Sie zur Bestätigung der Deinstallation „{name}“ ein',
  'apps.autoFill': 'Automatisch ausfüllen',
  'apps.confirmUninstall': 'Deinstallation bestätigen',
  'apps.taskLogTitle': 'Ausführungsprotokoll',
  'apps.runInBackground': 'Im Hintergrund ausführen',
  'apps.taskRunning': 'Aufgabe läuft …',
  'apps.emptyInstalled':
    'Noch keine Apps installiert. Stöbern Sie unter „Native Apps & Laufzeiten“ oder „Docker-Apps“.',
  'apps.native.processCount': 'Prozesse',
  'apps.native.readOnlyConfig':
    'Nur Lesezugriff. Prüfen Sie auf dem Linux-Host, ob die Instanz installiert ist und die Konfigurationsdateien vorhanden sind.',
  'apps.native.configWarning':
    'Sie bearbeiten die Hauptkonfiguration. Prüfen Sie vor dem Speichern die Syntax und laden oder starten Sie den Dienst anschließend bei Bedarf neu.',
  'apps.native.configChecked':
    'Beim Speichern wird die Konfiguration geprüft. Bei Fehlern werden die ursprünglichen Dateien wiederhergestellt.',
  'apps.native.reloadConfig': 'Neu laden',
  'apps.native.saveBoth': 'Beide Dateien speichern',
  'apps.native.savedStopped':
    'Konfiguration geprüft und gespeichert. Der Dienst ist gestoppt. Die Änderungen werden beim nächsten Start wirksam.',
  'apps.native.settingSource': 'Zieldatei',
  'apps.native.recipeChanged':
    'Das Verwaltungsrezept wurde während der Bearbeitung gewechselt. Aktuelle Konfiguration laden und Einstellungen erneut prüfen.',
  'apps.native.overrides':
    'Diese Dateien überschreiben einige Einstellungen. Ändern Sie die betroffenen Werte unter „Optimierung“.',
  'apps.native.sourceChanged':
    'Eine Einstellung stammt jetzt aus einer anderen Datei. Laden Sie die aktuelle Konfiguration und bearbeiten Sie sie erneut.',
  'apps.native.saveConfig': 'Konfiguration speichern',
  'apps.native.saveTune': 'Optimierung speichern',
  'apps.native.generatePreset': 'Empfohlene Werte erstellen',
  'apps.native.presetApplied':
    'Empfohlene Werte für {cpu} Kerne und {mem} MB RAM erstellt. Bitte prüfen und speichern.',
  'apps.native.scenario': 'Lastprofil',
  'apps.native.extSearch': 'Erweiterungen nach Name oder Beschreibung suchen …',
  'apps.native.extCore': 'Fest integriert',
  'apps.native.extInstalled': 'Installiert',
  'apps.native.extNotInstalled': 'Verfügbar',
  'apps.native.extInstall': 'Installieren',
  'apps.native.extRemove': 'Deinstallieren',
  'apps.native.fileLog': 'App-Protokolldatei',
  'apps.composeNameHint':
    'Beginnen Sie mit einem Kleinbuchstaben oder einer Ziffer. Erlaubt sind Kleinbuchstaben, Ziffern, Binde- und Unterstriche.',
  'apps.native.runtimeLog': 'Dienstprotokoll',
  'apps.storeSettings.title': 'App-Store-Einstellungen',
  'apps.storeSettings.desc':
    'Konfigurieren Sie die Git-Quelle des App-Katalogs und die Standardoptionen für Installation, Upgrade und Deinstallation.',
  'apps.storeSettings.repoTitle': 'Katalog-Repository & Synchronisierung',
  'apps.storeSettings.repoDesc':
    'Rufen Sie aktuelle App-Vorlagen von GitHub oder einem eigenen Git-Spiegel ab. Lokale Vorlagenänderungen bleiben erhalten.',
  'apps.storeSettings.repoUrl': 'URL des Git-Repositorys',
  'apps.storeSettings.repoUrlPlaceholder': 'https://github.com/rowanchen-com/armilore-appstore.git',
  'apps.storeSettings.repoBranch': 'Branch',
  'apps.storeSettings.catalogPath': 'Aktives Katalogverzeichnis',
  'apps.storeSettings.saveRepo': 'Repository speichern',
  'apps.storeSettings.syncNow': 'Mit Remote synchronisieren',
  'apps.storeSettings.lastSync': 'Letzte Synchronisierung',
  'apps.storeSettings.nextAutoSync': 'Nächste automatische Synchronisierung',
  'apps.storeSettings.neverSynced': 'Noch nie synchronisiert',
  'apps.storeSettings.autoSyncLabel': 'Synchronisierungsintervall',
  'apps.storeSettings.autoSyncManual': 'Nur manuell (isoliertes Netzwerk)',
  'apps.storeSettings.autoSyncHours': 'Alle {hours} Stunden',
  'apps.storeSettings.autoSyncHoursRecommended': 'Alle {hours} Stunden (empfohlen)',
  'apps.storeSettings.autoSyncHint':
    'Der Index im Arbeitsspeicher wird nur bei neuen Remote-Commits aktualisiert. Ist die Quelle nicht erreichbar, wächst die Wartezeit exponentiell. Nach 3 Fehlversuchen pausiert die automatische Synchronisierung. Der lokale Katalog bleibt nutzbar. Eine manuelle Synchronisierung setzt die Wartezeit sofort zurück.',
  'apps.storeSettings.saved': 'Store-Einstellungen gespeichert.',
  'apps.storeSettings.statusIdle': 'Bereit',
  'apps.storeSettings.statusSyncing': 'Synchronisierung läuft',
  'apps.storeSettings.statusLocal': 'Lokaler Katalog aktualisiert',
  'apps.storeSettings.statusSuccess': 'Synchronisiert',
  'apps.storeSettings.statusDegraded': 'Warten auf erneuten Versuch',
  'apps.storeSettings.statusPaused': 'Automatische Synchronisierung pausiert',
  'apps.storeSettings.statusFailed': 'Synchronisierung fehlgeschlagen',
  'apps.status.busy': 'Aufgabe läuft',
  'apps.status.installed': 'Installiert',
  'apps.status.starting': 'Startet',
  'apps.status.paused': 'Pausiert',
  'apps.status.absent': 'Instanz nicht gefunden',
  'apps.status.offlineReadOnly': 'Verwaltungsskript fehlt',
  'apps.status.checked': 'Zuletzt geprüft um {time}',
  'apps.status.unknown': 'Prüfung ausstehend',
  'apps.status.offlineManaged': 'Offline verwaltet',
  'apps.storeSettings.install': 'Standardoptionen für die Installation',
  'apps.storeSettings.upgrade': 'Standardoptionen für Upgrades',
  'apps.storeSettings.uninstall': 'Standardoptionen für die Deinstallation',
  'apps.storeSettings.installAllowPort': '„Externer Portzugriff“ standardmäßig aktivieren',
  'apps.storeSettings.installAllowPortDesc':
    'Hinter einem Nginx-Reverse-Proxy deaktiviert lassen, um Ports nur an 127.0.0.1 zu binden.',
  'apps.storeSettings.upgradeBackup': 'Konfiguration vor Upgrades sichern',
  'apps.storeSettings.upgradeDeleteImage': 'Altes Docker-Image nach dem Upgrade entfernen',
  'apps.storeSettings.uninstallDeleteImage':
    'Docker-Image bei der Deinstallation standardmäßig entfernen',
  'apps.storeSettings.uninstallDeleteImageDesc':
    'Bei der Deinstallation nicht mehr verwendete Container-Images entfernen.',
} satisfies Messages<typeof source>;
