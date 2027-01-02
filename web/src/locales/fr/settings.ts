import type { Messages } from '../types';
import type source from '../zh-CN/settings';

export default {
  'set.offlineCheck': 'Vérifier hors ligne',
  'set.offlineHint':
    'Sur une connexion sécurisée, choisissez le binaire Linux officiel (256 Mio max.) et saisissez le SHA-256 obtenu séparément. Le navigateur vérifie uniquement l’architecture et l’empreinte. Lancez la mise à niveau sur le serveur.',
  'set.binaryMismatch': 'Format, architecture ou SHA-256 incompatible',
  'set.restartHost': 'Redémarrer le serveur',
  'set.restartPanel': 'Redémarrer le panneau',
  'set.restartHint':
    'Les connexions seront interrompues. Enregistrez votre travail et vérifiez qu’aucune tâche n’est en cours.',
  'set.scheduled': 'Redémarrage planifié. Actualisez la page à la reprise du service.',
  'set.followSystem': 'Système',
  'set.recoveryCode': 'Code de récupération',
  'set.recoveryHint':
    'Conservez ces codes hors ligne. Chaque code est à usage unique et ne sera plus visible après la fermeture.',
  'set.rotateToken': 'Renouveler le jeton à l’enregistrement',
  'set.sessions': 'Sessions actives',
  'set.thisSession': 'Cet appareil',
  'set.endOthers': 'Fermer les autres sessions',
  'set.connection': 'Sessions et proxy',
  'set.sessionMinutes': 'Durée de session (5 à 10080 minutes)',
  'set.outboundProxy':
    'Proxy HTTP/HTTPS pour synchroniser la boutique et rechercher les mises à jour (sans identifiants)',
  'set.ipPolicy': 'Politique d’accès',
  'set.trustedProxies': 'Proxys inverses de confiance',
  'set.proxyHint':
    'Une IP ou un CIDR par ligne. Ajoutez uniquement les proxys qui remplacent les en-têtes de transfert. Laissez vide pour les ignorer.',
  'set.entranceResponse': 'Réponse hors de l’entrée sécurisée',
  'set.decoy': 'Page de leurre simple',
  'set.scopeMetrics': 'Métriques uniquement',
  'set.metricsHint':
    'Réservé à la collecte de métriques par Prometheus. Utilisez ce jeton pour l’authentification Bearer.',
  'set.editToken': 'Modifier le jeton d’API',
  'set.tokenOnce':
    'Ce jeton ne sera affiché qu’une fois. Enregistrez-le en lieu sûr avant de fermer.',
  'set.tokenScopeHint': 'Les autorisations ne peuvent plus être modifiées après la création.',
  'set.noExpiry': 'Sans expiration',
  'set.tokenIps': 'IP sources autorisées',
  'set.addIp': 'Ajouter l’IP actuelle {ip}',
  'set.tokenIpsHint':
    'Saisissez une IP ou un réseau CIDR par ligne. Laissez vide pour autoriser toutes les sources. Avec un proxy inverse, le panneau voit généralement l’IP du proxy.',
  'set.anyIp': 'Toutes',
  'set.tokenSearch': 'Rechercher par nom, propriétaire ou IP',
  'set.tokenInvalidExpiry': 'Choisissez une date d’expiration future.',
  'set.tokenInvalidIps':
    'Saisissez une IP ou une adresse réseau CIDR valide, par exemple 192.0.2.0/24.',
  'set.tokenChanged':
    'Le jeton a été modifié ou supprimé. Fermez cette fenêtre et vérifiez la liste.',
  'set.tokenInvalidName': 'Saisissez un nom de jeton valide.',
  'set.releaseNotes': 'Notes de version',
  'set.checkedAt': 'Dernière vérification',
  'set.publishedAt': 'Publication',
  'set.checkHelp':
    'Recherchez la dernière version stable sur GitHub. Aucune installation automatique.',
  'set.localHelp': 'Les versions compilées localement ne sont pas reliées au canal stable.',
  'set.localBuild': 'Compilation locale',
  'set.stable': 'Stable',
  'set.releasePage': 'Toutes les versions',
  'set.environment': 'Environnement',
  'set.commit': 'Révision du code',
  'set.builtAt': 'Date de compilation',
  'set.buildId': 'Compilation',
  'set.brandSaved': 'Identité visuelle enregistrée',
  'set.logoInvalid': 'Sélectionnez une image valide',
  'set.logoDefault': 'Rétablir le logo',
  'set.changeLogo': 'Changer le logo',
  'set.panelName': 'Nom du panneau',
  'set.general': 'Général et thème',
  'set.access': 'Sécurité et HTTPS',
  'set.members': 'Membres',
  'set.tokens': 'Jetons d’API',
  'set.theme': 'Thème',
  'set.light': 'Clair',
  'set.dark': 'Sombre',
  'set.accent': 'Couleur d’accentuation',
  'set.language': 'Langue',
  'set.cache.title': 'Paramètres du cache',
  'set.cache.summary': 'Options activées {count}/{total} · {duration}',
  'set.cache.configure': 'Configurer',
  'set.cache.tabs': 'Mémoriser les onglets actifs',
  'set.cache.pagination': 'Mémoriser le nombre de lignes par page',
  'set.cache.refresh': 'Mémoriser les intervalles d’actualisation',
  'set.cache.search': 'Mémoriser les termes de recherche',
  'set.cache.duration': 'Durée du cache',
  'set.cache.helper':
    'La durée commence à la dernière modification de chaque valeur. À expiration, la valeur par défaut est rétablie.',
  'set.cache.24h': '24 heures',
  'set.cache.week': 'Une semaine',
  'set.cache.month': 'Un mois',
  'set.cache.forever': 'Sans limite',
  'set.cache.defaults': 'Rétablir les valeurs par défaut',
  'set.cache.clear': 'Vider le cache de l’interface du panneau dans ce navigateur',
  'set.cache.cleared': 'Cache de l’interface du panneau vidé',
  'set.cache.invalid': 'Paramètres du cache invalides. Vérifiez les options et la durée du cache.',
  'set.https': 'Activer HTTPS pour le panneau',
  'set.httpsDesc':
    'Le panneau utilisera uniquement TLS avec un certificat autosigné de 20 ans ou un certificat personnalisé. Désactivez cette option pour utiliser HTTP en clair.',
  'set.entrance': 'Chemin d’accès sécurisé',
  'set.entranceReserved': 'Ce chemin est réservé au panneau. Choisissez un autre chemin.',
  'set.entranceChange':
    'L’enregistrement désactive immédiatement l’ancien accès et ferme toutes les autres sessions. Ajoutez la nouvelle adresse à vos favoris.',
  'set.entranceHint':
    'Utilisez de 6 à 64 lettres latines, chiffres, tirets ou traits de soulignement.',
  'set.listenHint': 'Saisissez une adresse IP et un port, par exemple 0.0.0.0:18080 ou [::]:18080.',
  'set.domainHint': 'Saisissez uniquement le nom de domaine, par exemple panel.example.com.',
  'set.newAccess': 'Nouvelle adresse du panneau',
  'set.addressNow':
    'L’ancienne adresse cessera de fonctionner dès l’enregistrement. Notez la nouvelle adresse.',
  'set.domainNow':
    'Vérifiez que le nouveau domaine pointe vers ce serveur. Reconnectez-vous après le changement.',
  'set.listenerPending':
    'Redémarrez le panneau pour appliquer la nouvelle adresse d’écoute ou les réglages HTTPS.',
  'set.accessSaved': 'Paramètres d’accès enregistrés',
  'set.systemIp': 'Adresse IP du serveur',
  'set.systemIpHint':
    'Saisissez une adresse IP publique ou privée. Laissez ce champ vide pour la détection automatique.',
  'set.systemIpInvalid':
    'Saisissez une adresse IPv4 ou IPv6 valide. Les adresses de bouclage ou non spécifiées sont exclues.',
  'set.listen': 'Adresse d’écoute',
  'set.bindDomain': 'Limiter l’accès au domaine associé',
  'set.password': 'Changer le mot de passe administrateur',
  'set.mfa': 'Authentification à deux facteurs (TOTP)',
  'set.updateTitle': 'Version et mises à jour',
  'set.currentVersion': 'Version actuelle',
  'set.upToDate': 'À jour',
  'set.checkUpdate': 'Rechercher des mises à jour',
  'set.updateCheckFailed': 'Les informations de version sont indisponibles. Réessayez plus tard.',
  'set.account': 'Compte et sécurité',
  'set.accountPassword': 'Changer le mot de passe',
  'set.accountHint':
    'Modifiez votre mot de passe et activez ou désactivez l’authentification à deux facteurs (TOTP).',
  'set.readOnly':
    'Votre rôle permet de consulter les contenus autorisés et de gérer votre mot de passe et votre authentification à deux facteurs. Les autres modifications sont réservées aux administrateurs.',
  'set.accentInk': 'Noir obsidienne',
  'set.accentCobalt': 'Bleu cobalt',
  'set.accentGold': 'Or champagne',
  'set.accentIndigo': 'Indigo',
  'set.accentEmerald': 'Vert émeraude',
  'set.accentRose': 'Rose',
  'set.savedRestart': 'Modifications enregistrées. Redémarrez le panneau pour les appliquer.',
  'set.passwordInvalid':
    'Saisissez votre mot de passe actuel et un nouveau mot de passe d’au moins 12 caractères.',
  'set.currentPassword': 'Mot de passe actuel',
  'set.newPassword': 'Nouveau mot de passe (12 caractères minimum)',
  'set.updatePassword': 'Mettre à jour le mot de passe',
  'set.addMember': 'Ajouter un membre',
  'set.memberNameRule':
    'Le nom d’utilisateur doit compter au moins 3 caractères et ne pas dépasser 100 octets. Les caractères de contrôle sont interdits.',
  'set.passwordRule':
    'Le mot de passe doit compter au moins {min} caractères, ne pas dépasser {max} octets et ne pas contenir uniquement des espaces.',
  'set.usernameTaken': 'Ce nom d’utilisateur est déjà utilisé.',
  'set.passwordIncorrect': 'Le mot de passe actuel est incorrect.',
  'set.username': 'Nom d’utilisateur',
  'set.role': 'Rôle',
  'set.memberMfa': '2FA',
  'set.mfaOn': 'Activée',
  'set.mfaOff': 'Désactivée',
  'set.issueToken': 'Créer un jeton',
  'set.tokenScope': 'Autorisations',
  'set.initialPassword': 'Mot de passe initial (8 caractères minimum)',
  'set.roleOperator': 'Opérateur',
  'set.roleViewer': 'Lecteur',
  'set.roleAdmin': 'Administrateur',
  'set.issueTokenTitle': 'Créer un jeton d’API',
  'set.tokenName': 'Nom du jeton',
  'set.scopeRead': 'Lecture seule',
  'set.scopeAdmin': 'Administration',
  'set.memberDeleteTitle': 'Supprimer le membre {name} ?',
  'set.memberDeleteDesc':
    'Le compte, ses jetons d’API et ses clés MCP seront définitivement supprimés.',
  'set.rbacHint':
    'Les administrateurs gèrent le panneau. Les opérateurs contrôlent les services attribués. Les lecteurs disposent d’un accès en lecture seule.',
  'set.allowedServices': 'Instances attribuées',
  'set.operatorHint':
    'Les opérateurs peuvent démarrer, arrêter, redémarrer et recharger les instances attribuées. Les autres instances restent en lecture seule.',
  'set.manageMember': 'Gérer',
  'set.editMemberTitle': 'Gérer le membre {name}',
  'set.memberActive': 'Compte actif',
  'set.memberActiveDesc':
    'Si vous désactivez ce compte, modifiez son rôle ou réinitialisez son mot de passe ou sa double authentification, ses sessions seront fermées, ses jetons d’API révoqués et ses clés MCP désactivées.',
  'set.resetPasswordLabel': 'Réinitialiser le mot de passe (facultatif)',
  'set.resetPasswordPlaceholder':
    'Laisser vide pour conserver le mot de passe (8 caractères minimum)',
  'set.resetMfaLabel':
    'Dissocier le second facteur en cas de perte de l’application d’authentification',
  'set.memberUpdated': 'Autorisations du membre mises à jour',
  'set.tokenDeleteTitle': 'Supprimer le jeton {name} ?',
  'set.tokenDeleteDesc': 'Les clients qui utilisent ce jeton perdront immédiatement leur accès.',
  'set.replaceCert': 'Remplacer le certificat du panneau',
  'set.chooseCert': 'Sélectionner un certificat',
  'set.certApplied': 'Le nouveau certificat est actif pour les nouvelles connexions',
  'set.certStored': 'Certificat enregistré pour la prochaine activation de HTTPS',
  'set.certFollows':
    'Le panneau applique automatiquement les renouvellements du certificat ACME associé.',
  'set.certLiveHint':
    'La liaison actuelle sera remplacée. Les nouvelles connexions utiliseront immédiatement le nouveau certificat.',
  'set.certOfflineHint':
    'Le panneau utilise HTTP. Le remplacement du certificat n’active pas HTTPS.',
  'set.certOutOfSync':
    'Le certificat du panneau diffère du certificat associé. Déployez-le à nouveau.',
  'set.certSaveFirst': 'Enregistrez ou annulez d’abord les modifications d’accès.',
  'set.regenCertDesc':
    'Crée un certificat autosigné valable 20 ans. Le navigateur peut afficher un avertissement de confiance.',
  'set.regenCertConfirm': 'Renouveler',
  'set.updateAvailable': 'Mise à jour disponible',
  'set.installUpdate': 'Installer la mise à jour',
  'set.updateSpace':
    'Il faut environ {required} sur la partition contenant {path}. Il reste {available}.',
  'set.updateSpaceLow': 'Libérez de l’espace puis actualisez avant la mise à jour.',
  'set.updateTasksRunning':
    'Tâches en cours : {count}. Attendez la fin de leur exécution pour mettre à jour le panneau.',
  'set.updateRestartRequired':
    'Redémarrez le panneau et vérifiez que vous pouvez vous connecter avec les nouveaux paramètres d’accès.',
  'set.installUpdateTitle': 'Installer la mise à jour d’Armilore ?',
  'set.installUpdateDesc':
    'La base et la configuration sont sauvegardées. Le panneau redémarre brièvement et revient en arrière si le démarrage échoue.',
  'set.updateStarted': 'Mise à jour démarrée. Le panneau va redémarrer brièvement.',
  'set.updateRunning': 'Mise à jour du panneau',
  'set.updateDownloading': 'Téléchargement de la mise à jour',
  'set.updateVerifying': 'Vérification du fichier et de la version',
  'set.updateBackup': 'Préparation de la sauvegarde de la base et de la configuration',
  'set.updateRestart': 'Redémarrage et vérification du panneau',
  'set.updateRestored': 'Échec de la mise à jour. La version précédente fonctionne de nouveau.',
  'set.updateSuccess': 'Mise à jour terminée',
  'set.updateFailed': 'Échec de la mise à jour',
  'set.updateReconnect': 'Reconnexion au panneau…',
  'set.installerBusy':
    'Une installation, une mise à jour ou une modification des accès est en cours. Réessayez dans un instant.',
  'set.updateChanged':
    'La mise à jour disponible a changé. Vérifiez le dernier numéro de build avant l’installation.',
  'set.updateUnknown':
    'Aucune mise à jour ne correspond à cette demande. Vérifiez le numéro de build actuel et le journal de mise à jour du panneau.',
  'set.updateUnconfirmed': 'Vérifier la mise à jour',
  'set.updateTimeout':
    'Reconnexion impossible après deux minutes. La mise à jour est peut-être encore en cours. Vérifiez le service du panneau et actualisez l’état.',
  'set.updateRefreshHint':
    'Le panneau utilise une autre version compilée. Enregistrez vos modifications avant de recharger la page.',
  'set.updateRefreshPage': 'Recharger la page',
  'set.updateTarget': 'Build cible',
  'set.updateFinishedAt': 'Fin',
  'tkx.cancel': 'Annuler',
  'tkx.retry': 'Réessayer',
  'tkx.stopping': 'Arrêt en cours',
  'tkx.stopWarning':
    'Arrêter le script peut laisser des modifications déjà effectuées sur cet hôte. Vérifiez l’hôte avant de réessayer.',
  'tkx.cancelled': 'Arrêt demandé. Attente de la fin du processus.',
  'tkx.retried': 'Nouvelle tentative enregistrée',
} satisfies Messages<typeof source>;
