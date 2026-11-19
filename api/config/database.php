<?php
declare(strict_types=1);

/**
 * =============================================================================
 * API/CONFIG/DATABASE.PHP — EDUQUEST v1.26.0
 * Gestionnaire de connexion PDO (MySQL / MariaDB avec repli transparent SQLite)
 * =============================================================================
 */

class Database
{
    private static ?PDO $pdo = null;
    private static string $driver = 'mysql';

    /**
     * Normalise les anciens identifiants de matières SQL vers les identifiants canoniques JS.
     */
    public static function normalizeSubjectId(string $id): string
    {
        $clean = strtolower(trim($id));
        $map = [
            'mathematiques' => 'maths',
            'mathématiques' => 'maths',
            'technologie'   => 'techno',
            'français'      => 'francais',
            'géographie'    => 'geo',
            'geographie'    => 'geo',
        ];
        return $map[$clean] ?? $clean;
    }

    public static function getDriver(): string
    {
        if (self::$pdo === null) {
            self::getConnection();
        }
        return self::$driver;
    }

    /**
     * Retourne une instance PDO active (MySQL prioritaire, repli SQLite si démon MySQL arrêté).
     */
    public static function getConnection(): PDO
    {
        if (self::$pdo !== null) {
            return self::$pdo;
        }

        $envFile = __DIR__ . '/env.php';
        $config = file_exists($envFile) ? (require $envFile) : [];

        $preferredDriver = strtolower((string)(getenv('EDUQUEST_DB_DRIVER') ?: ($config['driver'] ?? 'auto')));
        $host = (string)(getenv('EDUQUEST_DB_HOST') ?: ($config['host'] ?? '127.0.0.1'));
        $port = (int)(getenv('EDUQUEST_DB_PORT') ?: ($config['port'] ?? 3306));
        $dbName = (string)(getenv('EDUQUEST_DB_NAME') ?: ($config['dbname'] ?? 'eduquest'));
        $user = (string)(getenv('EDUQUEST_DB_USER') ?: ($config['user'] ?? 'root'));
        $pass = (string)(getenv('EDUQUEST_DB_PASS') !== false ? getenv('EDUQUEST_DB_PASS') : ($config['pass'] ?? ''));

        if ($preferredDriver !== 'sqlite') {
            try {
                $dsnServer = sprintf('mysql:host=%s;port=%d;charset=utf8mb4', $host, $port);
                $pdoServer = new PDO($dsnServer, $user, $pass, [
                    PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                    PDO::ATTR_EMULATE_PREPARES   => false,
                    PDO::ATTR_TIMEOUT            => 2,
                ]);

                // Crée la base si elle n'existe pas encore
                $safeDb = preg_replace('/[^a-zA-Z0-9_]/', '', $dbName) ?: 'eduquest';
                $pdoServer->exec("CREATE DATABASE IF NOT EXISTS `{$safeDb}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
                $pdoServer->exec("USE `{$safeDb}`");

                self::$pdo = $pdoServer;
                self::$driver = 'mysql';

                // Vérifie si la table joueurs existe ; sinon amorce schema.sql
                $stmt = self::$pdo->query("SHOW TABLES LIKE 'joueurs'");
                if (!$stmt || !$stmt->fetch()) {
                    self::initMySqlSchema(self::$pdo);
                }

                return self::$pdo;
            } catch (Throwable $e) {
                if ($preferredDriver === 'mysql') {
                    throw new RuntimeException('Connexion MySQL impossible : ' . $e->getMessage());
                }
                // En mode 'auto', repli gracieux sur PDO SQLite local
            }
        }

        // Mode PDO SQLite (repli automatique sans configuration ou mode test)
        $storageDir = dirname(__DIR__) . '/storage';
        if (!is_dir($storageDir)) {
            @mkdir($storageDir, 0775, true);
        }
        $sqlitePath = (string)(getenv('EDUQUEST_SQLITE_PATH') ?: ($config['sqlite_path'] ?? ($storageDir . '/eduquest.sqlite')));

        self::$pdo = new PDO('sqlite:' . $sqlitePath, null, null, [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ]);
        self::$pdo->exec('PRAGMA foreign_keys = ON;');
        self::$pdo->exec('PRAGMA journal_mode = WAL;');
        self::$driver = 'sqlite';

        $check = self::$pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name='joueurs'");
        if (!$check || !$check->fetch()) {
            self::initSqliteSchema(self::$pdo);
        }

        return self::$pdo;
    }

    /**
     * Exécute le fichier schema.sql sur une connexion MySQL/MariaDB.
     */
    public static function initMySqlSchema(PDO $pdo): void
    {
        $schemaPath = dirname(__DIR__, 2) . '/schema.sql';
        if (!file_exists($schemaPath)) {
            return;
        }
        $sql = (string)file_get_contents($schemaPath);
        // Supprime les commentaires sur une ligne commençant par --
        $lines = preg_split('/\r\n|\r|\n/', $sql) ?: [];
        $cleanLines = [];
        foreach ($lines as $line) {
            $trimmed = ltrim($line);
            if (str_starts_with($trimmed, '--')) {
                continue;
            }
            $cleanLines[] = $line;
        }
        $cleanSql = implode("\n", $cleanLines);
        $statements = array_filter(array_map('trim', explode(';', $cleanSql)));
        foreach ($statements as $stmt) {
            if ($stmt === '' || stripos($stmt, 'CREATE DATABASE') === 0 || stripos($stmt, 'USE ') === 0) {
                continue;
            }
            $pdo->exec($stmt);
        }
    }

    /**
     * Initialise le schéma équivalent complet (15 tables + 4 vues + données de démo) sous SQLite.
     */
    public static function initSqliteSchema(PDO $pdo): void
    {
        $ddl = [
            "CREATE TABLE IF NOT EXISTS joueurs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL UNIQUE,
                username TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'eleve',
                xp INTEGER NOT NULL DEFAULT 0,
                coins INTEGER NOT NULL DEFAULT 30,
                streak INTEGER NOT NULL DEFAULT 0,
                max_streak INTEGER NOT NULL DEFAULT 0,
                combo INTEGER NOT NULL DEFAULT 0,
                max_combo INTEGER NOT NULL DEFAULT 0,
                token TEXT DEFAULT NULL,
                token_expire_le TEXT DEFAULT NULL,
                google_id TEXT DEFAULT NULL,
                cree_le TEXT DEFAULT CURRENT_TIMESTAMP,
                derniere_cnx TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS parametres (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                cle TEXT NOT NULL,
                valeur TEXT NOT NULL,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, cle)
            )",
            "CREATE TABLE IF NOT EXISTS configuration_site (
                cle TEXT PRIMARY KEY,
                valeur TEXT NOT NULL,
                description TEXT DEFAULT NULL,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS configuration_ia (
                cle TEXT PRIMARY KEY,
                valeur TEXT NOT NULL,
                description TEXT DEFAULT NULL,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS matieres_config (
                id TEXT PRIMARY KEY,
                nom TEXT NOT NULL,
                icone TEXT NOT NULL,
                bande TEXT NOT NULL DEFAULT 'tous',
                classes_json TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                est_custom INTEGER NOT NULL DEFAULT 0,
                description TEXT DEFAULT NULL,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS lecons_manuelles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                matiere_id TEXT NOT NULL,
                niveau_scolaire TEXT DEFAULT NULL,
                ordre INTEGER NOT NULL DEFAULT 1,
                type TEXT NOT NULL DEFAULT 'qcm',
                titre TEXT NOT NULL,
                contenu_json TEXT NOT NULL,
                cree_le TEXT DEFAULT CURRENT_TIMESTAMP,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (matiere_id) REFERENCES matieres_config(id) ON DELETE CASCADE
            )",
            "CREATE TABLE IF NOT EXISTS progression (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                matiere TEXT NOT NULL,
                niveau TEXT NOT NULL,
                niveau_num INTEGER NOT NULL,
                etoiles INTEGER NOT NULL DEFAULT 0,
                debloque INTEGER NOT NULL DEFAULT 0,
                termine_le TEXT DEFAULT NULL,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, matiere, niveau, niveau_num)
            )",
            "CREATE TABLE IF NOT EXISTS quetes_journalieres (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                date_quete TEXT NOT NULL,
                quetes_json TEXT NOT NULL,
                bonus_reclame INTEGER NOT NULL DEFAULT 0,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, date_quete)
            )",
            "CREATE TABLE IF NOT EXISTS inventaire (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                item_id TEXT NOT NULL,
                categorie TEXT NOT NULL DEFAULT 'booster',
                quantite INTEGER NOT NULL DEFAULT 1,
                equipe INTEGER NOT NULL DEFAULT 0,
                obtenu_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, item_id)
            )",
            "CREATE TABLE IF NOT EXISTS boutique_catalogue (
                id TEXT PRIMARY KEY,
                nom TEXT NOT NULL,
                categorie TEXT NOT NULL DEFAULT 'avatar',
                couleur TEXT DEFAULT '#c8a84b',
                image_url TEXT DEFAULT NULL,
                prix INTEGER NOT NULL DEFAULT 100,
                description TEXT DEFAULT NULL,
                actif INTEGER NOT NULL DEFAULT 1,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS badges_catalogue (
                id TEXT PRIMARY KEY,
                icone TEXT NOT NULL DEFAULT '🏆',
                nom TEXT NOT NULL,
                description TEXT NOT NULL,
                categorie TEXT NOT NULL DEFAULT 'progression',
                condition_js TEXT DEFAULT NULL,
                xp_bonus INTEGER NOT NULL DEFAULT 20,
                coins_bonus INTEGER NOT NULL DEFAULT 10,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS joueurs_badges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                badge_id TEXT NOT NULL,
                obtenu_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, badge_id)
            )",
            "CREATE TABLE IF NOT EXISTS grimoire_erreurs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                joueur_id INTEGER NOT NULL,
                matiere TEXT NOT NULL,
                niveau TEXT NOT NULL,
                question_hash TEXT NOT NULL,
                lecon_json TEXT NOT NULL,
                boite_leitner INTEGER NOT NULL DEFAULT 1,
                nb_erreurs INTEGER NOT NULL DEFAULT 1,
                prochaine_revision TEXT NOT NULL,
                maitrise INTEGER NOT NULL DEFAULT 0,
                modifie_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
                UNIQUE (joueur_id, question_hash)
            )",
            "CREATE TABLE IF NOT EXISTS devoirs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code_devoir TEXT NOT NULL UNIQUE,
                titre TEXT NOT NULL,
                matiere TEXT NOT NULL,
                niveau_scolaire TEXT NOT NULL,
                questions_json TEXT NOT NULL,
                createur_id INTEGER DEFAULT NULL,
                date_limite TEXT DEFAULT NULL,
                actif INTEGER NOT NULL DEFAULT 1,
                cree_le TEXT DEFAULT CURRENT_TIMESTAMP
            )",
            "CREATE TABLE IF NOT EXISTS devoirs_resultats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                devoir_id INTEGER NOT NULL,
                joueur_id INTEGER DEFAULT NULL,
                nom_eleve TEXT NOT NULL,
                score INTEGER NOT NULL DEFAULT 0,
                total INTEGER NOT NULL DEFAULT 10,
                note_sur_20 REAL NOT NULL DEFAULT 0.0,
                temps_sec INTEGER NOT NULL DEFAULT 0,
                certificat TEXT NOT NULL,
                termine_le TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (devoir_id) REFERENCES devoirs(id) ON DELETE CASCADE
            )",
            "CREATE VIEW IF NOT EXISTS v_progression_joueur AS
                SELECT j.id AS joueur_id, j.username, j.email, p.matiere, p.niveau, p.niveau_num, p.etoiles, p.debloque, p.termine_le
                FROM progression p JOIN joueurs j ON j.id = p.joueur_id
                ORDER BY j.username, p.matiere, p.niveau, p.niveau_num",
            "CREATE VIEW IF NOT EXISTS v_resume_joueur AS
                SELECT j.id AS joueur_id, j.username, p.matiere, p.niveau,
                       COUNT(p.id) AS niveaux_total,
                       COALESCE(SUM(p.etoiles), 0) AS etoiles_total,
                       COALESCE(SUM(CASE WHEN p.debloque != 0 THEN 1 ELSE 0 END), 0) AS niveaux_debloques,
                       COALESCE(SUM(CASE WHEN p.etoiles > 0 THEN 1 ELSE 0 END), 0) AS niveaux_termines
                FROM progression p JOIN joueurs j ON j.id = p.joueur_id
                GROUP BY j.id, j.username, p.matiere, p.niveau",
            "CREATE VIEW IF NOT EXISTS v_classement_general AS
                SELECT j.id AS joueur_id, j.username, j.role, j.xp, j.coins, j.streak, j.max_streak,
                       COALESCE(SUM(p.etoiles), 0) AS total_etoiles,
                       COUNT(CASE WHEN p.etoiles = 3 THEN 1 END) AS total_parfaits,
                       COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_reussis
                FROM joueurs j LEFT JOIN progression p ON p.joueur_id = j.id
                WHERE j.role = 'eleve'
                GROUP BY j.id, j.username, j.role, j.xp, j.coins, j.streak, j.max_streak
                ORDER BY j.xp DESC, total_etoiles DESC",
            "CREATE VIEW IF NOT EXISTS v_statistiques_matieres AS
                SELECT p.matiere, p.niveau,
                       COUNT(DISTINCT p.joueur_id) AS nb_eleves_actifs,
                       COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS total_niveaux_valides,
                       COALESCE(SUM(p.etoiles), 0) AS somme_etoiles,
                       ROUND(AVG(CASE WHEN p.etoiles > 0 THEN p.etoiles ELSE NULL END), 2) AS moyenne_etoiles
                FROM progression p
                GROUP BY p.matiere, p.niveau"
        ];

        foreach ($ddl as $sql) {
            $pdo->exec($sql);
        }

        // Amorçage des comptes et matières par défaut
        $pdo->exec("INSERT OR IGNORE INTO joueurs (id, email, username, password_hash, role, xp, coins, streak, max_streak) VALUES
            (1, 'eleve@eduquest.fr', 'ÉlèveExplorateur', '\$2y\$10\$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 120, 45, 3, 5),
            (2, 'admin@eduquest.fr', 'ProfesseurAdmin', '\$2y\$10\$NKSGQ5D4j4tlNoNi31rrRu2qYh9gK1aJdc0yRy2aKtwn3Iwu.6Qt6', 'admin', 500, 500, 5, 10),
            (3, 'lucas@eduquest.fr', 'Lucas_Astro', '\$2y\$10\$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 680, 210, 7, 12),
            (4, 'emma@eduquest.fr',  'Emma_Nova',   '\$2y\$10\$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 540, 175, 5, 9),
            (5, 'chloe@eduquest.fr', 'Chloé_Phénix','\$2y\$10\$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 410, 130, 4, 6),
            (6, 'hugo@eduquest.fr',  'Hugo_Quantum','\$2y\$10\$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 290, 95,  2, 4)");

        $pdo->exec("INSERT OR IGNORE INTO configuration_site (cle, valeur, description) VALUES
            ('title', 'EDUQUEST', 'Titre court'),
            ('siteTitle', 'EDUQUEST — Révision Gamifiée', 'Titre principal'),
            ('tagline', 'Le jeu de révision pour le collège et le lycée', 'Slogan'),
            ('announcement', '', 'Bannière d’annonce'),
            ('quizTimerSeconds', '45', 'Durée chrono'),
            ('xpMultiplier', '1.0', 'Multiplicateur XP'),
            ('coinMultiplier', '1.0', 'Multiplicateur pièces'),
            ('defaultSfxVolume', '60', 'Volume SFX'),
            ('defaultBgmVolume', '35', 'Volume Musique'),
            ('soundEnabledByDefault', 'true', 'Son actif par défaut'),
            ('allowRegistration', 'true', 'Autoriser les inscriptions')");

        $pdo->exec("INSERT OR IGNORE INTO configuration_ia (cle, valeur, description) VALUES
            ('provider', 'offline', 'Fournisseur IA'),
            ('apiKey', '', 'Clé API'),
            ('model', '', 'Modèle'),
            ('generateWebhookUrl', '', 'Webhook génération'),
            ('validateWebhookUrl', '', 'Webhook validation'),
            ('fetchTimeoutMs', '8000', 'Timeout ms'),
            ('fallbackToOffline', 'true', 'Repli local')");

        $pdo->exec("INSERT OR IGNORE INTO matieres_config (id, nom, icone, bande, classes_json, active, est_custom, description) VALUES
            ('maths',    'Mathématiques', '📐', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Algèbre, géométrie et logique'),
            ('francais', 'Français',      '📖', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Grammaire, littérature et orthographe'),
            ('histoire', 'Histoire',      '🏛️', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Grandes époques et repères historiques'),
            ('geo',      'Géographie',    '🌍', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Territoires, mondialisation et cartes'),
            ('svt',      'SVT',           '🧬', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Sciences de la Vie et de la Terre'),
            ('anglais',  'Anglais',       '🇬🇧', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Vocabulaire, verbes irréguliers et grammaire'),
            ('physique', 'Physique',      '⚡', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Électricité, mécanique et optique'),
            ('chimie',   'Chimie',        '🧪', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Atomes, molécules et réactions chimiques'),
            ('techno',   'Technologie',   '⚙️', 'college', '[\"6eme\",\"5eme\",\"4eme\",\"3eme\"]',                           1, 0, 'Algorithmique, capteurs et réseaux du collège'),
            ('nsi',      'NSI Numérique', '💻', 'lycee',   '[\"2nde\",\"1ere\",\"terminale\"]',                             1, 0, 'Informatique, Python, web et bases de données'),
            ('ses',      'SES Économie',  '📊', 'lycee',   '[\"2nde\",\"1ere\",\"terminale\"]',                             1, 0, 'Économie, sociologie et sciences politiques'),
            ('philo',    'Philosophie',   '🧠', 'lycee',   '[\"terminale\"]',                                            1, 0, 'Concepts et réflexions de Terminale'),
            ('emc',      'EMC Citoyen',   '⚖️', 'tous',    '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 0, 'Enseignement Moral et Civique')");

        $pdo->exec("INSERT OR IGNORE INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque) VALUES
            (1, 'maths', '6eme', 1, 3, 1),
            (1, 'maths', '6eme', 2, 2, 1),
            (1, 'maths', '6eme', 3, 0, 1),
            (3, 'maths', '3eme', 1, 3, 1),
            (3, 'maths', '3eme', 2, 3, 1),
            (4, 'francais', '4eme', 1, 3, 1)");

        $pdo->exec("INSERT OR IGNORE INTO devoirs (code_devoir, titre, matiere, niveau_scolaire, questions_json, createur_id, actif) VALUES
            ('MATHS-6E', 'Défi Calcul Mental 6e', 'maths', '6eme', '[]', 2, 1),
            ('FR-5E', 'Conjugaison & Récit 5e', 'francais', '5eme', '[]', 2, 1),
            ('HIST-3E', 'Révisions Brevet Histoire', 'histoire', '3eme', '[]', 2, 1)");
    }
}
