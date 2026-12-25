import type { Messages } from '../types';
import type source from '../zh-CN/mcp';

export default {
  'mcp.accessKeys': 'MCP 存取金鑰',
  'mcp.issueKey': '簽發金鑰',
  'mcp.toolCount': '授權工具數',
  'mcp.expiresAt': '到期時間',
  'mcp.registeredTools': '已註冊 MCP 工具',
  'mcp.issueKeyTitle': '簽發 MCP 存取金鑰',
  'mcp.keyNamePlaceholder': '例如：Claude Desktop / Codex Agent',
  'mcp.deleteKeyTitle': '刪除金鑰 {name}？',
  'mcp.deleteKeyDesc': '使用此金鑰的 MCP 用戶端將立即失去存取權限。',
} satisfies Messages<typeof source>;
