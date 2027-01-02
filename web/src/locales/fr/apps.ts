import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.fpm.general': 'Général',
  'apps.fpm.functions': 'Fonctions désactivées',
  'apps.fpm.uploads': 'Limites d’envoi',
  'apps.fpm.timeouts': 'Délais d’attente',
  'apps.fpm.performance': 'Performances',
  'apps.fpm.status': 'État de FPM',
  'apps.fpm.slowLog': 'Requêtes lentes',
  'apps.fpm.container': 'Conteneur',
  'apps.fpm.source': 'Source et historique',
  'apps.fpm.sessions': 'Sessions',
  'apps.fpm.startFirst':
    'Démarrez l’environnement pour vérifier la configuration et consulter les données en direct.',
  'apps.fpm.invalidValue': 'Valeur incorrecte pour {key}. Essayez une valeur comme {example}.',
  'apps.fpm.postLimit':
    'post_max_size doit être supérieur ou égal à upload_max_filesize. La valeur 0 supprime la limite.',
  'apps.fpm.poolLimits':
    'En mode dynamique, le nombre initial de processus doit se situer entre le minimum et le maximum de processus inactifs. Le maximum ne doit pas dépasser pm.max_children.',
  'apps.fpm.recommendedChildren': 'Limite de processus recommandée · {count}',
  'apps.fpm.addFunction': 'Ajouter des fonctions',
  'apps.fpm.searchFunctions': 'Rechercher une fonction désactivée',
  'apps.fpm.invalidFunction':
    'Vérifiez les noms des fonctions, supprimez les doublons et respectez la longueur maximale de la liste.',
  'apps.fpm.restoreFunctions': 'Rétablir la liste recommandée',
  'apps.fpm.functionHint':
    'Séparez les noms par des virgules. La liste recommandée remplacera votre brouillon. Avant d’enregistrer, vérifiez que vos applications peuvent fonctionner sans ces fonctions.',
  'apps.fpm.pool': 'Pool',
  'apps.fpm.manager': 'Gestion des processus',
  'apps.fpm.started': 'Démarrage',
  'apps.fpm.active': 'Processus actifs',
  'apps.fpm.idle': 'Processus inactifs',
  'apps.fpm.total': 'Total des processus',
  'apps.fpm.accepted': 'Connexions acceptées',
  'apps.fpm.queue': 'Connexions en attente',
  'apps.fpm.peakQueue': 'Pic de connexions en attente',
  'apps.fpm.peakActive': 'Pic de processus actifs',
  'apps.fpm.limitReached': 'Nombre de fois où la limite a été atteinte',
  'apps.fpm.slow': 'Requêtes lentes',
  'apps.fpm.slowThreshold': 'Seuil des requêtes lentes',
  'apps.fpm.applyPreset': 'Appliquer le modèle d’extensions',
  'apps.fpm.presetHint': 'Installer {names} et conserver les extensions chargées.',
  'apps.fpm.installExtension': 'Installer l’extension',
  'apps.fpm.uninstallExtension': 'Désinstaller l’extension',
  'apps.fpm.validation':
    'Lors de l’enregistrement ou de la restauration, le conteneur exécute php-fpm -t. Si le contrôle réussit, le service est rechargé. En cas d’échec, la configuration initiale est rétablie.',
  'apps.fpm.containerLog': 'Journaux du conteneur',
  'apps.fpm.errorLog': 'Journal des erreurs FPM',
  'apps.tab.modules': 'Modules',
  'apps.tab.extensions': 'Extensions',
  'apps.tab.guard': 'Protection HTTPS',
  'apps.selection.preset': 'Modèle',
  'apps.selection.manual': 'Sélection personnalisée',
  'apps.selection.defaults': 'Modules par défaut',
  'apps.selection.search': 'Rechercher un nom ou une description',
  'apps.selection.category': 'Toutes les catégories',
  'apps.selection.user': 'Mes modèles · {name}',
  'apps.category.network': 'Réseau',
  'apps.category.data': 'Traitement des données',
  'apps.category.system': 'Système',
  'apps.category.database': 'Bases de données',
  'apps.category.cache': 'Cache',
  'apps.category.media': 'Médias',
  'apps.category.compression': 'Compression',
  'apps.category.async': 'Traitement asynchrone',
  'apps.category.debug': 'Débogage',
  'apps.extensions.loaded': 'Extensions chargées',
  'apps.extensions.partial':
    'Cette instance ne fournit pas la liste complète des modules chargés. Seules les extensions dont l’installation est confirmée sont affichées.',
  'apps.extensions.overviewHint':
    'Les extensions intégrées et celles du cœur de PHP sont actives et verrouillées par défaut. Vous pouvez activer ou désactiver les extensions précompilées en quelques secondes. Pour installer une autre extension tierce, saisissez son nom de paquet PIE ci-dessous.',
  'apps.extensions.origin': 'Source',
  'apps.extensions.builtin': 'Intégrée à PHP',
  'apps.extensions.builtinHint':
    'Module compilé directement dans PHP. Il ne peut pas être désinstallé.',
  'apps.extensions.core': 'Cœur de PHP',
  'apps.extensions.coreHint':
    'Extension activée par défaut dans l’image. Elle ne peut pas être désinstallée.',
  'apps.extensions.official': 'Officielle précompilée',
  'apps.extensions.officialHint':
    'Fournie avec les sources de PHP et précompilée dans l’image. Vous pouvez l’activer ou la désactiver à chaud.',
  'apps.extensions.thirdPartyPrebuilt': 'Tierce précompilée',
  'apps.extensions.thirdPartyHint':
    'Extension de la communauté PECL ou PIE précompilée dans l’image. Vous pouvez l’activer ou la désactiver à chaud.',
  'apps.extensions.pie': 'Tierce via PIE',
  'apps.extensions.pieHint': 'Extension tierce compilée à la demande avec PIE.',
  'apps.extensions.thirdParty': 'Extensions tierces',
  'apps.extensions.protected': 'Verrouillée',
  'apps.extensions.custom': 'Extensions PIE personnalisées',
  'apps.extensions.required': 'Extensions du cœur activées par défaut',
  'apps.extensions.requiredHint':
    'Chaque modèle inclut les modules intégrés à PHP (par exemple {examples}) et les {count} extensions du cœur ci-dessous. Vous n’avez pas besoin de les sélectionner.',
  'apps.extensions.optional': 'Extensions tierces et facultatives',
  'apps.extensions.skipped':
    'La version {version} ne prend pas en charge {names}. Ces extensions seront ignorées.',
  'apps.extensions.hint':
    'Séparez les noms vendor/package par des virgules. Les paquets personnalisés nécessitent de construire une image locale.',
  'apps.extensions.invalid':
    'Vérifiez les noms et la longueur. Utilisez le format vendor/package en minuscules et supprimez les doublons.',
  'apps.extensions.notInstalled': 'Non installées',
  'apps.extensions.unsupported': 'Version incompatible',
  'apps.extensions.locked': 'Gestion externe',
  'apps.extensions.rebuild':
    'L’ajout ou la suppression d’un paquet PIE personnalisé reconstruit l’image locale et remplace le conteneur.',
  'apps.modules.mode': 'Type de compilation',
  'apps.modules.build': 'État de compilation',
  'apps.modules.ready': 'Prêt',
  'apps.modules.description': 'Description',
  'apps.modules.dynamic': 'Dynamique',
  'apps.modules.apply': 'Appliquer et recharger',
  'apps.guard.antiHijack': 'Bloquer les domaines inconnus',
  'apps.guard.antiHijackHint':
    'Bloque les requêtes HTTPS sans site correspondant pour éviter d’afficher le contenu d’un autre site.',
  'apps.guard.reject': 'Refuser la négociation SSL par défaut',
  'apps.guard.rejectHint':
    'Refuse la négociation des domaines inconnus pour éviter d’exposer le certificat d’un site.',
  'apps.guard.redirect': 'Rediriger vers le port personnalisé',
  'apps.guard.redirectHint':
    'Utilise le port HTTPS du site pour les redirections de HTTP vers HTTPS.',
  'apps.guard.conflict':
    'Si un site HTTPS est déjà défini par défaut, désactivez d’abord ce réglage pour éviter un conflit.',
  'apps.metrics.title': 'Connexions en temps réel',
  'apps.metrics.active': 'Connexions actives',
  'apps.metrics.accepts': 'Connexions acceptées',
  'apps.metrics.handled': 'Connexions traitées',
  'apps.metrics.requests': 'Total des requêtes',
  'apps.metrics.reading': 'Lecture des en-têtes',
  'apps.metrics.writing': 'Envoi des réponses',
  'apps.metrics.waiting': 'En attente de requêtes',
  'apps.workbench.restartRequired':
    'Après l’enregistrement, redémarrez le service pour appliquer les modifications.',
  'apps.runtimeChanged':
    'Impossible d’identifier une installation unique. Actualisez la liste des applications installées.',
  'apps.snap.title': 'Historique de configuration',
  'apps.snap.create': 'Créer un instantané',
  'apps.snap.scope':
    'Seule la configuration est enregistrée. Les fichiers des sites et les données des bases sont exclus. Les 20 derniers instantanés automatiques précédant une modification ou une reconfiguration sont conservés.',
  'apps.snap.unavailable':
    '{count} entrées sont illisibles ou appartiennent à une autre installation.',
  'apps.snap.manual': 'Manuel',
  'apps.snap.upgrade': 'Avant mise à niveau',
  'apps.snap.reconfigure': 'Avant reconfiguration',
  'apps.snap.restore': 'Avant restauration',
  'apps.snap.edit': 'Avant modification',
  'apps.snap.compare': 'Comparer',
  'apps.snap.apply': 'Restaurer la configuration',
  'apps.snap.confirm':
    'La configuration actuelle sera d’abord enregistrée. Les fichiers sélectionnés seront restaurés selon les règles d’enregistrement de l’application. Les données applicatives resteront intactes.',
  'apps.snap.useDraft': 'Charger comme brouillon',
  'apps.snap.draftConfirm':
    'Remplace le brouillon non enregistré. Vérifiez-le et enregistrez-le pour reconstruire l’application.',
  'apps.snap.draftNote':
    'Charge les paramètres enregistrés et le YAML Compose. La reconstruction régénère .env et les fichiers de surcharge selon les paramètres. Les modifications manuelles de ces fichiers et les données des volumes ne seront pas restaurées.',
  'apps.snap.list': 'Retour à l’historique',
  'apps.snap.layout':
    'Les chemins ou les paramètres ont changé. Seule la comparaison est disponible.',
  'apps.snap.version':
    'Impossible de vérifier la compatibilité des versions. Seule la comparaison est disponible.',
  'apps.snap.stale':
    'La configuration a changé. Rouvrez les paramètres de l’application et comparez à nouveau.',
  'apps.snap.noRevision':
    'Reconstruction impossible tant que la configuration actuelle est illisible.',
  'apps.snap.delete': 'Supprimer cet instantané de configuration ?',
  'apps.snap.direction': 'Configuration actuelle → instantané. Peut contenir des mots de passe.',
  'apps.snap.reveal': 'Afficher le contenu',
  'apps.snap.hide': 'Masquer le contenu',
  'apps.snap.same': 'La configuration actuelle correspond à cet instantané.',
  'apps.storeSettings.uninstallDeleteBackup':
    'Présélectionner le nettoyage des instantanés à la désinstallation',
  'apps.storeSettings.uninstallDeleteBackupDesc':
    'Vous pourrez décocher cette option à la désinstallation. Les sauvegardes de sites, bases et volumes seront conservées.',
  'apps.snap.purge': 'Supprimer {count} instantanés de configuration ({size})',
  'apps.snap.purgeHint':
    'Supprime aussi définitivement les instantanés manuels et ceux créés avant une mise à niveau. Les autres sauvegardes seront conservées.',
  'apps.snap.keepHint':
    'Les instantanés resteront disponibles dans Sauvegardes → Configurations des applications.',
  'apps.snap.tab': 'Configurations des applications',
  'apps.snap.filter': 'Rechercher une instance, un identifiant ou une version',
  'apps.snap.library':
    'Inclut les instantanés conservés après désinstallation. Comparez-les et restaurez-les depuis les paramètres d’une application installée.',
  'apps.snap.secrets':
    'Le JSON compressé contient les paramètres bruts, dont d’éventuels mots de passe et clés. Conservez-le en lieu sûr.',
  'apps.initialFields':
    'Ces champs servent uniquement à l’initialisation et conservent leur valeur lors d’une reconstruction. {fields}',
  'apps.composeChanged':
    'Le fichier Compose a été modifié hors du panneau. L’éditeur affiche le fichier en service. Désactiver la modification personnalisée rétablira le modèle installé.',
  'apps.beforeUpgrade': 'Sauvegarde avant mise à niveau',
  'apps.skipArchive': 'Ignorer la sauvegarde',
  'apps.backupConfigOnly': 'Paramètres uniquement',
  'apps.backupProject': 'Arrêter et sauvegarder l’application et les données montées',
  'apps.checkDirectory': 'Vérification des montages et de l’espace libre…',
  'apps.archiveRunning':
    'Le conteneur sera arrêté pour la sauvegarde et la mise à niveau. En cas d’échec de la sauvegarde, la mise à niveau sera annulée et Armilore tentera de redémarrer le conteneur d’origine.',
  'apps.archiveStopped':
    'Le conteneur est arrêté. Il le restera en cas d’échec de la sauvegarde et démarrera lors de la mise à niveau.',
  'apps.stoppingForBackup': 'Arrêt du conteneur et attente de la fin des écritures',
  'apps.archivingProject': 'Compression du dossier du projet et des paramètres',
  'apps.projectBackupReady': 'Sauvegarde avant mise à niveau terminée',
  'apps.archiveSpace':
    'Suspendez les autres écritures. Le calcul de l’espace requis inclut les fichiers temporaires et l’archive finale.',
  'apps.archiveScope':
    'Inclut les fichiers du projet, les paramètres et les montages indiqués. La couche inscriptible est exclue. L’image d’origine reste en local. Revenez à la version précédente sans démarrer le conteneur, puis restaurez l’archive depuis l’historique des sauvegardes.',
  'apps.keepStopped': 'Garder le conteneur à l’arrêt après le retour en arrière',
  'apps.stoppedRollbackHint':
    'Seuls l’image et les paramètres seront rétablis. Si nécessaire, restaurez les données depuis l’historique des sauvegardes, puis démarrez le conteneur manuellement.',
  'apps.startRollbackHint':
    'Le service sera brièvement interrompu. L’ancienne image démarrera avec les données actuelles. Vérifiez leur compatibilité, car les données ne seront pas restaurées.',
  'apps.upgradeBackupHint':
    'Enregistrez la configuration actuelle pour la comparer après la mise à niveau. Sauvegardez les bases et les fichiers des sites séparément.',
  'apps.storeSettings.upgradeBackupDesc':
    'Créez un instantané de configuration avant la mise à niveau. Dans les paramètres de l’application, comparez les versions et restaurez les configurations compatibles.',
  'apps.snap.files': 'Fichiers · {count}',
  'apps.snap.onlySaved': 'Uniquement dans l’instantané. Peut contenir des mots de passe.',
  'apps.snap.onlyLive':
    'Uniquement dans la configuration actuelle. Peut contenir des mots de passe.',
  'apps.storeSettings.upgradeDeleteImageDesc':
    'Retirer l’ancienne étiquette uniquement si l’empreinte du registre a été enregistrée. Un téléchargement pourra être nécessaire pour revenir en arrière.',
  'apps.recoveryInProgress':
    'Restauration du déploiement précédent. Attendez la fin de la récupération.',
  'apps.recoveryStopped':
    'L’image et les paramètres d’origine ont été rétablis. Le conteneur reste arrêté, car la mise à niveau a pu modifier les données. Vérifiez la sauvegarde associée, restaurez-la si nécessaire et démarrez le conteneur manuellement.',
  'apps.recoveryRestored':
    'La modification n’a pas été appliquée. Le déploiement précédent a été rétabli.',
  'apps.recoveryUnconfirmed':
    'Impossible de confirmer la restauration. Vérifiez le service, la configuration et les données avant de réessayer.',
  'apps.rollbackAction': 'Déploiement précédent',
  'apps.rollbackTarget': 'Conteneur {name} · Modèle {version} · Image {tag} ({image})',
  'apps.rollbackNone': 'Aucun déploiement antérieur vérifié n’est disponible.',
  'apps.rollbackLocal': 'Image d’origine trouvée sur l’hôte.',
  'apps.rollbackPull':
    'L’image d’origine sera récupérée à partir de son empreinte et son identifiant sera vérifié.',
  'apps.rollbackMissing':
    'L’image d’origine est introuvable et aucune empreinte du registre n’est disponible.',
  'apps.rollbackScope':
    'Le conteneur sera recréé avec l’image et la configuration précédentes. Le service sera brièvement interrompu. Sauvegardez les données montées et les bases au préalable, car elles ne seront pas restaurées.',
  'apps.managedImage':
    'Version actuelle de l’image : {tag}. Utilisez « Mettre à niveau » pour la changer.',
  'apps.rollbackMigration':
    'La version précédente est hors de la plage prise en charge. Migrez ou restaurez les données avant de changer de version.',
  'apps.rebuildImage': 'Étiquette de l’image',
  'apps.rebuildExternal':
    'Compose a été modifié hors du panneau. Vérifiez-le et enregistrez-le d’abord dans Paramètres.',
  'apps.rebuildUnavailable':
    'Reconstruction impossible tant que le conteneur est dans l’état {state}. Actualisez lorsqu’il est prêt.',
  'apps.rebuildMissing':
    'Le conteneur est absent. Recréez-le et démarrez-le à partir des fichiers Compose enregistrés. Cette opération ne récupère pas les données supprimées.',
  'apps.rebuildStopped':
    'Le conteneur arrêté démarrera après la reconstruction. Les dossiers montés seront conservés. Les modifications en dehors de ces dossiers seront perdues.',
  'apps.rebuildRunning':
    'Le service sera brièvement interrompu. Les dossiers montés seront conservés. Les modifications en dehors de ces dossiers seront perdues.',
  'apps.rebuildPinned':
    'L’image locale épinglée lors du retour en arrière sera réutilisée. Utilisez « Mettre à niveau » pour la changer.',
  'apps.rebuildPull':
    'Téléchargez l’image portant la même étiquette depuis le registre. Son contenu a pu changer. Sauvegardez d’abord les données de l’application.',
  'apps.rebuildLocalTag':
    'Utilisez l’image portant cette étiquette sur cet hôte. Activez le téléchargement si elle est absente.',
  'apps.rebuildLocal': 'Réutiliser l’image actuelle par identifiant sans téléchargement.',
  'apps.selectionCount': 'Sélection : {count}',
  'apps.clearSelection': 'Effacer',
  'apps.recommended': 'Recommandé',
  'apps.all': 'Toutes les applications',
  'apps.installed': 'Installées',
  'apps.settingsTab': 'Paramètres du catalogue',
  'apps.sortMode': 'Réorganiser',
  'apps.sortDone': 'Enregistrer l’ordre',
  'apps.sortCancel': 'Annuler',
  'apps.sortHint':
    'Faites glisser les applications installées ou utilisez les flèches, puis enregistrez.',
  'apps.pinHome': 'Afficher sur l’accueil',
  'apps.install': 'Installer',
  'apps.installNew': 'Nouvelle instance',
  'apps.installedCount': 'Installées : {count}',
  'apps.manage': 'Gérer',
  'apps.settings': 'Paramètres',
  'apps.params': 'Paramètres d’installation',
  'apps.detail': 'Détails',
  'apps.upgrade': 'Mettre à niveau',
  'apps.rollback': 'Revenir en arrière',
  'apps.uninstall': 'Désinstaller',
  'apps.rebuild': 'Reconstruire',
  'apps.start': 'Démarrer',
  'apps.stop': 'Arrêter',
  'apps.restart': 'Redémarrer',
  'apps.reload': 'Recharger',
  'apps.syncStore': 'Synchroniser le catalogue',
  'apps.syncLocal': 'Relancer l’analyse locale',
  'apps.syncTaskTitle': 'Synchroniser le catalogue d’applications',
  'apps.searchPlaceholder': 'Rechercher des applications…',
  'apps.actionRun': 'Exécuter',
  'apps.actionQueued': 'Tâche placée en file d’attente en arrière-plan',
  'apps.actionFailed': 'Échec de l’action. Consultez les journaux de la tâche.',
  'apps.actionSuccess': 'Action réussie',
  'apps.adminOnly': 'Administrateurs uniquement',
  'apps.requiredFields': 'Renseignez les paramètres obligatoires : {fields}',
  'apps.confirmTitle': '{action} {app} ?',
  'apps.confirmDestructive': 'Cette action risque de perturber les services en cours.',
  'apps.group.cert': 'Certificats',
  'apps.group.container': 'Conteneurs',
  'apps.group.database': 'Bases de données',
  'apps.group.runtime': 'Environnements',
  'apps.group.system': 'Système',
  'apps.group.web': 'Web',
  'apps.installModalTitle': 'Installation · {app}',
  'apps.paramsModalTitle': 'Paramètres · {app}',
  'apps.detailModalTitle': 'Détails · {app}',
  'apps.upgradeModalTitle': 'Mise à niveau · {app}',
  'apps.uninstallModalTitle': 'Désinstallation · {app}',
  'apps.startInstall': 'Confirmer l’installation',
  'apps.installing': 'Installation…',
  'apps.instanceName': 'Nom',
  'apps.instanceNamePlaceholder': 'Identifiant d’instance (lettres, chiffres et tirets)',
  'apps.multipleVersions': 'Plusieurs versions',
  'apps.unknownVersion': 'Version inconnue',
  'apps.version': 'Version',
  'apps.generatePassword': 'Générer',
  'apps.mounts': 'Chemins des données et de la configuration',
  'apps.requires': 'Dépendances : {items}',
  'apps.requiresMissing': 'Nécessite {items}. Installez et démarrez d’abord cette dépendance.',
  'apps.goInstallDep': 'Installer maintenant',
  'apps.conflicts': 'Incompatible avec {items}',
  'apps.conflictsInstalled': 'Supprimez d’abord les applications incompatibles : {items}.',
  'apps.serviceControl': 'Gestion du service',
  'apps.output': 'Journal de la tâche',
  'apps.back': 'Retour',
  'apps.remark': 'Remarque',
  'apps.scheduling': 'Priorité des ressources',
  'apps.cpuShares': 'Poids relatif du CPU',
  'apps.ioWeight': 'Poids des E/S disque',
  'apps.unlimitedHint': '0 pour aucune limite',
  'apps.weightHint': 'Entier de {min} à {max}, ou 0 pour le poids par défaut.',
  'apps.enginePortChange':
    'Modifier les ports ou l’adresse d’écoute du moteur affecte les sites existants. Déplacez d’abord les sites associés et vérifiez les règles du pare-feu.',
  'apps.useNewRecipe': 'Utiliser les nouveaux paramètres et le modèle du catalogue',
  'apps.useNewRecipeHint':
    'Changer d’option réinitialise le brouillon. L’enregistrement reconstruit le conteneur avec les nouveaux scripts de la même version et conserve la configuration précédente pour la restauration.',
  'apps.ignoredUpdates': 'Mises à jour ignorées',
  'apps.upgradable': 'Mise à jour disponible',
  'apps.clearStoreCache': 'Vider le cache du catalogue',
  'apps.cacheCleared': 'Cache des métadonnées et des icônes vidé',
  'apps.importStore': 'Importer un catalogue hors ligne',
  'apps.storeSettings.statusOffline': 'Import hors ligne terminé',
  'apps.suggestedPort':
    'Le port {port} est occupé. Le port libre {next} a été sélectionné automatiquement.',
  'apps.compareRecipe': 'Comparer le fichier Compose actuel au nouveau modèle',
  'apps.restoreReminders': 'Réactiver les rappels de mise à jour ({count})',
  'apps.importAutoSync':
    'La synchronisation automatique est activée. La prochaine synchronisation risque de remplacer le catalogue hors ligne. Pour le conserver, passez en mode manuel.',
  'apps.invalidArchive':
    'Choisissez une archive de catalogue .tar.gz ou .tgz non vide de 32 Mio maximum.',
  'apps.trustedDigest': 'SHA-256 de l’éditeur de confiance',
  'apps.digestMismatch': 'Le SHA-256 est invalide ou ne correspond pas au fichier choisi.',
  'apps.invalidWebUI':
    'Saisissez une URL HTTP ou HTTPS de 2048 octets maximum, sans identifiants ni espaces.',
  'apps.importRisk':
    'Importez uniquement des paquets de confiance. Les scripts s’exécutent en tant que root. Le catalogue actuel sera remplacé et une sauvegarde du répertoire précédent sera conservée.',
  'apps.advanced': 'Paramètres avancés',
  'apps.containerName': 'Nom du conteneur',
  'apps.containerNamePlaceholder': 'Nom de l’instance par défaut ({id}), modifiable',
  'apps.allowPort': 'Accès externe au port',
  'apps.allowPortHint':
    'Autoriser l’accès externe aux ports publiés. Désactivez cette option pour limiter l’écoute à 127.0.0.1.',
  'apps.specifyIP': 'IP de l’hôte à utiliser',
  'apps.specifyIPPlaceholder':
    'Adresse IP de l’hôte ou de l’interface à laquelle lier les ports. Laissez vide en cas de doute.',
  'apps.restartPolicy': 'Politique de redémarrage',
  'apps.restart.always': 'Toujours (always)',
  'apps.restart.unlessStopped': 'Sauf arrêt manuel (unless-stopped)',
  'apps.restart.onFailure': 'En cas d’échec (on-failure)',
  'apps.restart.no': 'Jamais (no)',
  'apps.cpuQuota': 'Limite CPU',
  'apps.cpuUnit': 'Cœurs',
  'apps.cpuLimitHint': '0 pour ne pas limiter. Maximum de l’hôte : {max} cœurs',
  'apps.memoryLimit': 'Limite de mémoire',
  'apps.memoryLimitHint': '0 pour ne pas limiter. Maximum de l’hôte : {max} {unit}',
  'apps.pullImage': 'Télécharger l’image',
  'apps.pullImageHint': 'Exécuter docker compose pull avant de démarrer le conteneur.',
  'apps.editCompose': 'Modifier le fichier Compose',
  'apps.editComposeHint':
    'Une modification du fichier Compose peut empêcher le déploiement. Vérifiez les différences avant d’enregistrer.',
  'apps.resetCompose': 'Réinitialiser le modèle',
  'apps.showDiff': 'Voir les différences',
  'apps.composeDiffTitle': 'Différences Docker Compose',
  'apps.catalogBusy': 'La boutique est occupée. Réessayez dans un instant.',
  'apps.releaseUnavailable':
    'Cette application ou version n’est plus disponible. Actualisez la liste des applications.',
  'apps.updates': 'Mises à jour des applications',
  'apps.updateChanged':
    'L’instance ou la version a changé. Actualisez la liste et refaites votre sélection.',
  'apps.submitUpdates': 'Mettre à jour la sélection ({count})',
  'apps.skipBackup': 'Aucun instantané de configuration ne sera enregistré.',
  'apps.updateAvailable': 'Mises à jour disponibles ({count})',
  'apps.selectUpdates': 'Sélectionner les instances éligibles',
  'apps.oneUpdatePerPackage': 'Une seule instance par application peut être mise à jour à la fois.',
  'apps.ignoredUpdate': 'Ignorée',
  'apps.showUpdate': 'Rétablir l’alerte',
  'apps.ignoreUpdate': 'Ignorer cette version',
  'apps.manualUpdate': 'Mettre à jour séparément',
  'apps.updateOptions': 'Options de mise à jour',
  'apps.updateSubmitted': 'Tâches envoyées ({count})',
  'apps.batchUpdateHint':
    'La nouvelle image est téléchargée et l’ancienne est conservée. Les instantanés de configuration excluent les données. Pour une sauvegarde hors ligne, mettez à jour séparément.',
  'apps.templateChanged':
    'Le modèle Compose a changé. Comparez les différences, puis gardez votre brouillon ou rétablissez le dernier modèle.',
  'apps.keepComposeDraft': 'Garder le brouillon',
  'apps.updateHistoryGone': 'Historique indisponible',
  'apps.composeUnavailable':
    'Le modèle Compose de cette version a changé ou est indisponible. Actualisez la page et réessayez.',
  'apps.composeEmpty': 'docker-compose.yml ne peut pas être vide',
  'apps.status.running': 'En cours',
  'apps.status.stopped': 'Arrêté',
  'apps.status.error': 'Erreur',
  'apps.openFolder': 'Ouvrir le dossier',
  'apps.openLogs': 'Voir les journaux',
  'apps.selection.manualHint':
    'Votre sélection est conservée. Modifiez-la ou effacez-la ci-dessous.',
  'apps.selection.sequence':
    'Les modifications sont appliquées une par une. Le traitement s’arrête à la première erreur et conserve les modifications effectuées.',
  'apps.seriesRebuild':
    'Chaque mise à jour, même corrective, nécessite de reconstruire le conteneur. Pour changer de version majeure ou mineure, créez un environnement distinct.',
  'apps.rebuildRelease':
    'L’image {version} sera téléchargée et le conteneur recréé. Un instantané de la configuration sera enregistré au préalable. Sauvegardez vos données séparément.',
  'apps.runtimePinned':
    'Cette instance utilise une image de restauration fixe. La reconstruction conserve cette image.',
  'apps.socket': 'Socket',
  'apps.terminalUnavailable': 'Démarrez le conteneur pour ouvrir un terminal',
  'apps.locateContainer': 'Afficher dans la liste des conteneurs',
  'apps.checkConfig': 'Vérifier la configuration',
  'apps.hideHome': 'Retirer du tableau de bord',
  'apps.openTerminal': 'Terminal du conteneur',
  'apps.openWebUI': 'Ouvrir l’URL',
  'apps.webUI': 'URL de l’interface web',
  'apps.webUICustom': 'Personnaliser',
  'apps.webUIPlaceholder': 'Ex. : example.com:4224 ou 192.168.1.10:4224',
  'apps.editParams': 'Modifier',
  'apps.saveAndRebuild': 'Enregistrer et reconstruire',
  'apps.resetComposeWarn':
    'L’enregistrement remplacera votre fichier Compose personnalisé par le modèle par défaut de la version installée et recréera le conteneur.',
  'apps.reconfigureWarn':
    'La modification des paramètres peut empêcher le démarrage de l’application. Faites une sauvegarde au préalable.',
  'apps.portRange': 'Saisissez un port entre 1 et 65 535.',
  'apps.portConflict': 'Choisissez un port hôte distinct pour chaque service.',
  'apps.hostPortBusy': 'Le port TCP {port} est déjà utilisé sur cet hôte.',
  'apps.usePort': 'Utiliser le port {port}',
  'apps.port': 'Port',
  'apps.installedAt': 'Installée',
  'apps.homepage': 'Site officiel',
  'apps.requirements': 'Prérequis',
  'apps.panelMismatch': 'Cette application nécessite une autre version du panneau.',
  'apps.platformMismatch': 'Aucune image de conteneur pour cette architecture.',
  'apps.architectures': 'Architectures',
  'apps.readme': 'Documentation',
  'apps.noReadme': 'Aucune documentation fournie.',
  'apps.tab.status': 'État',
  'apps.tab.tune': 'Optimisation',
  'apps.tab.config': 'Fichier de configuration',
  'apps.tab.tools': 'Opérations',
  'apps.tab.logs': 'Journaux',
  'apps.tab.readme': 'Documentation',
  'apps.refreshLogs': 'Actualiser les journaux',
  'apps.clearLogs': 'Vider le journal',
  'apps.upgradeTarget': 'Version cible',
  'apps.upgradeBackup': 'Sauvegarder la configuration avant la mise à niveau',
  'apps.upgradeWarn': 'Le service redémarrera brièvement pendant la mise à niveau.',
  'apps.confirmUpgrade': 'Confirmer la mise à niveau',
  'apps.uninstallForce': 'Forcer la désinstallation',
  'apps.uninstallForceHint':
    'Ignorer les erreurs d’arrêt ou de nettoyage du conteneur et forcer la suppression.',
  'apps.uninstallDeleteImage': 'Supprimer l’image Docker',
  'apps.uninstallDeleteImageHint': 'Supprimer aussi l’image locale du conteneur.',
  'apps.uninstallDeleteData': 'Supprimer le dossier des données persistantes',
  'apps.uninstallDeleteDataHint':
    'Désactivé par défaut pour protéger les données. Supprime définitivement {dir} !',
  'apps.uninstallRefsWarn':
    'Supprimez ces liens ou suspendez les sauvegardes indiquées avant la désinstallation.',
  'apps.pauseBackupHint':
    'Les sauvegardes automatiques seront suspendues même si vous annulez la désinstallation. Vous pourrez les réactiver dans les tâches planifiées.',
  'apps.backupPaused': 'La sauvegarde planifiée « {name} » est suspendue',
  'apps.confirmUninstall': 'Confirmer la désinstallation',
  'apps.taskLogTitle': 'Journal d’exécution de la tâche',
  'apps.runInBackground': 'Exécuter en arrière-plan',
  'apps.emptyInstalled':
    'Aucune application installée. Choisissez une application dans la boutique.',
  'apps.workbench.readOnlyConfig':
    'Lecture seule. Vérifiez que l’instance et ses fichiers de configuration existent sur un hôte Linux de production.',
  'apps.workbench.configWarning':
    'Vous modifiez le fichier de configuration principal. Vérifiez sa syntaxe avant l’enregistrement, puis rechargez ou redémarrez le service si nécessaire.',
  'apps.workbench.configChecked':
    'Le conteneur en cours d’exécution vérifie la configuration à l’enregistrement. En cas d’échec, les fichiers sont restaurés. Un redémarrage peut être nécessaire.',
  'apps.workbench.reloadConfig': 'Recharger',
  'apps.workbench.saveBoth': 'Enregistrer les deux fichiers',
  'apps.workbench.savedStopped':
    'Enregistré. Le conteneur est arrêté. Vérification au prochain démarrage.',
  'apps.workbench.settingSource': 'Enregistré dans',
  'apps.workbench.overrides':
    'Ces fichiers remplacent certains paramètres. Modifiez-les dans Optimisation.',
  'apps.workbench.sourceChanged':
    'Un paramètre provient désormais d’un autre fichier. Rechargez la configuration et modifiez-le à nouveau.',
  'apps.workbench.saveConfig': 'Enregistrer la configuration',
  'apps.workbench.saveTune': 'Enregistrer les réglages',
  'apps.workbench.generatePreset': 'Générer les réglages recommandés',
  'apps.workbench.presetApplied':
    'Réglages générés pour {cpu} cœurs et {mem} Mo de mémoire. Vérifiez-les puis enregistrez.',
  'apps.workbench.scenario': 'Profil de charge',
  'apps.workbench.fileLog': 'Journal de l’application',
  'apps.composeNameHint':
    'Commencez par une minuscule ou un chiffre. Utilisez des minuscules, des chiffres, des tirets et des traits de soulignement.',
  'apps.workbench.runtimeLog': 'Journal d’exécution',
  'apps.storeSettings.repoTitle': 'Dépôt et synchronisation',
  'apps.storeSettings.repoDescription':
    'Définir la source, la branche et la fréquence de synchronisation du catalogue.',
  'apps.storeSettings.repoUrl': 'URL du dépôt Git',
  'apps.storeSettings.repoUrlPlaceholder': 'https://github.com/armilore/appstore.git',
  'apps.storeSettings.repoBranch': 'Branche',
  'apps.storeSettings.catalogPath': 'Dossier du catalogue actif',
  'apps.storeSettings.saveRepo': 'Enregistrer le dépôt',
  'apps.storeSettings.saveAndSync': 'Enregistrer et synchroniser',
  'apps.storeSettings.syncNow': 'Synchroniser depuis le dépôt',
  'apps.storeSettings.lastSync': 'Dernière synchronisation',
  'apps.storeSettings.nextAutoSync': 'Prochaine synchronisation automatique',
  'apps.storeSettings.neverSynced': 'Jamais synchronisé',
  'apps.storeSettings.autoSyncLabel': 'Fréquence de synchronisation',
  'apps.storeSettings.autoSyncManual': 'Manuelle uniquement (réseau isolé)',
  'apps.storeSettings.autoSyncHours': 'Toutes les {hours} heures',
  'apps.storeSettings.autoSyncHoursRecommended': 'Toutes les {hours} heures (recommandé)',
  'apps.storeSettings.saved': 'Paramètres de la boutique enregistrés.',
  'apps.storeSettings.statusIdle': 'Prêt',
  'apps.storeSettings.statusSyncing': 'Synchronisation…',
  'apps.storeSettings.statusLocal': 'Catalogue local actualisé',
  'apps.storeSettings.statusSuccess': 'Synchronisé',
  'apps.storeSettings.statusDegraded': 'Nouvelle tentative différée',
  'apps.storeSettings.statusPaused': 'Synchronisation automatique suspendue',
  'apps.storeSettings.statusFailed': 'Échec',
  'apps.status.busy': 'Tâche en cours',
  'apps.status.installed': 'Installée',
  'apps.status.starting': 'Démarrage',
  'apps.status.paused': 'En pause',
  'apps.status.absent': 'Instance introuvable',
  'apps.status.offlineReadOnly': 'Exécuteur indisponible',
  'apps.status.checked': 'Dernière vérification : {time}',
  'apps.status.unknown': 'En attente de vérification',
  'apps.status.offlineManaged': 'Gérée hors ligne',
  'apps.storeSettings.install': 'Installation par défaut',
  'apps.storeSettings.upgrade': 'Mise à niveau par défaut',
  'apps.storeSettings.uninstall': 'Désinstallation par défaut',
  'apps.storeSettings.installAllowPort': 'Activer l’accès externe aux ports par défaut',
  'apps.storeSettings.installAllowPortDesc':
    'Autorise par défaut l’accès externe aux ports des nouvelles installations. Sinon, le manifeste de chaque application définit la valeur initiale.',
  'apps.storeSettings.upgradeBackup': 'Sauvegarder la configuration avant les mises à niveau',
  'apps.storeSettings.upgradeDeleteImage':
    'Supprimer l’ancienne image Docker après les mises à niveau',
  'apps.storeSettings.uninstallDeleteImage':
    'Supprimer par défaut l’image Docker à la désinstallation',
  'apps.storeSettings.uninstallDeleteImageDesc':
    'Nettoyer les images de conteneurs inutilisées à la désinstallation.',
} satisfies Messages<typeof source>;
