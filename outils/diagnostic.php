<?php
/* =============================================================================
   OUTILS/DIAGNOSTIC.PHP — EDUQUEST v3.3.0 — Diagnostic CLI PHP / MySQL
   -----------------------------------------------------------------------------
   À lancer en SSH ou terminal local, depuis la racine du projet :
       php outils/diagnostic.php
   Exécution restreinte au mode CLI (`PHP_SAPI === 'cli'`, 404 depuis le web).
   Vérifie : version PHP + extensions, fichiers de configuration, connexion PDO,
   présence des 32 tables SQL-first canoniques, dossier storage/logs et compte admin.
   Le mot de passe MySQL n'est jamais affiché en clair.
   ============================================================================= */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__);
$ok = true;

/** Affiche une ligne de résultat formatée `[OK]` ou `[ERREUR]` avec conseil optionnel. */
function ligne(bool $good, string $label, string $detail = ''): void
{
    echo ($good ? "  [OK]     " : "  [ERREUR] ") . $label . (!$good && $detail !== '' ? "\n           → " . $detail : '') . "\n";
}

echo "\n=== EDUQUEST — diagnostic de la base de données ===\n\n";

/* 1. PHP */
echo "1. PHP\n";
ligne(version_compare(PHP_VERSION, '8.1.0', '>='), 'Version PHP ' . PHP_VERSION, 'PHP 8.1 minimum requis');
ligne(extension_loaded('pdo_mysql'), 'Extension pdo_mysql', 'Extension absente : activez pdo_mysql');
ligne(extension_loaded('mbstring'), 'Extension mbstring', 'Extension absente : activez mbstring');

/* 2. Fichiers de configuration */
echo "\n2. Configuration\n";
$json = $root . '/includes/config.local.json';
$php = $root . '/includes/config.local.php';
if (is_file($json)) {
    $decoded = json_decode((string)file_get_contents($json), true);
    ligne(is_array($decoded), 'includes/config.local.json présent', 'Fichier illisible (JSON invalide)');
    if (!is_array($decoded)) {
        $ok = false;
    }
} else {
    ligne(
        false,
        'includes/config.local.json absent',
        "Il est créé par le workflow GitHub : vérifiez que .github/workflows/deploy.yml (version du repo) est bien celui qui tourne,\n"
            . "             que les secrets DB_HOST, DB_NAME, DB_USER, DB_PASSWORD existent, et lisez le log du dernier déploiement (onglet Actions)."
    );
}
if (is_file($php)) {
    ligne(true, 'includes/config.local.php présent (prioritaire sur le .json)');
}

$cfg = require $root . '/includes/config.php';
echo "\n   Valeurs utilisées :\n";
echo "     hôte         : " . $cfg['host'] . "\n";
echo "     port         : " . $cfg['port'] . "\n";
echo "     base         : " . $cfg['database'] . "\n";
echo "     utilisateur  : " . $cfg['username'] . "\n";
echo "     mot de passe : " . ($cfg['password'] === '' ? '(vide)' : '(défini, masqué)') . "\n";
if ($cfg['host'] === '127.0.0.1' && $cfg['username'] === 'root') {
    ligne(false, 'Ce sont les valeurs par défaut (XAMPP)', 'Aucune configuration AlwaysData n\'a été chargée (voir ci-dessus).');
    $ok = false;
}

/* 3. Connexion */
echo "\n3. Connexion MySQL\n";
$pdo = null;
try {
    $pdo = new PDO(
        'mysql:host=' . $cfg['host'] . ';port=' . (int)$cfg['port'] . ';dbname=' . $cfg['database'] . ';charset=utf8mb4',
        $cfg['username'],
        $cfg['password'],
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]
    );
    ligne(true, 'Connexion réussie (MySQL ' . $pdo->getAttribute(PDO::ATTR_SERVER_VERSION) . ')');
} catch (Throwable $e) {
    $ok = false;
    $msg = $e->getMessage();
    $aide = 'Erreur inconnue';
    if (stripos($msg, 'could not find driver') !== false) {
        $aide = 'Extension pdo_mysql manquante.';
    } elseif (strpos($msg, '[2002]') !== false || strpos($msg, '[2005]') !== false) {
        $aide = 'Hôte introuvable ou injoignable : vérifiez DB_HOST (ex. mysql-moncompte.alwaysdata.net).';
    } elseif (strpos($msg, '[1045]') !== false) {
        $aide = 'Accès refusé : DB_USER ou DB_PASSWORD incorrect.';
    } elseif (strpos($msg, '[1044]') !== false || strpos($msg, '[1049]') !== false) {
        $aide = 'Base inconnue ou non autorisée : vérifiez DB_NAME (ex. moncompte_eduquest) et les droits de l\'utilisateur.';
    }
    ligne(false, 'Connexion impossible', $aide . "\n           → Message MySQL : " . $msg);
}

