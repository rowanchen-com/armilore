import type { Messages } from '../types';
import type source from '../zh-CN/status';

export default {
  'status.running': 'En cours',
  'status.pending': 'En attente',
  'status.queued': 'En file d’attente',
  'status.partial': 'Partiel',
  'status.success': 'Réussi',
  'status.failed': 'Échec',
  'status.timeout': 'Délai dépassé',
  'status.cancelled': 'Annulé',
  'status.draft': 'Non appliqué',
  'status.applied': 'Appliqué',
  'status.error': 'Erreur',
  'status.valid': 'Valide',
  'status.expiring': 'Expire bientôt',
  'status.expired': 'Expiré',
  'status.enabled': 'Activé',
  'status.disabled': 'Désactivé',
  'status.started': 'Démarré',
} satisfies Messages<typeof source>;
