import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[session fermée]',
  'term.newTab': 'Nouvel onglet',
  'term.closeTab': 'Fermer l’onglet',
  'term.snippets': 'Commandes',
  'term.addSnippet': 'Ajouter une commande',
  'term.snippetName': 'Nom',
  'term.snippetCommand': 'Commande',
  'term.runSnippet': 'Exécuter',
  'term.insertSnippet': 'Insérer',
  'term.openHere': 'Ouvrir le terminal ici',
} satisfies Messages<typeof source>;
