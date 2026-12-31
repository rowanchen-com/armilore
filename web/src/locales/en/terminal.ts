import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[session closed]',
  'term.newTab': 'New Tab',
  'term.closeTab': 'Close Tab',
  'term.snippets': 'Snippets',
  'term.addSnippet': 'Add Snippet',
  'term.snippetName': 'Name',
  'term.snippetCommand': 'Command',
  'term.runSnippet': 'Run',
  'term.insertSnippet': 'Insert',
  'term.openHere': 'Open Terminal Here',
} satisfies Messages<typeof source>;
