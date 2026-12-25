import type { Messages } from '../types';
import type source from '../zh-CN/mcp';

export default {
  'mcp.accessKeys': 'MCP Access Keys',
  'mcp.issueKey': 'Issue Key',
  'mcp.toolCount': 'Authorized Tools',
  'mcp.expiresAt': 'Expires At',
  'mcp.registeredTools': 'Registered MCP Tools',
  'mcp.issueKeyTitle': 'Issue MCP Access Key',
  'mcp.keyNamePlaceholder': 'e.g. Claude Desktop / Codex Agent',
  'mcp.deleteKeyTitle': 'Delete key {name}?',
  'mcp.deleteKeyDesc': 'MCP clients that use this key lose access immediately.',
} satisfies Messages<typeof source>;
