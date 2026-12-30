import type { Messages } from '../types';
import type source from '../zh-CN/status';

export default {
  'status.running': 'Läuft',
  'status.pending': 'Ausstehend',
  'status.queued': 'In Warteschlange',
  'status.partial': 'Teilweise abgeschlossen',
  'status.success': 'Erfolgreich',
  'status.failed': 'Fehlgeschlagen',
  'status.timeout': 'Zeitüberschreitung',
  'status.cancelled': 'Abgebrochen',
  'status.draft': 'Nicht angewendet',
  'status.applied': 'Angewendet',
  'status.error': 'Fehler',
  'status.valid': 'Gültig',
  'status.expiring': 'Läuft bald ab',
  'status.expired': 'Abgelaufen',
  'status.enabled': 'Aktiviert',
  'status.disabled': 'Deaktiviert',
  'status.started': 'Gestartet',
} satisfies Messages<typeof source>;
