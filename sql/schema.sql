-- =============================================================================
-- SQL/SCHEMA.SQL — EDUQUEST v3.4.0 : Schéma SQL canonique (29 tables actives)
-- =============================================================================
-- Architecture SQL-Prioritaire & Persistance Push-Safe (AlwaysData / XAMPP)
--
-- UTILISATION (phpMyAdmin AlwaysData, CLI MySQL ou outils/migrate.php) :
--   1. Sélectionner la base cible dans phpMyAdmin (ou via `mysql -u ... < sql/schema.sql`).
--   2. Exécuter l'intégralité du fichier : 100 % idempotent (IF NOT EXISTS,
--      INSERT IGNORE). Ne détruit JAMAIS les données existantes ni les
--      modifications effectuées depuis le panneau admin.
--   3. Créer ensuite le premier compte administrateur (requête en bas de fichier).
--
-- Source unique de vérité du schéma MySQL (le doublon historique
-- `creation_tables.txt` a été retiré lors du ménage).
-- =============================================================================

SET NAMES utf8mb4;

-- =============================================================================
-- 1. COMPTES, PROGRESSION ET JEU
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A1. joueurs : comptes élèves, enseignants et administrateurs
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS joueurs (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    email         VARCHAR(191)  NOT NULL UNIQUE,
    username      VARCHAR(100)  NOT NULL,
    password_hash VARCHAR(255)  NOT NULL,
    role             VARCHAR(20)   NOT NULL DEFAULT 'eleve', -- 'eleve', 'enseignant' ou 'admin'
    statut           VARCHAR(20)   NOT NULL DEFAULT 'actif', -- 'actif' ou 'suspendu'
    motif_suspension VARCHAR(255)  DEFAULT NULL,
    doit_changer_mdp TINYINT(1)    NOT NULL DEFAULT 0,
    mdp_temp_expire_le DATETIME    DEFAULT NULL,             -- expiration du mot de passe temporaire (V-19)
    generation_sessions INT        NOT NULL DEFAULT 0,       -- +1 = tous les appareils du compte déconnectés (V-06)
    niveau           VARCHAR(50)   DEFAULT NULL,             -- classe : 6eme … terminale, bts1, bts2
    filiere          VARCHAR(50)   DEFAULT NULL,             -- filière : generale, stmg, bts_ciel…
    xp               INT           NOT NULL DEFAULT 0,
    coins            INT           NOT NULL DEFAULT 30,
    streak           INT           NOT NULL DEFAULT 0,
    max_streak       INT           NOT NULL DEFAULT 0,
    cree_le          DATETIME      DEFAULT CURRENT_TIMESTAMP,
    derniere_cnx     DATETIME      DEFAULT NULL,
    INDEX idx_joueurs_role (role),
    INDEX idx_joueurs_statut (statut)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A2. parametres : options de jeu par joueur (une ligne par option)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parametres (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id   INT          NOT NULL,
    cle         VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
    valeur      MEDIUMTEXT   NOT NULL,
    type_valeur VARCHAR(10)  NOT NULL DEFAULT 'string',
    modifie_le  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_cle (joueur_id, cle)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A3. progression : niveaux débloqués et étoiles (matières × 100 niveaux)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS progression (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id    INT          NOT NULL,
    matiere      VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
    niveau       VARCHAR(50)  COLLATE utf8mb4_bin NOT NULL,
    niveau_num   INT          NOT NULL,
    etoiles      TINYINT      NOT NULL DEFAULT 0,
    debloque     TINYINT(1)   NOT NULL DEFAULT 0,
    termine_le   DATETIME     DEFAULT NULL,
    modifie_le   DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_progression (joueur_id, matiere, niveau, niveau_num),
    INDEX idx_progression_mat_niv (joueur_id, matiere, niveau)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A4. quetes_journalieres : missions du jour (état complet en JSON)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quetes_journalieres (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id     INT        NOT NULL,
    date_quete    DATE       NOT NULL,
    quetes_json   MEDIUMTEXT NOT NULL,
    bonus_reclame TINYINT(1) NOT NULL DEFAULT 0,
    modifie_le    DATETIME   DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_date (joueur_id, date_quete)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A5. inventaire : potions (categorie 'booster') et articles achetés ('article')
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventaire (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id  INT          NOT NULL,
    item_id    VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
    categorie  VARCHAR(50)  NOT NULL DEFAULT 'booster',
    quantite   INT          NOT NULL DEFAULT 1,
    equipe     TINYINT(1)   NOT NULL DEFAULT 0,
    obtenu_le  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_item (joueur_id, item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A6. donnees_joueur : données de jeu structurées en JSON
--     cle = 'streak' | 'boosters_history' | 'attempts' | 'adaptive'
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS donnees_joueur (
    joueur_id  INT          NOT NULL,
    cle        VARCHAR(50)  NOT NULL,
    valeur     LONGTEXT     NOT NULL,
    modifie_le DATETIME     DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (joueur_id, cle),
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 2. CONFIGURATION, RÉFÉRENTIELS PÉDAGOGIQUES & PERSISTANCE PUSH-SAFE
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A7. configuration_globale : blobs de pilotage admin & clés serveur (JSON/secret)
--     cle = 'admin_data' | 'admin_security' | 'admin_audit' | 'site_gate'
--           | 'sql_seed_state' | 'remember_secret' (clé HMAC-SHA256 serveur)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS configuration_globale (
    cle        VARCHAR(50) PRIMARY KEY,
    valeur     LONGTEXT    NOT NULL,
    modifie_le DATETIME    DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A8. configuration_site : réglages globaux du site (source SQL prioritaire)
--     modifie_par_admin = 1 protège la ligne contre tout ré-amorçage ultérieur.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS configuration_site (
    cle               VARCHAR(100) PRIMARY KEY,
    valeur            TEXT         NOT NULL,
    description       VARCHAR(255) DEFAULT NULL,
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A9. configuration_ia : configuration IA & webhooks n8n (source SQL prioritaire)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS configuration_ia (
    cle               VARCHAR(100) PRIMARY KEY,
    valeur            TEXT         NOT NULL,
    description       VARCHAR(255) DEFAULT NULL,
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A10. niveaux_config : référentiel SQL des niveaux scolaires (6ème → BTS 2)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS niveaux_config (
    id                VARCHAR(50)  PRIMARY KEY,
    label             VARCHAR(100) NOT NULL,
    band              VARCHAR(20)  NOT NULL DEFAULT 'college', -- 'college' | 'lycee'
    cycle             VARCHAR(20)  NOT NULL DEFAULT 'college', -- 'college' | 'lycee' | 'bts'
    ordre             INT          NOT NULL DEFAULT 10,
    actif             TINYINT(1)   NOT NULL DEFAULT 1,
    supprime          TINYINT(1)   NOT NULL DEFAULT 0,         -- suppression logique push-safe
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_niveaux_ordre (supprime, actif, ordre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A11. filieres_config : référentiel SQL des 19 filières officielles & custom
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS filieres_config (
    id                   VARCHAR(50)  PRIMARY KEY,
    track                VARCHAR(30)  NOT NULL DEFAULT 'generale', -- generale|technologique|professionnelle|bts
    label                VARCHAR(120) NOT NULL,
    short_label          VARCHAR(50)  NOT NULL,
    icon                 VARCHAR(20)  NOT NULL DEFAULT '📚',
    allowed_niveaux_json TEXT         NOT NULL,
    description          TEXT         DEFAULT NULL,
    ordre                INT          NOT NULL DEFAULT 10,
    actif                TINYINT(1)   NOT NULL DEFAULT 1,
    supprime             TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_par_admin    TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le           DATETIME     DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_filieres_ordre (supprime, actif, ordre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A12. matieres_config : référentiel SQL des matières (47 officielles + custom)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS matieres_config (
    id                VARCHAR(50)  PRIMARY KEY,
    nom               VARCHAR(100) NOT NULL,
    icone             VARCHAR(100) NOT NULL,
    bande             VARCHAR(50)  NOT NULL DEFAULT 'all',
    classes_json      TEXT         NOT NULL,
    filieres_json     TEXT         NOT NULL,
    specialites_json  TEXT         DEFAULT NULL,
    active            TINYINT(1)   NOT NULL DEFAULT 1,
    est_custom        TINYINT(1)   NOT NULL DEFAULT 0,
    ordre             INT          NOT NULL DEFAULT 100,
    supprime          TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    description       TEXT         DEFAULT NULL,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_matieres_ordre (supprime, active, ordre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A13. medias : images envoyées depuis le panneau admin (photos des crédits…)
--      Servies par media.php?id=<id> ; PNG, JPEG, GIF ou WebP, 2 Mo maximum.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS medias (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    nom        VARCHAR(255) NOT NULL,
    type_mime  VARCHAR(50)  NOT NULL,
    taille     INT          NOT NULL,
    donnees    MEDIUMBLOB   NOT NULL,
    joueur_id  INT          DEFAULT NULL,
    cree_le    DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A15. questions_bank : banque de questions SQL prioritaire (6 formats de quiz)
--      Alimentée par le panneau admin, les workflows n8n et les imports JS.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS questions_bank (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    matiere            VARCHAR(100) NOT NULL,
    level              VARCHAR(50)  NOT NULL,            -- classe : '6eme' → 'bts2'
    filiere            VARCHAR(50)  DEFAULT NULL,        -- optionnel : 'all', 'stmg', 'bts_ciel'…
    chapitre           VARCHAR(150) DEFAULT NULL,        -- chapitre du programme officiel
    difficulte         TINYINT      NOT NULL DEFAULT 1,  -- 1 = Fondamentaux, 2 = Application, 3 = Approfondissement
    type               VARCHAR(30)  NOT NULL DEFAULT 'qcm',
    enonce             TEXT         NOT NULL,
    options            MEDIUMTEXT   DEFAULT NULL,        -- JSON array ou « a | b | c »
    bonne_reponse      TEXT         DEFAULT NULL,        -- Réponse ou JSON structuré
    reponses_acceptees MEDIUMTEXT   DEFAULT NULL,        -- JSON array de synonymes (reponse_courte)
    explication        TEXT         DEFAULT NULL,        -- Correction pédagogique détaillée
    indice             VARCHAR(255) DEFAULT NULL,        -- Indice optionnel
    source             VARCHAR(30)  NOT NULL DEFAULT 'manual', -- 'manual' | 'n8n' | 'ai' | 'import_js'
    question_hash      CHAR(40)     DEFAULT NULL,        -- SHA-1 anti-doublon (matiere|level|enonce)
    ordre              INT          NOT NULL DEFAULT 0,
    cree_par           VARCHAR(191) DEFAULT NULL,
    actif              TINYINT(1)   NOT NULL DEFAULT 1,
    cree_le            DATETIME     DEFAULT CURRENT_TIMESTAMP,
    modifie_le         DATETIME     DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_qbank_hash (question_hash),
    INDEX idx_qbank_lookup (matiere, level, actif, difficulte),
    INDEX idx_qbank_chapitre (matiere, level, chapitre),
    INDEX idx_qbank_source (source, actif),
    INDEX idx_qbank_cree_par (cree_par)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A15b. succes_config : référentiel SQL des succès & badges (officiels + custom)
--       Alimenté par le panneau admin et l'importateur JS → SQL (push-safe).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS succes_config (
    id                VARCHAR(80)  PRIMARY KEY,
    icone             VARCHAR(30)  NOT NULL DEFAULT '🏆',
    nom               VARCHAR(150) NOT NULL,
    description       TEXT         DEFAULT NULL,
    categorie         VARCHAR(50)  NOT NULL DEFAULT 'progression',
    bande             VARCHAR(20)  NOT NULL DEFAULT 'all', -- 'all' | 'college' | 'lycee'
    filieres_json     TEXT         NOT NULL,
    condition_expr    VARCHAR(255) DEFAULT NULL,
    ordre             INT          NOT NULL DEFAULT 100,
    actif             TINYINT(1)   NOT NULL DEFAULT 1,
    est_custom        TINYINT(1)   NOT NULL DEFAULT 0,
    supprime          TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_succes_ordre (supprime, actif, ordre),
    INDEX idx_succes_cat (categorie, bande)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A15c. regles_jeu_config : règles de jeu, barèmes XP/pièces, combos & quêtes
--       Alimentée par l'admin et le convertisseur JS → SQL (push-safe).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS regles_jeu_config (
    cle               VARCHAR(100) PRIMARY KEY,
    categorie         VARCHAR(50)  NOT NULL DEFAULT 'gameplay',
    valeur_json       MEDIUMTEXT   NOT NULL,
    description       VARCHAR(255) DEFAULT NULL,
    actif             TINYINT(1)   NOT NULL DEFAULT 1,
    modifie_par_admin TINYINT(1)   NOT NULL DEFAULT 0,
    modifie_le        DATETIME     DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_regles_cat (categorie, actif)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 3. SÉCURITÉ, JOURNALISATION CONNEXIONS / BRUTE-FORCE & RATE-LIMITING
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A16. logs_connexion : journal complet des tentatives d'accès (succès + échecs)
--      Permet la détection immédiate des attaques brute-force (IP & e-mail).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS logs_connexion (
    id               BIGINT AUTO_INCREMENT PRIMARY KEY,
    cree_le          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    evenement        VARCHAR(40)  NOT NULL,              -- login_eleve|login_admin|register|pin_admin|gate_unlock|rate_limit|logout
    succes           TINYINT(1)   NOT NULL DEFAULT 0,
    role_cible       VARCHAR(20)  DEFAULT NULL,          -- 'eleve' | 'admin' | 'tester' | 'unknown'
    email_tente      VARCHAR(191) DEFAULT NULL,
    joueur_id        INT          DEFAULT NULL,
    ip               VARCHAR(45)  NOT NULL,
    user_agent       VARCHAR(255) DEFAULT NULL,
    raison           VARCHAR(120) DEFAULT NULL,          -- bad_password|unknown_email|rate_limited|bad_pin|bad_gate_code|registration_closed|ok
    compteur_fenetre INT          DEFAULT NULL,
    cle_compteur     VARCHAR(64)  DEFAULT NULL,          -- HMAC du bucket IP complet (déblocage depuis une IP tronquée)
    INDEX idx_log_cnx_date (cree_le),
    INDEX idx_log_cnx_ip_date (ip, cree_le),
    INDEX idx_log_cnx_email_date (email_tente, cree_le),
    INDEX idx_log_cnx_succes_date (succes, cree_le),
    INDEX idx_log_cnx_event (evenement, cree_le),
    INDEX idx_log_cnx_joueur (joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A17. logs_audit : journal d'audit administratif détaillé (actions panel admin)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS logs_audit (
    id       BIGINT AUTO_INCREMENT PRIMARY KEY,
    cree_le  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    acteur   VARCHAR(191) NOT NULL,
    action   VARCHAR(60)  NOT NULL,
    cible    VARCHAR(120) DEFAULT NULL,
    detail   TEXT         DEFAULT NULL,
    ip       VARCHAR(45)  DEFAULT NULL,
    INDEX idx_audit_date (cree_le),
    INDEX idx_audit_action (action, cree_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A18. kv_counters : compteurs de limitation de débit (rate-limiting SQL natif)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kv_counters (
    `key`      VARCHAR(191) PRIMARY KEY,
    `value`    INT NOT NULL DEFAULT 0,
    expires_at INT NOT NULL,
    INDEX idx_kv_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A18b. sessions_appareils : jetons persistants « rester connecté » révocables
--       (audit 17/12/2026, lot 5, V-06). Le cookie EDUQUEST_REM contient
--       selecteur:validateur ; la base ne garde que l empreinte SHA-256 du
--       validateur (validateur_hash), qui tourne à chaque restauration de session.
--       Ligne supprimée à la déconnexion, toutes celles du compte au changement
--       de mot de passe, à la suspension et par « déconnecter tous mes appareils ».
--       Expiration absolue (expire_le) : réglage admin sessionDurationDays.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions_appareils (
    id                   INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id            INT          NOT NULL,
    selecteur            CHAR(24)     NOT NULL,
    validateur_hash      CHAR(64)     NOT NULL,
    validateur_prec_hash CHAR(64)     DEFAULT NULL,  -- validateur précédent, toléré 20 s (requêtes parallèles)
    rotation_le          DATETIME     DEFAULT NULL,
    empreinte_mdp        CHAR(32)     NOT NULL,      -- empreinte du hash du mot de passe à l émission
    cree_le              DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    dernier_usage_le     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expire_le            DATETIME     NOT NULL,
    user_agent           VARCHAR(160) DEFAULT NULL,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_sessions_appareils_selecteur (selecteur),
    INDEX idx_sessions_appareils_joueur (joueur_id),
    INDEX idx_sessions_appareils_expire (expire_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A19. signalements_questions : file de modération des erreurs signalées par les élèves
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS signalements_questions (
    id               BIGINT AUTO_INCREMENT PRIMARY KEY,
    question_id      INT          DEFAULT NULL,
    matiere_id       VARCHAR(60)  NOT NULL,
    niveau           VARCHAR(50)  DEFAULT NULL,
    question_extrait VARCHAR(300) NOT NULL,
    motif            VARCHAR(40)  NOT NULL DEFAULT 'erreur_reponse',
    commentaire      TEXT         DEFAULT NULL,
    joueur_id        INT          DEFAULT NULL,
    statut           VARCHAR(20)  NOT NULL DEFAULT 'ouvert', -- 'ouvert', 'corrige', 'ignore'
    traite_par       VARCHAR(191) DEFAULT NULL,
    cree_le          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    traite_le        DATETIME     DEFAULT NULL,
    INDEX idx_sig_statut (statut, cree_le),
    INDEX idx_sig_question (question_id),
    INDEX idx_sig_matiere (matiere_id, niveau),
    INDEX idx_sig_joueur (joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A20. classes_groupes : classes / groupes réels avec code d'invitation
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS classes_groupes (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    nom                VARCHAR(100) NOT NULL,
    code_invitation    VARCHAR(24)  NOT NULL UNIQUE,
    niveau_defaut      VARCHAR(50)  DEFAULT NULL,
    filiere_defaut     VARCHAR(50)  DEFAULT NULL,
    matiere_principale VARCHAR(60)  DEFAULT NULL,
    description        VARCHAR(255) DEFAULT NULL,
    annee_scolaire     VARCHAR(20)  DEFAULT NULL,
    prof_id            INT          DEFAULT NULL,
    actif              TINYINT(1)   NOT NULL DEFAULT 1,
    archivee           TINYINT(1)   NOT NULL DEFAULT 0,
    cree_le            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    modifie_le         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_classes_prof (prof_id),
    INDEX idx_classes_actif (actif),
    INDEX idx_classes_archivee (archivee, actif)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21. classes_membres : appartenance d'un élève à une classe / groupe réel
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS classes_membres (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    classe_id   INT      NOT NULL,
    joueur_id   INT      NOT NULL,
    rejoint_le  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ajoute_par_prof TINYINT(1) NOT NULL DEFAULT 0, -- 1 = ajouté par e-mail par un enseignant (sans code)
    FOREIGN KEY (classe_id) REFERENCES classes_groupes(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_classe_joueur (classe_id, joueur_id),
    INDEX idx_cm_joueur (joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21a. classes_invitations : invitations EN ATTENTE (audit 17/12/2026, V-04)
--       Un enseignant qui ajoute un compte élève EXISTANT par son e-mail crée une
--       invitation ; l'élève l'accepte (→ ligne dans classes_membres) ou la refuse
--       (→ ligne supprimée). Tant qu'elle est en attente, l'enseignant ne voit que
--       le pseudo et le statut : aucune donnée, aucune action sur l'élève.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS classes_invitations (
    id             INT AUTO_INCREMENT PRIMARY KEY,
    classe_id      INT        NOT NULL,
    joueur_id      INT        NOT NULL,
    invite_par     INT        DEFAULT NULL,
    aligner_niveau TINYINT(1) NOT NULL DEFAULT 0, -- 1 = aligner niveau/filière sur la classe à son acceptation
    cree_le        DATETIME   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (classe_id) REFERENCES classes_groupes(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    FOREIGN KEY (invite_par) REFERENCES joueurs(id) ON DELETE SET NULL,
    UNIQUE KEY uq_invitation_classe_joueur (classe_id, joueur_id),
    INDEX idx_invitation_joueur (joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21b. questions_historique : historique individuel des réponses aux questions SQL
--       Alimentée par api/quiz.php ; exploitée par le Panel Enseignant & Analytics.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS questions_historique (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id     INT        NOT NULL,
    question_id INT        NOT NULL,
    correct     TINYINT(1) NOT NULL DEFAULT 0,
    cree_le     DATETIME   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_qh_user_date (user_id, cree_le),
    INDEX idx_qh_question (question_id, correct)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21c. notes_enseignant : carnet de suivi pédagogique privé (prof -> élève)
--       Strictement privé au professeur auteur (jamais exposé à l'élève).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notes_enseignant (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    prof_id    INT      NOT NULL,
    joueur_id  INT      NOT NULL,
    classe_id  INT      DEFAULT NULL,
    contenu    TEXT     NOT NULL,
    cree_le    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    modifie_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (prof_id)   REFERENCES joueurs(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    INDEX idx_notes_prof_eleve (prof_id, joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21d. devoirs_missions : missions et devoirs assignés par un enseignant
--       (à toute une classe `joueur_id IS NULL` ou individualisés pour 1 élève).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS devoirs_missions (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    prof_id          INT          NOT NULL,
    classe_id        INT          NOT NULL,
    joueur_id        INT          DEFAULT NULL,
    titre            VARCHAR(140) NOT NULL,
    consigne         TEXT         DEFAULT NULL,
    matiere          VARCHAR(60)  NOT NULL,
    niveau           VARCHAR(50)  DEFAULT NULL,
    objectif_type    VARCHAR(30)  NOT NULL DEFAULT 'levels_count',
    objectif_cible   INT          NOT NULL DEFAULT 3,
    date_debut       DATETIME     DEFAULT NULL,
    date_echeance    DATETIME     DEFAULT NULL,
    recompense_xp    INT          NOT NULL DEFAULT 50,
    recompense_coins INT          NOT NULL DEFAULT 25,
    actif            TINYINT(1)   NOT NULL DEFAULT 1,
    cree_le          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    modifie_le       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (prof_id)   REFERENCES joueurs(id) ON DELETE CASCADE,
    FOREIGN KEY (classe_id) REFERENCES classes_groupes(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    INDEX idx_devoirs_classe (classe_id, actif, date_echeance),
    INDEX idx_devoirs_prof (prof_id, cree_le),
    INDEX idx_devoirs_joueur (joueur_id, actif)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21e. devoirs_suivi : avancement et réclamation des récompenses de devoirs par élève
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS devoirs_suivi (
    id                   BIGINT AUTO_INCREMENT PRIMARY KEY,
    devoir_id            INT         NOT NULL,
    joueur_id            INT         NOT NULL,
    progression_courante INT         NOT NULL DEFAULT 0,
    statut               VARCHAR(20) NOT NULL DEFAULT 'a_faire',
    termine_le           DATETIME    DEFAULT NULL,
    recompense_reclamee  TINYINT(1)  NOT NULL DEFAULT 0,
    reclamee_le          DATETIME    DEFAULT NULL,
    modifie_le           DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (devoir_id) REFERENCES devoirs_missions(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_devoir_joueur (devoir_id, joueur_id),
    INDEX idx_ds_joueur (joueur_id, statut)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21f. messages_prof : annonces de classe, conseils et encouragements ciblés
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages_prof (
    id        INT AUTO_INCREMENT PRIMARY KEY,
    prof_id   INT          NOT NULL,
    classe_id INT          NOT NULL,
    joueur_id INT          DEFAULT NULL,
    categorie VARCHAR(24)  NOT NULL DEFAULT 'annonce',
    titre     VARCHAR(140) NOT NULL,
    contenu   TEXT         NOT NULL,
    epingle   TINYINT(1)   NOT NULL DEFAULT 0,
    cree_le   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (prof_id)   REFERENCES joueurs(id) ON DELETE CASCADE,
    FOREIGN KEY (classe_id) REFERENCES classes_groupes(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    INDEX idx_msgprof_classe (classe_id, epingle, cree_le),
    INDEX idx_msgprof_prof (prof_id, cree_le),
    INDEX idx_msgprof_joueur (joueur_id, cree_le),
    INDEX idx_msgprof_cree (cree_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A21g. messages_prof_lus : accusés de lecture des messages et annonces enseignant
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages_prof_lus (
    message_id INT      NOT NULL,
    joueur_id  INT      NOT NULL,
    lu_le      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (message_id, joueur_id),
    FOREIGN KEY (message_id) REFERENCES messages_prof(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id)  REFERENCES joueurs(id) ON DELETE CASCADE,
    INDEX idx_msglus_joueur (joueur_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- A22. evenements_config : événements temporaires planifiés (bonus XP / pièces)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS evenements_config (
    id                INT AUTO_INCREMENT PRIMARY KEY,
    titre             VARCHAR(120)  NOT NULL,
    description       VARCHAR(255)  DEFAULT NULL,
    date_debut        DATETIME      NOT NULL,
    date_fin          DATETIME      NOT NULL,
    xp_mult           DECIMAL(3,2)  NOT NULL DEFAULT 1.00,
    coins_mult        DECIMAL(3,2)  NOT NULL DEFAULT 1.00,
    matiere_id        VARCHAR(60)   DEFAULT NULL,
    filieres_json     TEXT          DEFAULT NULL,
    actif             TINYINT(1)    NOT NULL DEFAULT 1,
    modifie_par_admin TINYINT(1)    NOT NULL DEFAULT 1,
    cree_le           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    modifie_le        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_evt_dates (actif, date_debut, date_fin)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 4. DONNÉES D'AMORÇAGE PUSH-SAFE (INSERT IGNORE : jamais d'écrasement)
-- =============================================================================

INSERT IGNORE INTO configuration_site (cle, valeur, description) VALUES
    ('title',             'EDUQUEST', 'Titre principal affiché dans l''en-tête'),
    ('defaultNiveau',     '6eme',     'Classe scolaire par défaut'),
    ('defaultFiliere',    'generale', 'Filière par défaut au lycée / BTS'),
    ('quizTimerSeconds',  '45',       'Durée en secondes du défi chronométré'),
    ('allowRegistration', 'true',     'Autoriser l''auto-inscription des élèves'),
    ('maintenanceMode',   'false',    'Mode maintenance / examen'),
    ('siteGateEnabled',   'false',    'Portail d''accès privé (mode tests)');

INSERT IGNORE INTO configuration_ia (cle, valeur, description) VALUES
    ('generateWebhookUrl',     '',            'URL HTTPS du webhook n8n de génération de questions'),
    ('validateWebhookUrl',     '',            'URL HTTPS du webhook n8n de validation des réponses'),
    ('n8nAuthHeader',          'X-N8N-Token', 'Nom de l''en-tête HTTP secret envoyé aux webhooks n8n'),
    ('n8nAuthToken',           '',            'Jeton secret optionnel envoyé dans l''en-tête n8n'),
    ('fetchTimeoutMs',         '8000',        'Délai d''attente réseau maximal en millisecondes'),
    ('adaptiveMode',           'true',        'Moteur adaptatif et non-répétition'),
    ('selectionStrategy',      'random',      'Stratégie de sélection Multi-IA'),
    ('providers',              '[]',          'Pool JSON de fournisseurs IA (n8n, OpenAI, Gemini)'),
    ('fallbackToOffline',      'true',        'Repli automatique sur la banque JS locale'),
    ('autoSaveGeneratedToSql', 'true',        'Enregistrer automatiquement les questions générées dans questions_bank'),
    ('sqlOnlyQuestions',       'false',       'Mode 100 % SQL (désactive le complément JS si vrai)');

INSERT IGNORE INTO niveaux_config (id, label, band, cycle, ordre, actif) VALUES
    ('6eme',      '6ème',           'college', 'college', 1, 1),
    ('5eme',      '5ème',           'college', 'college', 2, 1),
    ('4eme',      '4ème',           'college', 'college', 3, 1),
    ('3eme',      '3ème',           'college', 'college', 4, 1),
    ('2nde',      '2nde',           'lycee',   'lycee',   5, 1),
    ('1ere',      '1ère',           'lycee',   'lycee',   6, 1),
    ('terminale', 'Terminale',      'lycee',   'lycee',   7, 1),
    ('bts1',      'BTS 1ère année', 'lycee',   'bts',     8, 1),
    ('bts2',      'BTS 2ème année', 'lycee',   'bts',     9, 1);

INSERT IGNORE INTO filieres_config (id, track, label, short_label, icon, allowed_niveaux_json, description, ordre, actif) VALUES
    ('generale',      'generale',        'Voie Générale',                              'Générale',     '📚', '["2nde","1ere","terminale"]', 'Tronc commun et spécialités du lycée général (SES, NSI, HGGSP, SI, HLP, LLCE, Sciences & Arts)', 1, 1),
    ('nsi_spe',       'generale',        'Spécialité NSI & Numérique',                 'Spé NSI',      '💻', '["1ere","terminale"]',        'Parcours lycée général orienté informatique : NSI, Mathématiques, SI, Développement/BDD, Réseaux et Cybersécurité (1ère/Tle)', 2, 1),
    ('sciences_spe',  'generale',        'Spécialités Maths & Sciences (PC/SVT)',      'Spé Sciences', '🔬', '["1ere","terminale"]',        'Parcours scientifique lycée général : Mathématiques, Physique, Chimie, SVT, Sciences de l''Ingénieur et NSI (1ère/Tle)', 3, 1),
    ('hlp_llce',      'generale',        'Humanités, Lettres & Langues (HLP)',         'HLP/LLCE',     '📖', '["1ere","terminale"]',        'Parcours lettres & sciences humaines : HLP, LLCE, HGGSP, SES, Arts et Philosophie (1ère/Tle)', 4, 1),
    ('stmg',          'technologique',   'STMG (Management & Gestion)',                'STMG',         '📊', '["1ere","terminale"]',        'Management (MSGN), Droit & Économie, Mercatique, Commerce, Gestion-Finance (Comptabilité) et RH & Communication', 5, 1),
    ('sti2d',         'technologique',   'STI2D (Industrie & Dév. Durable)',           'STI2D',        '⚙️', '["1ere","terminale"]',        'Innovation & Éco-conception (I2D), SIN, Architecture & Construction, Énergie (Électrotechnique), Électronique et SI', 6, 1),
    ('st2s',          'technologique',   'ST2S (Santé & Social)',                      'ST2S',         '🩺', '["1ere","terminale"]',        'Sciences Sanitaires & Sociales (STSS), Biologie & Physiopathologie (BPH), Biotechnologies, Physique-Chimie et SVT', 7, 1),
    ('stl',           'technologique',   'STL (Sciences & Tech. de Laboratoire)',      'STL',          '🧫', '["1ere","terminale"]',        'Biotechnologies, Sciences Physiques & Chimiques en Laboratoire (SPCL), Physique-Chimie et SVT', 8, 1),
    ('std2a',         'technologique',   'STD2A (Design & Arts Appliqués)',            'STD2A',        '🎨', '["1ere","terminale"]',        'Design & Arts Appliqués, Architecture & Habitat, Arts & Musique, Éco-conception (I2D) et Physique-Chimie', 9, 1),
    ('sthr',          'technologique',   'STHR (Hôtellerie & Restauration)',           'STHR',         '🍽️', '["2nde","1ere","terminale"]', 'Hôtellerie & Gastronomie, Management (MSGN), Droit-Éco, Mercatique, Commerce, Comptabilité, RH & Sciences culinaires', 10, 1),
    ('stav',          'technologique',   'STAV (Agronomie & Vivant)',                  'STAV',         '🌱', '["1ere","terminale"]',        'Agronomie & Écologie, SVT, Biotechnologies, Physique-Chimie, Éco-technologies (I2D) et Gestion des territoires', 11, 1),
    ('s2tmd',         'technologique',   'S2TMD (Théâtre, Musique & Danse)',           'S2TMD',        '🎭', '["2nde","1ere","terminale"]', 'Arts de la Scène & Culture, Arts & Musique, Design & Scénographie et Culture générale', 12, 1),
    ('bac_pro_ciel',  'professionnelle', 'Bac Pro CIEL (Cyber, Réseaux & Élec.)',      'Bac Pro CIEL', '🛡️', '["2nde","1ere","terminale"]', 'Bac Pro Cybersécurité, Informatique et Réseaux, Électronique : Cyber, Réseaux, Électronique, SIN, Dév/BDD, PSE et Éco-Droit', 13, 1),
    ('bac_pro_melec', 'professionnelle', 'Bac Pro MELEC (Électricité & Connecté)',     'MELEC',        '⚡', '["2nde","1ere","terminale"]', 'Électrotechnique (NF C 15-100), Électronique, SIN & Domotique, Réseaux connectés, Habitat, PSE et Éco-Droit', 14, 1),
    ('bac_pro_assp',  'professionnelle', 'Bac Pro ASSP (Soins & Accompagnement)',      'ASSP',         '🏥', '["2nde","1ere","terminale"]', 'STSS (Médico-Social), Biologie & Physiopathologie (BPH & Soins), Biotechnologies & Hygiène, PSE et Éco-Droit', 15, 1),
    ('bts_ciel',      'bts',             'BTS CIEL (Cyber, Réseaux & Électronique)',   'BTS CIEL',     '🛡️', '["bts1","bts2"]',             'Options IR & ER : Cybersécurité, Réseaux & Systèmes, Électronique, Dév/BDD, SIN, Physique appliquée, Maths et CGE', 16, 1),
    ('bts_sio',       'bts',             'BTS SIO (Services Informatiques)',           'BTS SIO',      '🖥️', '["bts1","bts2"]',             'Options SLAM & SISR : Développement & BDD, Réseaux & Systèmes, Cybersécurité, Algorithmique (NSI), CEJM (Droit-Éco & MSGN) et Maths', 17, 1),
    ('bts_mco',       'bts',             'BTS MCO (Management Commercial)',            'BTS MCO',      '🛒', '["bts1","bts2"]',             'Relation Client & Commerce, Mercatique, Management (MSGN), RH & Comm, Gestion-Comptabilité, CEJM (Droit-Éco) et CGE', 18, 1),
    ('bts_cg',        'bts',             'BTS CG (Comptabilité & Gestion)',            'BTS CG',       '🧮', '["bts1","bts2"]',             'Comptabilité, Fiscalité & Contrôle de gestion, CEJM (Droit-Éco & MSGN), SI Comptable & SQL (Dév/BDD), RH & Paie et Maths appliquées', 19, 1);

INSERT IGNORE INTO matieres_config (id, nom, icone, bande, classes_json, filieres_json, active, est_custom, ordre, description) VALUES
    ('maths', 'Mathématiques', 'Image/ile/maths.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["generale","nsi_spe","sciences_spe","hlp_llce","stmg","sti2d","st2s","stl","std2a","sthr","stav","s2tmd","bac_pro_ciel","bac_pro_melec","bac_pro_assp","bts_ciel","bts_sio","bts_cg"]', TRUE, FALSE, 1, 'Algèbre, géométrie, analyse, probabilités et maths appliquées BTS'),
    ('francais', 'Français', 'Image/ile/francais.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["all"]', TRUE, FALSE, 2, 'Grammaire, littérature, orthographe et culture générale (CGE BTS)'),
    ('histoire', 'Histoire', 'Image/ile/histoire.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["all"]', TRUE, FALSE, 3, 'Grandes époques et repères historiques'),
    ('geo', 'Géographie', 'Image/ile/geo.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["all"]', TRUE, FALSE, 4, 'Territoires, mondialisation, climat et cartes'),
    ('emc', 'EMC', 'Image/ile/emc.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["all"]', TRUE, FALSE, 5, 'Enseignement Moral et Civique, institutions et valeurs'),
    ('anglais', 'Anglais', 'Image/ile/anglais.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["all"]', TRUE, FALSE, 6, 'Vocabulaire, temps verbaux, grammaire et anglais technique'),
    ('allemand', 'Allemand', 'Image/ile/allemand.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["all"]', TRUE, FALSE, 7, 'Langue vivante (LV1/bilangue/LV2/BTS) : déclinaisons, syntaxe, lexique et culture D-A-CH'),
    ('espagnol', 'Espagnol', 'Image/ile/espagnol.svg', 'all', '["5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["all"]', TRUE, FALSE, 8, 'Langue vivante 2 dès la 5ème : grammaire, lexique et culture hispanique'),
    ('svt', 'SVT', 'Image/ile/svt.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["generale","sciences_spe","st2s","stl","sthr","stav"]', TRUE, FALSE, 9, 'Sciences de la Vie et de la Terre'),
    ('physique', 'Physique', 'Image/ile/physique.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale","bts1","bts2"]', '["generale","nsi_spe","sciences_spe","sti2d","st2s","stl","std2a","stav","bac_pro_ciel","bac_pro_melec","bts_ciel"]', TRUE, FALSE, 10, 'Électricité, mécanique, énergie, optique et physique appliquée BTS CIEL'),
    ('chimie', 'Chimie', 'Image/ile/chimie.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["generale","sciences_spe","sti2d","st2s","stl","std2a","sthr","stav","bac_pro_ciel","bac_pro_melec"]', TRUE, FALSE, 11, 'Atomes, molécules, pH et réactions chimiques'),
    ('techno', 'Technologie', 'Image/ile/technologie.svg', 'college', '["5eme","4eme","3eme"]', '["all"]', TRUE, FALSE, 12, 'Objets techniques, matériaux, énergie, capteurs et algorithmes (5e à 3e ; plus enseignée en 6e depuis 2023)'),
    ('arts', 'Arts & Musique', 'Image/ile/arts.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["generale","hlp_llce","std2a","s2tmd","bac_pro_ciel","bac_pro_melec","bac_pro_assp"]', TRUE, FALSE, 13, 'Histoire des arts, perspective, couleurs, arts appliqués et culture musicale'),
    ('philo', 'Philosophie', 'Image/ile/philo.svg', 'lycee', '["terminale"]', '["generale","nsi_spe","sciences_spe","hlp_llce","stmg","sti2d","st2s","stl","std2a","sthr","stav","s2tmd"]', TRUE, FALSE, 14, 'Concepts, auteurs et grandes notions de Terminale générale et technologique'),
    ('nsi', 'NSI & Numérique', 'Image/ile/nsi.svg', 'lycee', '["1ere","terminale","bts1","bts2"]', '["generale","nsi_spe","sciences_spe","bts_sio","bts_ciel"]', TRUE, FALSE, 15, 'Informatique, Python, algorithmique, Web, SQL et architectures'),
    ('ses', 'SES (Économie)', 'Image/ile/ses.svg', 'lycee', '["2nde","1ere","terminale"]', '["generale","hlp_llce"]', TRUE, FALSE, 16, 'Économie, sociologie et sciences politiques (Lycée Général)'),
    ('hggsp', 'HGGSP (Géopolitique)', 'Image/ile/hggsp.svg', 'lycee', '["1ere","terminale"]', '["generale","hlp_llce"]', TRUE, FALSE, 17, 'Histoire-géographie, géopolitique et sciences politiques (1ère / Terminale)'),
    ('si', 'Sciences de l''Ingénieur', 'Image/ile/si.svg', 'lycee', '["2nde","1ere","terminale"]', '["generale","nsi_spe","sciences_spe","sti2d"]', TRUE, FALSE, 18, 'SysML, chaînes d''énergie et d''information, mécanique'),
    ('msgn', 'Management & Gestion', 'Image/ile/msgn.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["stmg","sthr","stav","bts_sio","bts_mco","bts_cg"]', TRUE, FALSE, 19, 'Management, sciences de gestion et numérique (STMG / STHR / BTS)'),
    ('droit_eco', 'Droit & Économie', 'Image/ile/droit_eco.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["stmg","sthr","stav","bac_pro_ciel","bac_pro_melec","bac_pro_assp","bts_ciel","bts_sio","bts_mco","bts_cg"]', TRUE, FALSE, 20, 'Droit des contrats, travail, RGPD, CEJM et macroéconomie'),
    ('mercatique', 'Mercatique (Marketing)', 'Image/ile/mercatique.svg', 'lycee', '["1ere","terminale","bts1","bts2"]', '["stmg","sthr","bts_mco"]', TRUE, FALSE, 21, 'Marketing mix (4P), segmentation, étude de marché et stratégie commerciale'),
    ('i2d', 'I2D (Innovation & Éco)', 'Image/ile/i2d.svg', 'lycee', '["1ere","terminale"]', '["sti2d","std2a","stav"]', TRUE, FALSE, 22, 'Éco-conception, ACV, matériaux, thermique et développement durable'),
    ('sin', 'SIN (Info & Numérique)', 'Image/ile/sin.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["sti2d","bac_pro_ciel","bac_pro_melec","bts_ciel"]', TRUE, FALSE, 23, 'Signaux numériques, CAN, PWM, logique booléenne et IoT'),
    ('cybersecurite', 'Cybersécurité', 'Image/ile/cybersecurite.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["nsi_spe","bac_pro_ciel","bts_ciel","bts_sio"]', TRUE, FALSE, 24, 'Triade CIA, OWASP, cryptographie, RGPD/ANSSI et défense réseau'),
    ('reseaux', 'Réseaux & Systèmes', 'Image/ile/reseaux.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["nsi_spe","bac_pro_ciel","bac_pro_melec","bts_ciel","bts_sio"]', TRUE, FALSE, 25, 'Modèle OSI, TCP/IP, CIDR, routage, ports et administration Linux'),
    ('electronique', 'Électronique & Systèmes', 'Image/ile/electronique.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["sti2d","bac_pro_ciel","bac_pro_melec","bts_ciel"]', TRUE, FALSE, 26, 'Loi d''Ohm, Kirchhoff, diodes, transistors, PCB et embarqué'),
    ('stss', 'STSS (Santé & Social)', 'Image/ile/stss.svg', 'lycee', '["2nde","1ere","terminale"]', '["st2s","bac_pro_assp"]', TRUE, FALSE, 27, 'Santé publique, épidémiologie, prévention et protection sociale'),
    ('biotech', 'Biotechnologies & Labo', 'Image/ile/biotech.svg', 'lycee', '["2nde","1ere","terminale"]', '["stl","st2s","sthr","stav","bac_pro_assp"]', TRUE, FALSE, 28, 'Microbiologie, biochimie, PCR, spectrophotométrie et hygiène de laboratoire'),
    ('design', 'Design & Arts Appliqués', 'Image/ile/design.svg', 'lycee', '["2nde","1ere","terminale"]', '["std2a","s2tmd"]', TRUE, FALSE, 29, 'Design produit, espace, graphisme, ergonomie, typographie et matériaux'),
    ('hotellerie', 'Hôtellerie & Gastronomie', 'Image/ile/hotellerie.svg', 'lycee', '["2nde","1ere","terminale"]', '["sthr"]', TRUE, FALSE, 30, 'Sciences culinaires, hygiène HACCP, service, œnologie et hébergement'),
    ('agronomie', 'Agronomie & Écologie', 'Image/ile/agronomie.svg', 'lycee', '["1ere","terminale"]', '["stav"]', TRUE, FALSE, 31, 'Pédologie, agroécologie, biodiversité, gestion de l''eau et territoires'),
    ('spectacle', 'Arts de la Scène & Culture', 'Image/ile/spectacle.svg', 'lycee', '["2nde","1ere","terminale"]', '["s2tmd"]', TRUE, FALSE, 32, 'Dramaturgie, histoire du théâtre, musicologie, chorégraphie et scénographie'),
    ('hlp', 'Humanités & Littérature (HLP)', 'Image/ile/hlp.svg', 'lycee', '["1ere","terminale"]', '["hlp_llce","generale"]', TRUE, FALSE, 33, 'Pouvoirs de la parole, représentations du monde, recherche de soi et humanité'),
    ('dev_bdd', 'Développement & BDD', 'Image/ile/dev_bdd.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["bts_sio","bts_ciel","bts_cg","nsi_spe","bac_pro_ciel"]', TRUE, FALSE, 34, 'SQL avancé, modélisation Merise/UML, POO, API REST, Git et tests logiciels'),
    ('commerce', 'Relation Client & Commerce', 'Image/ile/commerce.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["bts_mco","stmg","sthr"]', TRUE, FALSE, 35, 'Merchandising, négociation, fidélisation omnicanale et pilotage d''unité commerciale'),
    ('comptabilite', 'Comptabilité & Finance', 'Image/ile/comptabilite.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["bts_cg","stmg","bts_mco","sthr"]', TRUE, FALSE, 36, 'Plan comptable général, partie double, TVA, SIG, amortissements et bilan'),
    ('electrotech', 'Électrotechnique & Énergie', 'Image/ile/electrotech.svg', 'lycee', '["2nde","1ere","terminale"]', '["bac_pro_melec","sti2d"]', TRUE, FALSE, 37, 'Norme NF C 15-100, habilitation électrique, régimes de neutre, triphasé et moteurs'),
    ('biopathologie', 'Biologie & Physiopathologie', 'Image/ile/biopathologie.svg', 'lycee', '["2nde","1ere","terminale"]', '["st2s","bac_pro_assp"]', TRUE, FALSE, 38, 'Anatomie, physiopathologie humaine, imagerie médicale, terminologie et soins'),
    ('spcl', 'Sciences & Chimie de Labo', 'Image/ile/spcl.svg', 'lycee', '["1ere","terminale"]', '["stl"]', TRUE, FALSE, 39, 'Titrages, chromatographie, synthèse organique, optique et métrologie de laboratoire'),
    ('rh_comm', 'RH & Communication', 'Image/ile/rh_comm.svg', 'lycee', '["2nde","1ere","terminale","bts1","bts2"]', '["stmg","bts_mco","bts_cg","sthr"]', TRUE, FALSE, 40, 'Recrutement, GEPP, motivation, QVCT, dialogue social CSE et communication'),
    ('architecture_habitat', 'Architecture & Habitat Durable', 'Image/ile/architecture_habitat.svg', 'lycee', '["2nde","1ere","terminale"]', '["sti2d","std2a","bac_pro_melec"]', TRUE, FALSE, 41, 'Thermique du bâtiment, RE2020, BIM, structures béton armé et habitat bioclimatique'),
    ('llce', 'Langues & Cultures (LLCE)', 'Image/ile/llce.svg', 'lycee', '["1ere","terminale"]', '["hlp_llce","generale"]', TRUE, FALSE, 42, 'Littératures et civilisations des mondes anglophone, germanophone et hispanophone'),
    ('pse', 'Prévention, Santé & Environnement', 'Image/ile/pse.svg', 'lycee', '["2nde","1ere","terminale"]', '["bac_pro_ciel","bac_pro_melec","bac_pro_assp"]', TRUE, FALSE, 43, 'Secourisme SST, DUERP, prévention des risques professionnels, santé et environnement'),
    -- Enseignements officiels ajoutés en v3.3.0 (17/12/2026) : tronc commun 2nde / voie générale, EPS et option LCA
    ('snt', 'SNT (Sciences numériques & technologie)', 'Image/ile/snt.svg', 'lycee', '["2nde"]', '["generale","sthr","s2tmd"]', TRUE, FALSE, 44, 'Tronc commun de 2nde générale et technologique : Internet, Web, réseaux sociaux, données, localisation, objets connectés et photographie numérique'),
    ('ens_sci', 'Enseignement scientifique', 'Image/ile/ens_sci.svg', 'lycee', '["1ere","terminale"]', '["generale","nsi_spe","sciences_spe","hlp_llce"]', TRUE, FALSE, 45, 'Tronc commun de la voie générale (1re/Tle) : Terre, Soleil, climat, énergie, vivant, et mathématiques spécifiques préparant l''épreuve anticipée de 1re'),
    ('eps', 'EPS (Éducation physique & sportive)', 'Image/ile/eps.svg', 'all', '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', '["all"]', TRUE, FALSE, 46, 'Règles des sports, échauffement, effort et santé, arbitrage, sécurité et savoir nager (connaissances théoriques)'),
    ('lca', 'LCA (Latin & Grec)', 'Image/ile/lca.svg', 'all', '["5eme","4eme","3eme","2nde","1ere","terminale"]', '["generale","nsi_spe","sciences_spe","hlp_llce"]', TRUE, FALSE, 47, 'Option Langues et cultures de l''Antiquité de la 5e à la Terminale : étymologie, mythologie, civilisation gréco-romaine et bases de la langue');

-- -----------------------------------------------------------------------------
-- csp_rapports : violations de la CSP stricte en mode observation (V-14, lot 8)
-- Une ligne agrégée par directive, source (sans paramètres) et page, avec compteur.
-- Alimentée par api/csp-report.php, bornée en lignes, purgée selon logRetentionDays.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS csp_rapports (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    cle         CHAR(40)      NOT NULL,
    directive   VARCHAR(40)   NOT NULL,
    source      VARCHAR(190)  NOT NULL DEFAULT '',
    page        VARCHAR(120)  NOT NULL DEFAULT '',
    compte      INT           NOT NULL DEFAULT 1,
    premier_le  DATETIME      NOT NULL,
    dernier_le  DATETIME      NOT NULL,
    UNIQUE KEY uq_csp_cle (cle),
    INDEX idx_csp_dernier (dernier_le),
    INDEX idx_csp_directive (directive)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- PREMIER ADMINISTRATEUR (audit V-22)
-- Méthode recommandée, en SSH depuis la racine du site (mot de passe haché
-- directement en bcrypt, saisie masquée, jamais écrit en clair dans la base) :
--     php outils/create-admin.php toi@exemple.fr Admin
-- Le script crée le compte ou promeut un compte existant (voir
-- docs/REPRISE_ET_DEPLOIEMENT.md).
-- Repli sans SSH (phpMyAdmin, onglet SQL) : copier les 2 lignes ci-dessous sans
-- les deux tirets du début, remplacer e-mail, pseudo et mot de passe, Exécuter.
-- Ce mot de passe en clair est accepté UNIQUEMENT tant qu aucun administrateur
-- ne possède de mot de passe haché (amorçage) : il est remplacé par sa version
-- bcrypt à la première connexion. Ensuite toute valeur en clair est refusée et
-- journalisée.
-- =============================================================================

-- INSERT INTO joueurs (email, username, password_hash, role)
-- VALUES ('toi@exemple.fr', 'Admin', 'MotDePasseProvisoire1', 'admin');