/* 4. Tables */
if ($pdo) {
    echo "\n4. Tables\n";
    $present = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
    $site = [
        'joueurs',
        'parametres',
        'progression',
        'quetes_journalieres',
        'inventaire',
        'donnees_joueur',
        'configuration_globale',
        'configuration_site',
        'configuration_ia',
        'niveaux_config',
        'filieres_config',
        'matieres_config',
        'medias',
        'questions_bank',
        'succes_config',
        'regles_jeu_config',
        'logs_connexion',
        'logs_audit',
        'kv_counters',
        'signalements_questions',
        'classes_groupes',
        'classes_membres',
        'classes_invitations',
        'sessions_appareils',
        'csp_rapports',
        'questions_historique',
        'notes_enseignant',
        'devoirs_missions',
        'devoirs_suivi',
        'messages_prof',
        'messages_prof_lus',
        'evenements_config',
    ];
    $missingSite = array_diff($site, $present);
    ligne(
        !$missingSite,
        'Tables SQL-first du site (' . (count($site) - count($missingSite)) . '/' . count($site) . ')',
        'Manquantes : ' . implode(', ', $missingSite) . ' → lancez `php outils/migrate.php` ou importez sql/schema.sql'
    );
    ligne(is_file($root . '/sql/schema.sql'), 'Schéma canonique sql/schema.sql présent', 'Fichier sql/schema.sql manquant');
    ligne(is_dir($root . '/storage/logs') && is_writable($root . '/storage/logs'), 'Répertoire storage/logs accessible en écriture', 'Créez storage/logs avec droits d\'écriture PHP');
    if ($missingSite) {
        $ok = false;
    }
    // Tables présentes en base mais inconnues du schéma (anciens essais, n8n…) : information non bloquante
    $extra = array_values(array_diff($present, $site));
    echo '  [INFO] Tables hors schéma : ' . ($extra ? implode(', ', $extra) : 'aucune') . "\n";
    // Format de questions_historique (une ancienne table n8n homonyme bloquait l'historique des réponses)
    if (in_array('questions_historique', $present, true)) {
        $cols = $pdo->query('SHOW COLUMNS FROM questions_historique')->fetchAll(PDO::FETCH_COLUMN);
        $manque = array_diff(['user_id', 'question_id', 'correct', 'cree_le'], $cols);
        ligne(
            !$manque,
            'Format de questions_historique (historique des réponses)',
            'Colonnes absentes : ' . implode(', ', $manque) . ' → `php outils/migrate.php` renomme l\'ancienne table et la recrée'
        );
    }
    if (in_array('joueurs', $present, true)) {
        try {
            $admins = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
            ligne($admins > 0, 'Comptes administrateurs : ' . $admins, 'Aucun admin : requête en commentaire à la fin de sql/schema.sql');
        } catch (Throwable $e) {
            ligne(false, 'Lecture de la table joueurs', $e->getMessage());
            $ok = false;
        }
    }
    // Version du schéma enregistrée par outils/migrate.php, comparée à la version du code
    if (in_array('configuration_globale', $present, true)) {
        require_once $root . '/includes/version.php';
        try {
            $raw = $pdo->query("SELECT valeur FROM configuration_globale WHERE cle = 'sql_seed_state'")->fetchColumn();
            $seed = is_string($raw) ? json_decode($raw, true) : null;
            $schemaVersion = is_array($seed) ? (string)($seed['schemaVersion'] ?? '') : '';
            $same = $schemaVersion === EQ_VERSION;
            ligne(
                $same,
                'Version du schéma ' . ($schemaVersion ?: '(inconnue)') . ' / code ' . EQ_VERSION
                    . ($same && !empty($seed['lastMigratedAt']) ? ' (migré le ' . $seed['lastMigratedAt']
                    . (!empty($seed['commit']) ? ', commit ' . $seed['commit'] : '') . ')' : ''),
                'La base n\'a pas été migrée pour cette version du code : lancez `php outils/migrate.php`'
            );
            if (!$same) {
                $ok = false;
            }
        } catch (Throwable $e) {
            ligne(false, 'Lecture de la version du schéma', $e->getMessage());
            $ok = false;
        }
    }
}

echo "\n" . ($ok ? "✔ Tout est en ordre : le site est relié à la base.\n\n" : "✘ Corrigez les erreurs ci-dessus puis relancez : php outils/diagnostic.php\n\n");
exit($ok ? 0 : 1);
