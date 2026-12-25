import type { Messages } from '../types';
import type source from '../zh-CN/websites';

export default {
  'web.sites': 'Websites',
  'web.certs': 'Certificates',
  'web.addSite': 'New Website',
  'web.domain': 'Primary Domain',
  'web.engine': 'Engine',
  'web.type': 'Type',
  'web.preview': 'Config Preview',
  'web.addCert': 'New Certificate',
  'web.certSelfSigned': 'Generate 20-Year Self-Signed',
  'web.certManual': 'Upload Custom PEM',
  'web.certNote':
    'Supports 20-year self-signed certificates and manual PEM import; ACME automation is planned for a later milestone.',
  'web.configStatus': 'Config Status',
  'web.apply': 'Apply Config',
  'web.applying': 'Applying...',
  'web.applyError': 'Apply Failed',
  'web.applySuccess': 'Configuration applied',
  'web.savedApplyFailed': 'Website saved, but applying configuration failed: ',
  'web.toggleApplyFailed': 'Enabled state changed, but applying configuration failed: ',
  'web.applyHint':
    'Creating, toggling, or applying a website writes and reloads the Nginx config automatically. If it fails, check the error in the list and retry.',
  'web.nginxOnly': 'Only Nginx is supported',
  'web.appliedAt': 'Applied at',
  'web.applyFailed': 'Failed to apply configuration: ',
  'web.toggleFailed': 'Failed to toggle enabled state: ',
  'web.deleteFailed': 'Failed to delete website: ',
  'web.createFailed': 'Failed to create website: ',
  'web.readOnly':
    'Read-only access: you can view websites, config status, and config previews. Creating, toggling, applying configuration, deleting, and certificate actions are restricted to administrators.',
  'web.typeStatic': 'Static',
  'web.typeProxy': 'Reverse Proxy',
  'web.upstream': 'Upstream URL',
  'web.certSource': 'Source',
  'web.certSan': 'Domains / SAN',
  'web.certExpires': 'Valid Until',
  'web.certDomains': 'Domains / IPs (comma separated)',
  'web.certPem': 'Certificate PEM',
  'web.keyPem': 'Private Key PEM',
  'web.deleteTitle': 'Delete website {domain}?',
  'web.deleteDesc':
    'Its Nginx configuration is removed and Nginx reloads. Files in the site directory are kept.',
  'web.certDeleteTitle': 'Delete certificate {name}?',
  'web.certDeleteDesc': "The certificate and its private key are deleted. This can't be undone.",
} satisfies Messages<typeof source>;
