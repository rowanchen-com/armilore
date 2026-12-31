import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[session closed]',
  'term.newTab': 'New Tab',
  'term.closeTab': 'Close Tab',
  'term.libraryUpdated': 'Command library updated',
  'term.libraryChanged': 'Command changed on another device. Reopen it to edit.',
  'term.sessionTarget': 'Session target',
  'term.noContainers': 'No running containers available',
  'term.snippets': 'Snippets',
  'term.addSnippet': 'Add Snippet',
  'term.snippetName': 'Name',
  'term.snippetCommand': 'Command',
  'term.runSnippet': 'Run',
  'term.insertSnippet': 'Insert',
  'term.openHere': 'Open Terminal Here',
} satisfies Messages<typeof source>;
