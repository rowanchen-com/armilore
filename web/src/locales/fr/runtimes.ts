import type { Messages } from '../types';
import type source from '../zh-CN/runtimes';

export default {
  'sql.searchConnections': 'Nom, moteur, hôte ou utilisateur',
  'sql.invalidConnectionName':
    'Saisissez un nom de 128 octets maximum, sans barres obliques. Évitez . et ..',
  'sql.invalidHost': 'Indiquez un hôte ou une adresse IP. Renseignez le port séparément.',
  'sql.invalidUsername': 'Saisissez un nom d’utilisateur valide de 128 octets maximum.',
  'sql.local': 'Bases de données locales',
  'sql.objects': 'Bases de données',
  'sql.accounts': 'Comptes',
  'sql.archives': 'Sauvegardes des bases',
  'sql.encoding': 'Encodage',
  'sql.collation': 'Classement',
  'sql.owner': 'Propriétaire',
  'sql.access': 'Accès',
  'sql.expiry': 'Valide jusqu’au',
  'sql.tables': 'Tables',
  'sql.create': 'Créer une base',
  'sql.user': 'Créer un compte',
  'sql.grant': 'Accorder',
  'sql.revoke': 'Révoquer',
  'sql.password': 'Changer le mot de passe',
  'sql.dump': 'Sauvegarder',
  'sql.restore': 'Restaurer la base',
  'sql.exists': 'Ce nom de base de données est déjà utilisé. Choisissez-en un autre.',
  'sql.drop': 'Sauvegarder et supprimer',
  'sql.database': 'Nom de la base',
  'sql.emptyTarget':
    'Choisissez une base existante vide. Restaurez uniquement des sauvegardes de confiance.',
  'sql.dropHint':
    'Une sauvegarde sera créée avant la suppression de la base. Les services qui l’utilisent seront interrompus.',
  'sql.noInstance': 'Aucune instance SQL locale',
  'sql.linuxOnly':
    'L’inventaire des bases SQL locales, les comptes et les sauvegardes nécessitent un hôte Linux. Ces fonctions sont activées automatiquement sous Linux.',
  'sql.passwordRule': 'De 12 à 100 caractères parmi les lettres, chiffres et symboles _!@%+=.:-',
  'sql.nameRule':
    'Commencez par une lettre minuscule. Utilisez des minuscules, des chiffres et des traits de soulignement.',
  'sql.editProfile': 'Modifier la connexion',
  'sql.keepPassword':
    'Laissez ce champ vide pour conserver le mot de passe. Si la destination change, saisissez-le à nouveau.',
  'sql.clear': 'Effacer le mot de passe enregistré',
  'sql.profileOnly':
    'Le test envoie une requête en lecture seule ou un PING avec ces identifiants. L’enregistrement modifie uniquement le profil du panneau.',
  'sql.testConnection': 'Tester la connexion',
  'sql.reachable': 'Vérifiée',
  'sql.unreachable': 'Échec de la vérification',
  'sql.testSuccess': 'Connexion vérifiée ({ms} ms)',
  'sql.testFailed': 'Échec de la connexion : {error}',
  'sql.timeout': 'La tâche est peut-être encore en cours. Vérifiez son état dans Tâches.',
  'sql.selectTarget': 'Sélectionnez une base',
  'sql.syncHost': 'Synchroniser depuis l’hôte',
  'sql.localHost': 'Local uniquement',
  'sql.sourceIp': 'IP spécifique',
  'sql.source': 'Instance de base de données',
  'sql.unmanaged': 'Ce nom ne respecte pas le format pris en charge. Il est en lecture seule.',
  'runtime.dbProfiles': 'Bases distantes',
  'runtime.addConnection': 'Ajouter une connexion',
  'runtime.engine': 'Moteur',
  'runtime.address': 'Adresse',
  'runtime.username': 'Nom d’utilisateur',
  'runtime.password': 'Mot de passe',
  'runtime.addRemoteDb': 'Ajouter une base distante',
  'runtime.connectionName': 'Nom de la connexion',
  'runtime.deleteProfileTitle': 'Supprimer la connexion {name} ?',
  'runtime.deleteProfileDesc':
    'Seule la connexion enregistrée sera supprimée. La base de données restera intacte.',
  'project.checking': 'Enregistrement du projet…',
  'project.create': 'Nouveau projet',
  'project.destination': 'Publier sur',
  'project.dynamic': 'Utilisateur dynamique',
  'project.empty': 'Ajoutez un service HTTP local pour vérifier son état et y associer un domaine.',
  'project.endpoint': 'Adresse et sites',
  'project.endpointHint':
    'L’application doit écouter sur cette adresse. Au démarrage, le chemin de contrôle doit renvoyer un code HTTP 2xx.',
  'project.portBusy': 'Ce port est déjà utilisé. Choisissez un port local libre.',
  'project.executable':
    'Le programme est introuvable ou n’est pas un fichier ordinaire. Vérifiez son chemin absolu.',
  'project.permission': 'Le fichier n’est pas exécutable. Vérifiez les droits d’exécution.',
  'project.separateDir': 'Utilisez deux répertoires distincts, sans les imbriquer.',
  'project.oldCommand': 'La commande de démarrage pointe encore vers la version précédente.',
  'project.invalidUser':
    'Choisissez un utilisateur existant autre que root ou laissez ce champ vide.',
  'project.health': 'Vérifier l’état',
  'project.impact': 'Les requêtes vers ces sites seront interrompues.',
  'project.linked':
    'Modifiez la cible du proxy ou retirez les sites associés avant de changer le port ou de supprimer le projet.',
  'project.path': 'Chemin de contrôle',
  'project.port': 'Port local',
  'project.publish': 'Publier le site',
  'project.return': 'Revenir à ce projet',
  'project.switch': 'Changer de projet',
  'project.detach':
    'Une configuration manuelle ou un changement de cible dissocie le site de {name}. Le projet continue de fonctionner.',
  'project.switchHint':
    'Seule la cible principale change. Les certificats et les autres règles sont conservés. L’ancien projet reste actif pour permettre un retour.',
  'project.userHint':
    'Laissez vide pour créer un utilisateur dynamique dédié ou indiquez un utilisateur existant autre que root. Stockez les données persistantes dans STATE_DIRECTORY.',
  'project.prepare': 'Préparer une version',
  'project.prepareHint':
    'Choisissez un répertoire distinct et un port libre. La version aura son propre répertoire de données. Les sites resteront sur le projet actuel jusqu’au changement.',
  'project.from': 'Issu de {name}',
  'project.nameTaken': 'Ce nom de service est déjà utilisé.',
  'project.portTaken': 'Ce port est réservé à {name}.',
  'project.restoreTo': 'Revenir à {name}',
  'project.startPrevious': 'Démarrez d’abord le projet précédent.',
  'project.local': 'Dossier local',
  'project.inspect': 'Voir le commit',
  'project.repoFolder': 'Dossier du dépôt',
  'project.repoRoot': 'Racine du dépôt',
  'project.invalidFolder': 'Utilisez un chemin relatif, par exemple services/api.',
  'project.missingFolder': 'Ce dossier est absent du commit sélectionné.',
  'project.gitLinks':
    'Ce dossier contient des liens symboliques ou des sous-modules. Utilisez un répertoire local préparé.',
  'project.gitHint':
    'Utilisez un dépôt HTTPS public prêt à démarrer. Seul le commit choisi est récupéré, sans installation de dépendances ni compilation. Pour les sous-modules ou les liens symboliques, utilisez un dossier local.',
  'project.keepFiles':
    'Le service du projet sera supprimé. Le code et les données seront conservés. Dossier de travail : {path}.',
  'project.fetch': 'Récupération du commit Git',
  'project.stage': 'Préparation du répertoire distinct',
  'project.ready': 'Projet prêt. Le routage des sites reste inchangé.',
  'project.gitChanged': 'La branche a changé. Vérifiez à nouveau le commit.',
  'project.gitMissing': 'Installez Git sur le serveur ou utilisez un dossier local.',
  'project.gitReadFailed':
    'Branche inaccessible. Vérifiez l’URL HTTPS publique, la branche et l’accès au réseau.',
  'project.gitExists':
    'Ce dossier existe déjà. Choisissez un autre nom ou utilisez le dossier local existant.',
  'runtime.projectHosting': 'Hébergement de projets',
} satisfies Messages<typeof source>;
