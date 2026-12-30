import type { MessageKey, Translate } from '@/lib/i18n';

export interface McpTool {
  name: string;
  scope: 'read' | 'write';
  description: string;
}

export interface McpKey {
  id: number;
  name: string;
  tools: string[];
  enabled: boolean;
  expired: boolean;
  expires_at: number;
  last_used_at: number | null;
}

export interface McpData {
  enabled: boolean;
  protocol_version: string;
  endpoint: string;
  tools: McpTool[];
  keys: McpKey[];
  history: {
    id: number;
    key_name: string;
    actor: string;
    tool: string;
    status: string;
    client_ip: string;
    duration_ms: number;
    created_at: number;
  }[];
}

const descriptions: Record<string, MessageKey> = {
  'armilore.overview': 'mcp.overview',
  'armilore.apps.list': 'mcp.catalog',
  'armilore.apps.installed': 'mcp.installed',
  'armilore.websites.list': 'mcp.websites',
  'armilore.certificates.list': 'mcp.certificates',
  'armilore.containers.list': 'mcp.containers',
  'armilore.firewall.status': 'mcp.firewall',
  'armilore.tasks.list': 'mcp.tasks',
  'armilore.logs.list': 'mcp.logs',
  'armilore.apps.operate': 'mcp.operate',
  'armilore.firewall.rule.add': 'mcp.addRule',
  'armilore.backups.create': 'mcp.backup',
};

export function describeTool(tool: McpTool, t: Translate) {
  const label = descriptions[tool.name];
  return label ? t(label) : tool.description;
}

export function mcpClientConfig(url: string, key = '<YOUR_AMCP_KEY>') {
  return JSON.stringify(
    { mcpServers: { armilore: { url, headers: { Authorization: `Bearer ${key}` } } } },
    null,
    2,
  );
}
