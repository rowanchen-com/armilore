import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': 'Veuillez vous reconnecter.',
  'auth.adminRequired': 'Droits d’administration requis',
  'login.username': 'Nom d’utilisateur',
  'login.usernamePlaceholder': 'Nom d’utilisateur',
  'login.password': 'Mot de passe',
  'login.passwordPlaceholder': 'Saisissez votre mot de passe',
  'login.mfaCode': 'Code de vérification',
  'login.mfaPlaceholder': 'Code à 6 chiffres de l’application d’authentification',
  'login.submit': 'Se connecter',
  'login.signingIn': 'Connexion…',
  'login.tooMany': 'Trop de tentatives. Réessayez dans 1 minute.',
  'login.denied': 'Ce compte ne peut pas se connecter pour le moment. Contactez un administrateur.',
  'login.invalidCode': 'Code incorrect. Saisissez le dernier code à 6 chiffres.',
  'login.sessionFailed':
    'Impossible d’ouvrir une session. Vérifiez que votre navigateur accepte les cookies de ce site.',
  'login.unavailable': 'Connexion temporairement indisponible. Réessayez plus tard.',
  'login.error': 'Nom d’utilisateur ou mot de passe incorrect',
  'factor.code': 'Saisissez le code à 6 chiffres',
  'factor.hint':
    'Scannez le code QR avec votre application d’authentification ou ajoutez la clé secrète manuellement. Saisissez ensuite le code à 6 chiffres pour terminer.',
  'factor.setup': 'Configurer l’authentification à deux facteurs',
  'factor.enable': 'Vérifier et activer',
  'factor.off': 'Désactiver l’authentification à deux facteurs',
  'factor.expired':
    'Le code QR a expiré. Recommencez la configuration de l’authentification à deux facteurs.',
} satisfies Messages<typeof source>;
