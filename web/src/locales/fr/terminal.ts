import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[session fermée]',
  'term.newTab': 'Nouvel onglet',
  'term.closeTab': 'Fermer l’onglet',
  'term.libraryUpdated': 'Bibliothèque de commandes mise à jour',
  'term.libraryChanged': 'Commande modifiée ailleurs. Rouvrez-la pour la modifier.',
  'term.sessionTarget': 'Cible de la session',
  'term.noContainers': 'Aucun conteneur actif disponible',
  'term.snippets': 'Commandes',
  'term.addSnippet': 'Ajouter une commande',
  'term.snippetName': 'Nom',
  'term.snippetCommand': 'Commande',
  'term.runSnippet': 'Exécuter',
  'term.insertSnippet': 'Insérer',
  'term.openHere': 'Ouvrir le terminal ici',
} satisfies Messages<typeof source>;
