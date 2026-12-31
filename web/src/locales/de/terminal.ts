import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[Sitzung beendet]',
  'term.newTab': 'Neuer Tab',
  'term.closeTab': 'Tab schließen',
  'term.libraryUpdated': 'Befehlsbibliothek aktualisiert',
  'term.libraryChanged': 'Befehl auf anderem Gerät geändert. Zum Bearbeiten erneut öffnen.',
  'term.sessionTarget': 'Verbindungsziel',
  'term.noContainers': 'Keine laufenden Container verfügbar',
  'term.snippets': 'Befehle',
  'term.addSnippet': 'Befehl hinzufügen',
  'term.snippetName': 'Name',
  'term.snippetCommand': 'Befehl',
  'term.runSnippet': 'Ausführen',
  'term.insertSnippet': 'Einfügen',
  'term.openHere': 'Terminal hier öffnen',
} satisfies Messages<typeof source>;
