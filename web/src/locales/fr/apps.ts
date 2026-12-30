import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.runtimeOptions': 'Gérer les versions',
  'apps.runtimeChanged':
    'Impossible d’identifier une installation unique. Actualisez la liste des applications installées.',
  'apps.rebuildScope':
    'La reconstruction remplacera cette version et interrompra le service. Changer la version des sites conservera cette installation.',
  'apps.chooseRuntime': 'Choisir une version cible',
  'apps.noRuntime': 'Aucune autre version disponible. Synchronisez d’abord le catalogue.',
  'apps.switchScope':
    'Sites utilisant cette version : {count}. Choisissez une autre version pour comparer les extensions et sélectionner les sites.',
  'apps.runtimeStopped':
    'Le socket FPM cible est indisponible. Démarrez cette version et actualisez la liste.',
  'apps.moduleReportEmpty': 'Aucune extension chargée signalée.',
  'apps.moduleReportFailed': 'Impossible de vérifier les extensions.',
  'apps.missingModules': 'Extensions absentes sur la cible : {modules}',
  'apps.modulesMatch': 'Les {count} extensions chargées sont présentes sur la cible.',
  'apps.reviewModules':
    'J’ai vérifié les besoins des sites et je comprends que l’absence d’extensions peut entraîner des dysfonctionnements.',
  'apps.parallelInstall':
    'Installation en parallèle de la version actuelle. Les options de compilation et extensions compatibles sont présélectionnées. Chaque version garde ses fichiers de configuration. Revenez ici pour vérifier les sites et changer leur version.',
  'apps.noBoundSites': 'Aucun site n’utilise cette version.',
  'apps.confirmSwitch':
    'Faire passer {count} sites de {from} à {to}. Chaque site sera validé et rechargé séparément. Les deux versions resteront disponibles pour permettre un retour en arrière.',
  'apps.templates': 'Modèles',
  'apps.templateScope':
    'Partagez ces choix entre les versions de {app} sur cet hôte. L’application d’un modèle modifie uniquement la sélection.',
  'apps.saveChoices': 'Enregistrer comme nouveau modèle',
  'apps.chooseFirst': 'Sélectionnez des éléments avant d’enregistrer un modèle.',
  'apps.useCurrentChoices': 'Remplacer le contenu par la sélection actuelle',
  'apps.templateConflict':
    'Vérifiez la liste actualisée. Le modèle a changé, le nom est déjà pris ou la limite de 64 modèles est atteinte.',
  'apps.templateUnavailable': 'Certains choix sont indisponibles dans cette liste.',
  'apps.applySelection': 'Appliquer',
  'apps.deleteTemplateHint': 'Les applications et modules installés ne seront pas modifiés.',
  'apps.allModules': 'Toutes les extensions',
  'apps.skippedExtensions': 'Versions actuelles conservées pour {count} extensions chargées.',
  'apps.addBuildModules': 'Modules à ajouter : {items}',
  'apps.removeBuildModules':
    'Retirer {items} de cette compilation peut empêcher les services dépendants de démarrer.',
  'apps.buildModulesChanged':
    'Les modules de compilation ont changé. Actualisez l’instance et vérifiez votre sélection.',
  'apps.checkExtension': 'Vérifiez la compatibilité avec {version} avant l’installation.',
  'apps.notPreselected': 'Vérifiez manuellement ces extensions laissées de côté : {items}',
  'apps.installMissing': 'Installer les extensions manquantes pour {version}',
  'apps.extensionScope':
    'Seule la version {version} sera modifiée. Les extensions seront ensuite vérifiées à nouveau. Les sites conserveront leur version actuelle.',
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
  'apps.editPackages': 'Modifier les paquets et les versions',
  'apps.packageHelp': 'Séparez les noms de paquets par des virgules.',
  'apps.fixedModules':
    'L’installation rapide utilise les modules standard. Choisissez la compilation depuis les sources pour les personnaliser.',
  'apps.recommended': 'Recommandé',
  'apps.versionInUse':
    'Cette version est installée. Choisissez-en une autre ou reconstruisez-la depuis l’onglet Installées.',
  'apps.trySource': 'Compiler les sources si aucun paquet n’est disponible',
  'apps.quickHelp': 'Télécharger un paquet adapté au système et à la version.',
  'apps.compileHelp': 'Compiler sur ce serveur. L’opération prend plus de temps.',
  'apps.deploy.prebuilt': 'Installation rapide',
  'apps.deploy.source': 'Compiler les sources',
  'apps.all': 'Toutes',
  'apps.installed': 'Installées',
  'apps.nativeTab': 'Applications natives et environnements',
  'apps.containerTab': 'Applications Docker',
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
  'apps.singleInstanceInstalledHint':
    'Cette application à instance unique est déjà installée. Gérez-la dans l’onglet Installées.',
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
  'apps.refresh': 'Actualiser',
  'apps.syncStore': 'Synchroniser le catalogue',
  'apps.syncLocal': 'Relancer l’analyse locale',
  'apps.syncTaskTitle': 'Synchroniser le catalogue d’applications',
  'apps.searchPlaceholder': 'Rechercher des applications…',
  'apps.actionRun': 'Exécuter',
  'apps.actionRunning': 'Exécution…',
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
  'apps.deploy.standalone': 'Native',
  'apps.deploy.container': 'Conteneur',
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
  'apps.conflicts':
    'Conflit entre applications natives : {items}. Les conteneurs Docker peuvent coexister.',
  'apps.conflictsInstalled':
    'L’application native {items} est déjà installée et utilise les mêmes chemins ou ports. Désinstallez-la ou déployez un conteneur Docker sur un autre port pour utiliser les deux.',
  'apps.switchToContainer': 'Utiliser un conteneur Docker',
  'apps.serviceControl': 'Gestion du service',
  'apps.output': 'Journal de la tâche',
  'apps.back': 'Retour',
  'apps.advanced': 'Paramètres avancés',
  'apps.containerName': 'Nom du conteneur',
  'apps.containerNamePlaceholder': 'Facultatif. Généré automatiquement si vide (armilore-{id})',
  'apps.allowPort': 'Accès externe au port',
  'apps.allowPortHint':
    'Exposez le port à l’extérieur. Désactivez cette option pour écouter uniquement sur 127.0.0.1, ce qui est recommandé derrière Nginx.',
  'apps.specifyIP': 'Adresse IP d’écoute',
  'apps.specifyIPPlaceholder':
    'Laissez vide pour utiliser 0.0.0.0 ou saisissez l’IP d’une interface de l’hôte',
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
  'apps.editComposeHint': 'Personnalisez directement docker-compose.yml avant le déploiement.',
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
    'Les options de compilation sont conservées. Les conteneurs téléchargent la nouvelle image et gardent l’ancienne. Les instantanés de configuration excluent les données. Pour une sauvegarde hors ligne, procédez séparément.',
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
  'apps.openTerminal': 'Terminal',
  'apps.openWebUI': 'Ouvrir l’URL',
  'apps.webUI': 'URL de l’interface web',
  'apps.webUICustom': 'Personnaliser',
  'apps.webUIPlaceholder': 'Ex. : example.com:4224 ou 192.168.1.10:4224',
  'apps.editParams': 'Modifier',
  'apps.saveAndRebuild': 'Enregistrer et reconstruire',
  'apps.resetComposeWarn':
    'L’enregistrement remplacera votre fichier Compose personnalisé par le modèle par défaut de la version installée et recréera le conteneur.',
  'apps.reconfigureWarn':
    'L’enregistrement des paramètres reconstruira et redémarrera l’application.',
  'apps.portRange': 'Saisissez un port entre 1 et 65 535.',
  'apps.portConflict': 'Choisissez un port hôte distinct pour chaque service.',
  'apps.port': 'Port',
  'apps.installedAt': 'Installée',
  'apps.homepage': 'Site officiel',
  'apps.requirements': 'Prérequis',
  'apps.panelMismatch': 'Cette application nécessite une autre version du panneau.',
  'apps.platformMismatch':
    'Aucun paquet ne correspond à cette version du système et à cette architecture.',
  'apps.architectures': 'Architectures',
  'apps.readme': 'Documentation',
  'apps.noReadme': 'Aucune documentation fournie.',
  'apps.tab.status': 'État',
  'apps.tab.tune': 'Optimisation',
  'apps.tab.config': 'Fichier de configuration',
  'apps.tab.extensions': 'Extensions',
  'apps.recipe': 'Scripts de gestion',
  'apps.recipeCheck': 'Vérifier le catalogue local',
  'apps.recipeOriginal': 'Rétablir les scripts d’origine',
  'apps.recipeUpdate': 'Mettre à jour les scripts',
  'apps.recipeHint':
    'Les prochaines actions pourront exécuter des scripts du catalogue local avec des droits d’administration. Vérifiez que la source est fiable. La version du logiciel et les services actifs seront conservés.',
  'apps.recipeRevertHint':
    'Les prochaines actions utiliseront les scripts enregistrés à l’installation ou à la dernière mise à niveau. Le logiciel et les données resteront inchangés.',
  'apps.recipeSaved': 'Scripts de gestion remplacés',
  'apps.recipeUnavailable': 'Aucune recette compatible avec cette version dans le catalogue',
  'apps.recipeCurrent': 'Identique au catalogue local',
  'apps.recipeAvailable': 'Mise à jour compatible disponible',
  'apps.recipeStoreOriginal': 'La boutique locale contient les scripts d’origine',
  'apps.recipeMissing': 'Ce paquet est absent de la boutique locale',
  'apps.recipeUnreadable': 'Recette locale illisible. Synchronisez la boutique et réessayez.',
  'apps.recipeDamaged':
    'La vérification des scripts actifs a échoué. La comparaison des fichiers est indisponible. Les scripts d’origine sont vérifiés et peuvent être restaurés.',
  'apps.recipeLost':
    'Recette d’origine indisponible. Restaurez une sauvegarde conforme à l’installation.',
  'apps.recipeRepairable':
    'Recette d’origine manquante. Une copie locale identique est disponible.',
  'apps.recipeRepair': 'Récupérer la recette d’origine',
  'apps.recipeRepairHint':
    'Seule la copie manquante sera restaurée. Son empreinte SHA-256 doit correspondre à celle de l’installation. Les scripts sélectionnés et le service actif restent inchangés.',
  'apps.recipeRepaired': 'Recette d’origine récupérée',
  'apps.recipeFiles': 'Fichiers modifiés',
  'apps.recipeAdded': 'Ajoutés',
  'apps.recipeModified': 'Modifiés',
  'apps.recipeRemoved': 'Supprimés',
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
  'apps.uninstallConfirmLabel': 'Saisissez « {name} » pour confirmer la désinstallation',
  'apps.autoFill': 'Remplir automatiquement',
  'apps.confirmUninstall': 'Confirmer la désinstallation',
  'apps.taskLogTitle': 'Journal d’exécution de la tâche',
  'apps.runInBackground': 'Exécuter en arrière-plan',
  'apps.taskRunning': 'Tâche en cours…',
  'apps.emptyInstalled':
    'Aucune application installée. Parcourez les applications natives et environnements ou les applications Docker.',
  'apps.native.processCount': 'Processus',
  'apps.native.readOnlyConfig':
    'Lecture seule. Vérifiez que l’instance et ses fichiers de configuration existent sur un hôte Linux de production.',
  'apps.native.configWarning':
    'Vous modifiez le fichier de configuration principal. Vérifiez sa syntaxe avant l’enregistrement, puis rechargez ou redémarrez le service si nécessaire.',
  'apps.native.configChecked':
    'L’enregistrement vérifie la configuration et restaure les fichiers d’origine en cas d’échec.',
  'apps.native.reloadConfig': 'Recharger',
  'apps.native.saveBoth': 'Enregistrer les deux fichiers',
  'apps.native.savedStopped':
    'Configuration vérifiée et enregistrée. Le service est arrêté. Les modifications prendront effet au prochain démarrage.',
  'apps.native.settingSource': 'Enregistré dans',
  'apps.native.recipeChanged':
    'La recette de gestion a changé pendant la modification. Chargez la configuration à jour et vérifiez les paramètres.',
  'apps.native.overrides':
    'Ces fichiers remplacent certains paramètres. Modifiez-les dans Optimisation.',
  'apps.native.sourceChanged':
    'Un paramètre provient désormais d’un autre fichier. Rechargez la configuration et modifiez-le à nouveau.',
  'apps.native.saveConfig': 'Enregistrer la configuration',
  'apps.native.saveTune': 'Enregistrer les réglages',
  'apps.native.generatePreset': 'Générer les réglages recommandés',
  'apps.native.presetApplied':
    'Réglages générés pour {cpu} cœurs et {mem} Mo de mémoire. Vérifiez-les puis enregistrez.',
  'apps.native.scenario': 'Profil de charge',
  'apps.native.extSearch': 'Rechercher une extension par nom ou description…',
  'apps.native.extCore': 'Module intégré',
  'apps.native.extInstalled': 'Installées',
  'apps.native.extNotInstalled': 'Disponibles',
  'apps.native.extInstall': 'Installer',
  'apps.native.extRemove': 'Supprimer',
  'apps.native.fileLog': 'Journal de l’application',
  'apps.composeNameHint':
    'Commencez par une minuscule ou un chiffre. Utilisez des minuscules, des chiffres, des tirets et des traits de soulignement.',
  'apps.native.runtimeLog': 'Journal d’exécution',
  'apps.storeSettings.title': 'Paramètres du catalogue',
  'apps.storeSettings.desc':
    'Configurez le dépôt GitHub ou Git du catalogue et les options par défaut d’installation, de mise à niveau et de désinstallation.',
  'apps.storeSettings.repoTitle': 'Dépôt et synchronisation',
  'apps.storeSettings.repoDesc':
    'Récupérez les derniers modèles depuis GitHub ou un miroir Git personnalisé en conservant les modifications locales.',
  'apps.storeSettings.repoUrl': 'URL du dépôt Git',
  'apps.storeSettings.repoUrlPlaceholder': 'https://github.com/rowanchen-com/armilore-appstore.git',
  'apps.storeSettings.repoBranch': 'Branche',
  'apps.storeSettings.catalogPath': 'Dossier du catalogue actif',
  'apps.storeSettings.saveRepo': 'Enregistrer le dépôt',
  'apps.storeSettings.syncNow': 'Synchroniser depuis le dépôt',
  'apps.storeSettings.lastSync': 'Dernière synchronisation',
  'apps.storeSettings.nextAutoSync': 'Prochaine synchronisation automatique',
  'apps.storeSettings.neverSynced': 'Jamais synchronisé',
  'apps.storeSettings.autoSyncLabel': 'Fréquence de synchronisation',
  'apps.storeSettings.autoSyncManual': 'Manuelle uniquement (réseau isolé)',
  'apps.storeSettings.autoSyncHours': 'Toutes les {hours} heures',
  'apps.storeSettings.autoSyncHoursRecommended': 'Toutes les {hours} heures (recommandé)',
  'apps.storeSettings.autoSyncHint':
    'L’index en mémoire est actualisé uniquement si le dépôt distant a changé. En cas d’indisponibilité, le délai entre les tentatives augmente de façon exponentielle. Après 3 échecs, la synchronisation se suspend. Le catalogue local reste disponible. Une synchronisation manuelle réinitialise le délai.',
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
    'Laissez cette option désactivée pour écouter uniquement sur 127.0.0.1 derrière un proxy inverse Nginx.',
  'apps.storeSettings.upgradeBackup': 'Sauvegarder la configuration avant les mises à niveau',
  'apps.storeSettings.upgradeDeleteImage':
    'Supprimer l’ancienne image Docker après les mises à niveau',
  'apps.storeSettings.uninstallDeleteImage':
    'Supprimer par défaut l’image Docker à la désinstallation',
  'apps.storeSettings.uninstallDeleteImageDesc':
    'Nettoyer les images de conteneurs inutilisées à la désinstallation.',
} satisfies Messages<typeof source>;
