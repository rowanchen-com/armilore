import { StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { php } from '@codemirror/lang-php';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { sql } from '@codemirror/lang-sql';
import { markdown } from '@codemirror/lang-markdown';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { python } from '@codemirror/legacy-modes/mode/python';
import { rust } from '@codemirror/legacy-modes/mode/rust';

export function editorLanguage(path: string) {
  const ext = path.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'php':
    case 'phtml':
      return php();
    case 'html':
    case 'htm':
    case 'vue':
      return html();
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'ts':
    case 'jsx':
    case 'tsx':
      return javascript({ typescript: ext.startsWith('t'), jsx: ext.endsWith('x') });
    case 'css':
      return css();
    case 'json':
      return json();
    case 'sql':
      return sql();
    case 'md':
      return markdown();
    case 'sh':
    case 'bash':
    case 'bashrc':
    case 'zshrc':
      return StreamLanguage.define(shell);
    case 'yml':
    case 'yaml':
      return StreamLanguage.define(yaml);
    case 'toml':
      return StreamLanguage.define(toml);
    case 'py':
      return StreamLanguage.define(python);
    case 'rs':
      return StreamLanguage.define(rust);
    case 'conf':
      if (path.includes('nginx') || path.includes('openresty')) return StreamLanguage.define(nginx);
      return StreamLanguage.define(properties);
    case 'env':
    case 'ini':
    case 'service':
    case 'properties':
      return StreamLanguage.define(properties);
    default:
      return [];
  }
}
