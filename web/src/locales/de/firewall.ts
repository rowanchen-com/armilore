import type { Messages } from '../types';
import type source from '../zh-CN/firewall';

export default {
  'fw.inputPolicy': 'Standardrichtlinie für eingehenden Verkehr',
  'fw.dockerHint': 'Nur Weiterleitungen über DOCKER-USER werden gefiltert. Gilt für alle Zuordnungen dieses Ports und Protokolls. Nach Neustart prüfen.',
  'fw.whitelist': 'Dauerhafte Ausnahmen',
  'fw.searchRules': 'Ports, Adressen oder Anmerkungen suchen',
  'fw.searchAddress': 'Gesperrte Adressen suchen',
  'fw.noMatch': 'Keine passenden Regeln',
  'fw.removeRule': 'Regel für {target} löschen?',
  'fw.panelPort': 'Panel-Port',
  'fw.managerUnavailable':
    'Die zuständige Firewall ist unklar. Prüfen Sie den Diagnosebericht des Hosts.',
  'fw.startFirewalld': 'Starten Sie firewalld, um Regeln zu ändern.',
  'fw.forwardRequires':
    'Für Portweiterleitungen muss firewalld laufen oder iptables IPv4 eigenständig verwalten.',
  'fw.managementPort': 'Diese Änderung würde Ihren Zugang zum Panel oder zu SSH sperren.',
  'fw.notInstalled': 'Nicht installiert',
  'fw.installFail2ban': 'Installieren Sie Fail2ban auf dem Host, um Jails zu verwalten.',
  'fw.stopFail2ban': 'Fail2ban-Schutz beenden?',
  'fw.sshJail': 'SSH-Grenzwerte',
  'fw.sshSaveHint':
    'Beim Speichern wird das sshd-Jail aktiviert. Bei gestopptem Dienst gelten Änderungen ab dem nächsten Start.',
  'fw.jail': 'Jail',
  'fw.chooseJail': 'Aktives Jail auswählen',
  'fw.noJails': 'Keine aktiven Jails.',
  'fw.policyDisable':
    'Nur die vom Panel hinzugefügte Standardfilterregel wird entfernt. Ungeschützte Ports können von außen erreichbar werden. Bestätigen Sie die Änderung innerhalb von 90 Sekunden, sonst wird die Regel wiederhergestellt.',
  'fw.policyEnable':
    'Blockiert neue eingehende TCP- und UDP-Verbindungen ohne Freigabe. Ausgenommen sind der Panelport, erkannte SSH-Ports, TCP 22/80/443, UDP 443 und DHCP. Geben Sie zuerst weitere benötigte Dienste frei. Prüfen Sie den SSH-Zugang und bestätigen Sie innerhalb von 90 Sekunden, sonst wird die Änderung zurückgenommen.',
  'fw.initialize': 'Initialisieren und aktivieren',
  'fw.toggleTitle': 'Firewall-Status von {backend} ändern?',
  'fw.toggleWarning':
    'Geben Sie zuerst die Panel- und SSH-Ports frei und halten Sie einen Konsolenzugang bereit. Bestätigen Sie innerhalb von 90 Sekunden, sonst versucht das Panel den vorherigen Schaltzustand wiederherzustellen. Temporäre firewalld-Regeln können verloren gehen.',
  'fw.stageHint':
    'UFW ist inaktiv. Legen Sie jetzt Freigaben für das Panel und SSH an, damit sie beim Start von UFW wirksam werden.',
  'fw.keepPrompt':
    '{backend} hat vorübergehend den Status „{status}“. Noch {seconds} s zum Bestätigen.',
  'fw.keepHint':
    'Prüfen Sie den Panel- und SSH-Zugang über neue Verbindungen. Nach Ablauf der Frist versucht der Server, den vorherigen Schaltzustand wiederherzustellen.',
  'fw.restoreFailed':
    '{backend} konnte nicht wiederhergestellt werden. Das Panel versucht es automatisch erneut. Prüfen Sie die Firewall über die Serverkonsole.',
  'fw.expired':
    'Bestätigungsfrist abgelaufen. Die Wiederherstellung des Firewall-Status wird geprüft.',
  'fw.keep': 'Änderung beibehalten',
  'fw.revert': 'Jetzt zurücksetzen',
  'fw.reverted': 'Vorheriger Firewall-Status wiederhergestellt',
  'fw.iptablesHint':
    'Dieser Schalter steuert nur den Standardfilter des Panels für eingehenden Datenverkehr. Bestehende Regeln bleiben aktiv. Die Hostkonfiguration bestimmt, ob die Einstellung einen Neustart überdauert.',
  'fw.nftHint': 'Separates nftables-Regelwerk erkannt. Nur Diagnose verfügbar.',
  'fw.restore': 'Erneut anwenden',
  'fw.restoreTitle': 'Regel für Port {port} erneut anwenden?',
  'fw.restoreHint':
    'Für Datenverkehr von {source} gilt ab sofort „{action}“. Stellen Sie sicher, dass Ihre Verbindung bestehen bleibt.',
  'fw.unverified': 'Nicht verifiziert',
  'fw.forget': 'Paneleintrag entfernen',
  'fw.forgetHint':
    'Nur der Eintrag im Panel wird entfernt. Die Regeln auf dem Host bleiben unverändert.',
  'fw.forgot': 'Paneleintrag entfernt',
  'fw.denyTitle': 'Zugriff auf Port {port} verweigern?',
  'fw.denyWarning':
    'Prüfen Sie Port, Protokoll und Quelle, damit der Verwaltungszugang erreichbar bleibt.',
  'fw.unsupported': 'In dieser Umgebung nicht unterstützt',
  'fw.inactive': 'Inaktiv',
  'fw.active': 'Aktiv',
  'fw.switchLabel': 'Firewall',
  'fw.addRule': 'Regel hinzufügen',
  'fw.addRuleTitle': 'Firewall-Portregel hinzufügen',
  'fw.managedRules': 'Verwaltete Regeln',
  'fw.hostRules': 'Hostregeln & Diagnose',
  'fw.emptyManaged':
    'Noch keine verwalteten Portregeln. Fügen Sie eine Regel hinzu, um bestimmte Ports freizugeben oder zu sperren.',
  'fw.emptyReadOnly': 'Keine verwalteten Portregeln.',
  'fw.allow': 'Erlauben',
  'fw.deny': 'Verweigern',
  'fw.anySource': 'Alle IPv4-Adressen (0.0.0.0/0)',
  'fw.presets': 'Portvorlagen',
  'fw.portLabel': 'Port oder Bereich',
  'fw.portPlaceholder': 'z. B. 443 oder 8000:8080',
  'fw.commentPlaceholder': 'Optional, z. B. eingehendes HTTPS',
  'fw.enabledToast': 'Firewall aktiviert',
  'fw.disabledToast': 'Firewall deaktiviert',
  'fw.ruleCreated': 'Firewall-Regel hinzugefügt',
  'fw.ruleDeleted': 'Firewall-Regel gelöscht',
  'fw.deleteRuleTitle': 'Regel für {port} löschen?',
  'fw.deleteRuleDesc':
    'Die entsprechende Regel wird auch aus der Host-Firewall entfernt. Stellen Sie sicher, dass SSH- und Panelports erreichbar bleiben.',
  'fw.hint':
    'Erkennt ufw, firewalld, iptables, ip6tables oder nft automatisch und bietet die Verwaltung von Portregeln sowie Live-Diagnosen.',
  'fw.portProtocol': 'Port / Protokoll',
  'fw.policy': 'Regel',
  'fw.source': 'Quelle',
  'fw.comment': 'Kommentar',
  'fwx.tabPorts': 'Portregeln',
  'fwx.tabForwards': 'Portweiterleitungen (NAT)',
  'fwx.tabIpRules': 'IP-Adressen zulassen / sperren',
  'fwx.tabFail2ban': 'Fail2ban',
  'fwx.pingToggle': 'ICMP-Ping',
  'fwx.pingAllowed': 'Ping zugelassen',
  'fwx.pingBlocked': 'Ping blockiert',
  'fwx.addForward': 'Portweiterleitung hinzufügen',
  'fwx.listenPort': 'Eingangsport',
  'fwx.targetHost': 'IP-Adresse des Zielhosts',
  'fwx.targetPort': 'Zielport',
  'fwx.addIpRule': 'IP-Regel hinzufügen',
  'fwx.ipCidr': 'IP-Adresse oder CIDR',
  'fwx.f2bStatus': 'Dienststatus von Fail2ban',
  'fwx.f2bBanned': 'Derzeit gesperrte IP-Adressen',
  'fwx.f2bBanIp': 'IP-Adresse sperren',
  'fwx.f2bUnban': 'Sperre aufheben',
  'fwx.f2bMaxRetry': 'Maximale Fehlversuche (maxretry)',
  'fwx.f2bFindTime': 'Zeitfenster in Sekunden (findtime)',
  'fwx.f2bBanTime': 'Sperrdauer in Sekunden (bantime)',
} satisfies Messages<typeof source>;
