import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[Sitzung beendet]',
  'term.newTab': 'Neuer Tab',
  'term.closeTab': 'Tab schließen',
  'term.snippets': 'Befehle',
  'term.addSnippet': 'Befehl hinzufügen',
  'term.snippetName': 'Name',
  'term.snippetCommand': 'Befehl',
  'term.runSnippet': 'Ausführen',
  'term.insertSnippet': 'Einfügen',
  'term.openHere': 'Terminal hier öffnen',
} satisfies Messages<typeof source>;
