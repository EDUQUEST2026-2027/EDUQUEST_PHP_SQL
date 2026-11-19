-- =============================================================================
-- SCHEMA.SQL — EDUQUEST v1.26.0 (Édition Complète PHP 8 / MySQL / MariaDB)
-- Script de création de la base de données SQL (15 tables + 4 vues analytiques)
-- =============================================================================
--
-- RÔLE :
-- Schéma relationnel complet pour le mode serveur (backend d'établissement PHP/PDO).
-- Il prend en charge :
--   1. L'authentification sécurisée (élèves & administrateurs, bcrypt + JWT).
--   2. Les 13 matières canoniques et leurs rattachements de cycles/classes.
--   3. La configuration intégrale du site, des récompenses et de l'IA.
--   4. Les leçons manuelles et leurs variantes.
--   5. La progression sur les 100 niveaux, les quêtes journalières et l'inventaire.
--   6. Le catalogue de la boutique et des 27 succès (badges).
--   7. Le Grimoire des Erreurs (répétition espacée Leitner SRS).
--   8. Les Devoirs sur mesure créés par les enseignants et les copies des élèves.
--
-- COMPTES DE DÉMONSTRATION INCLUS :
--   - Élève : eleve@eduquest.fr  / Mot de passe : eleve123
--   - Admin : admin@eduquest.fr  / Mot de passe : admin123
-- =============================================================================

CREATE DATABASE IF NOT EXISTS eduquest CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE eduquest;

-- =============================================================================
-- 1. TABLE : joueurs (Comptes élèves et administrateurs)
-- =============================================================================
CREATE TABLE IF NOT EXISTS joueurs (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    email           VARCHAR(255)  NOT NULL UNIQUE,
    username        VARCHAR(100)  NOT NULL,
    password_hash   VARCHAR(255)  NOT NULL,
    role            VARCHAR(20)   NOT NULL DEFAULT 'eleve', -- 'eleve' ou 'admin'
    xp              INT           NOT NULL DEFAULT 0,
    coins           INT           NOT NULL DEFAULT 30,      -- Solde initial (30 pièces)
    streak          INT           NOT NULL DEFAULT 0,       -- Série de victoires en cours
    max_streak      INT           NOT NULL DEFAULT 0,       -- Meilleure série historique
    combo           INT           NOT NULL DEFAULT 0,       -- Combo de bonnes réponses en cours
    max_combo       INT           NOT NULL DEFAULT 0,       -- Meilleur combo historique
    token           VARCHAR(512)  DEFAULT NULL,             -- Token JWT de session active
    token_expire_le DATETIME      DEFAULT NULL,             -- Expiration du token de session
    google_id       VARCHAR(255)  DEFAULT NULL,             -- ID OAuth Google (optionnel)
    cree_le         DATETIME      DEFAULT CURRENT_TIMESTAMP,
    derniere_cnx    DATETIME      DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_joueurs_email ON joueurs(email);
CREATE INDEX IF NOT EXISTS idx_joueurs_token ON joueurs(token);
CREATE INDEX IF NOT EXISTS idx_joueurs_role  ON joueurs(role);
CREATE INDEX IF NOT EXISTS idx_joueurs_xp    ON joueurs(xp DESC);

-- =============================================================================
-- 2. TABLE : parametres (Options et préférences par joueur)
-- =============================================================================
CREATE TABLE IF NOT EXISTS parametres (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id   INT          NOT NULL,
    cle         VARCHAR(100) NOT NULL,
    valeur      TEXT         NOT NULL,
    modifie_le  DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_cle (joueur_id, cle)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_parametres_joueur ON parametres(joueur_id);

-- =============================================================================
-- 3. TABLE : configuration_site (Paramètres généraux du site gérés par l'admin)
-- =============================================================================
CREATE TABLE IF NOT EXISTS configuration_site (
    cle         VARCHAR(100) PRIMARY KEY,
    valeur      TEXT         NOT NULL,
    description VARCHAR(255) DEFAULT NULL,
    modifie_le  DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 4. TABLE : configuration_ia (Clés API IA et Webhooks Make.com stockés côté serveur)
-- =============================================================================
CREATE TABLE IF NOT EXISTS configuration_ia (
    cle         VARCHAR(100) PRIMARY KEY,
    valeur      TEXT         NOT NULL,
    description VARCHAR(255) DEFAULT NULL,
    modifie_le  DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 5. TABLE : matieres_config (Configuration des 13 matières et niveaux scolaires)
-- =============================================================================
CREATE TABLE IF NOT EXISTS matieres_config (
    id           VARCHAR(50)  PRIMARY KEY,
    nom          VARCHAR(100) NOT NULL,
    icone        VARCHAR(100) NOT NULL,
    bande        VARCHAR(50)  NOT NULL DEFAULT 'tous', -- 'college', 'lycee', 'primaire', 'superieur', 'tous'
    classes_json JSON         NOT NULL,                -- Ex: '["6eme", "5eme", "4eme", "3eme"]'
    active       BOOLEAN      NOT NULL DEFAULT TRUE,
    est_custom   BOOLEAN      NOT NULL DEFAULT FALSE,
    description  TEXT         DEFAULT NULL,
    modifie_le   DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 6. TABLE : lecons_manuelles (Questions personnalisées saisies par l'enseignant)
-- =============================================================================
CREATE TABLE IF NOT EXISTS lecons_manuelles (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    matiere_id      VARCHAR(50)  NOT NULL,
    niveau_scolaire VARCHAR(50)  DEFAULT NULL,         -- Ex: '6eme', 'college', 'tous'
    ordre           INT          NOT NULL DEFAULT 1,
    type            VARCHAR(50)  NOT NULL DEFAULT 'qcm', -- 'qcm', 'vrai_faux', 'reponse_courte', 'texte_a_trous', 'texte_a_choix', 'drag_and_drop'
    titre           VARCHAR(255) NOT NULL,
    contenu_json    JSON         NOT NULL,             -- Structure complète de la question (incluant hint, distractors, variants)
    cree_le         DATETIME     DEFAULT CURRENT_TIMESTAMP,
    modifie_le      DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (matiere_id) REFERENCES matieres_config(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_lecons_matiere ON lecons_manuelles(matiere_id, ordre);

-- =============================================================================
-- 7. TABLE : progression (Parcours des 13 matières et 100 niveaux)
-- =============================================================================
CREATE TABLE IF NOT EXISTS progression (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id    INT          NOT NULL,
    matiere      VARCHAR(100) NOT NULL, -- 'maths', 'francais', 'histoire', etc.
    niveau       VARCHAR(50)  NOT NULL, -- '6eme' → 'terminale'
    niveau_num   INT          NOT NULL, -- 1 à 100
    etoiles      TINYINT      NOT NULL DEFAULT 0, -- 0 à 3 étoiles
    debloque     BOOLEAN      NOT NULL DEFAULT FALSE,
    termine_le   DATETIME     DEFAULT NULL,
    modifie_le   DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_progression (joueur_id, matiere, niveau, niveau_num)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_progression_joueur  ON progression(joueur_id);
CREATE INDEX IF NOT EXISTS idx_progression_mat_niv ON progression(joueur_id, matiere, niveau);

-- =============================================================================
-- 8. TABLE : quetes_journalieres (Suivi des quêtes quotidiennes à minuit)
-- =============================================================================
CREATE TABLE IF NOT EXISTS quetes_journalieres (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id     INT      NOT NULL,
    date_quete    DATE     NOT NULL, -- YYYY-MM-DD (fuseau local)
    quetes_json   JSON     NOT NULL, -- État des 4 quêtes (connexion + 3 tirées)
    bonus_reclame BOOLEAN  NOT NULL DEFAULT FALSE, -- Coffre bonus (+50 pièces)
    modifie_le    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_date (joueur_id, date_quete)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_quetes_joueur_date ON quetes_journalieres(joueur_id, date_quete);

-- =============================================================================
-- 9. TABLE : inventaire (Consommables, Halos, Avatars, Titres et Thèmes d'un joueur)
-- =============================================================================
CREATE TABLE IF NOT EXISTS inventaire (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id  INT          NOT NULL,
    item_id    VARCHAR(100) NOT NULL, -- Ex: 'boost-shield', 'boost-xp', 'einstein', 'aurore'
    categorie  VARCHAR(50)  NOT NULL DEFAULT 'booster', -- 'booster', 'avatar', 'aura', 'title', 'theme'
    quantite   INT          NOT NULL DEFAULT 1,
    equipe     BOOLEAN      NOT NULL DEFAULT FALSE,
    obtenu_le  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_item (joueur_id, item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_inventaire_joueur ON inventaire(joueur_id);

-- =============================================================================
-- 10. TABLE : boutique_catalogue (Catalogue des articles personnalisables par l'Admin)
-- =============================================================================
CREATE TABLE IF NOT EXISTS boutique_catalogue (
    id          VARCHAR(100) PRIMARY KEY,
    nom         VARCHAR(150) NOT NULL,
    categorie   VARCHAR(50)  NOT NULL DEFAULT 'avatar', -- 'aura', 'avatar', 'title', 'theme', 'booster'
    couleur     VARCHAR(30)  DEFAULT '#c8a84b',
    image_url   VARCHAR(255) DEFAULT NULL,
    prix        INT          NOT NULL DEFAULT 100,
    description TEXT         DEFAULT NULL,
    actif       BOOLEAN      NOT NULL DEFAULT TRUE,
    modifie_le  DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 11. TABLE : badges_catalogue (Catalogue des 27+ succès configurables par l'Admin)
-- =============================================================================
CREATE TABLE IF NOT EXISTS badges_catalogue (
    id           VARCHAR(100) PRIMARY KEY,
    icone        VARCHAR(50)  NOT NULL DEFAULT '🏆',
    nom          VARCHAR(150) NOT NULL,
    description  TEXT         NOT NULL,
    categorie    VARCHAR(50)  NOT NULL DEFAULT 'progression',
    condition_js VARCHAR(255) DEFAULT NULL,
    xp_bonus     INT          NOT NULL DEFAULT 20,
    coins_bonus  INT          NOT NULL DEFAULT 10,
    modifie_le   DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 12. TABLE : joueurs_badges (Succès débloqués par chaque joueur)
-- =============================================================================
CREATE TABLE IF NOT EXISTS joueurs_badges (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id  INT          NOT NULL,
    badge_id   VARCHAR(100) NOT NULL,
    obtenu_le  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_joueur_badge (joueur_id, badge_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_joueurs_badges_joueur ON joueurs_badges(joueur_id);

-- =============================================================================
-- 13. TABLE : grimoire_erreurs (Révision espacée intelligente — Système Leitner SRS)
-- =============================================================================
CREATE TABLE IF NOT EXISTS grimoire_erreurs (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    joueur_id          INT          NOT NULL,
    matiere            VARCHAR(50)  NOT NULL,
    niveau             VARCHAR(50)  NOT NULL,
    question_hash      VARCHAR(64)  NOT NULL,
    lecon_json         JSON         NOT NULL, -- Snapshot complet de la question à retravailler
    boite_leitner      TINYINT      NOT NULL DEFAULT 1, -- 1 (J+1), 2 (J+3), 3 (J+7), 4 (Maîtrisé)
    nb_erreurs         INT          NOT NULL DEFAULT 1,
    prochaine_revision DATE         NOT NULL,
    maitrise           BOOLEAN      NOT NULL DEFAULT FALSE,
    modifie_le         DATETIME     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE CASCADE,
    UNIQUE KEY uq_grimoire_question (joueur_id, question_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_grimoire_joueur_rev ON grimoire_erreurs(joueur_id, maitrise, prochaine_revision);

-- =============================================================================
-- 14. TABLE : devoirs (Quêtes de devoirs créées par les enseignants)
-- =============================================================================
CREATE TABLE IF NOT EXISTS devoirs (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    code_devoir     VARCHAR(32)  NOT NULL UNIQUE, -- Ex: 'MATH-3E-A7K2'
    titre           VARCHAR(255) NOT NULL,
    matiere         VARCHAR(50)  NOT NULL,
    niveau_scolaire VARCHAR(50)  NOT NULL,
    questions_json  JSON         NOT NULL,        -- Liste des questions du devoir
    createur_id     INT          DEFAULT NULL,
    date_limite     DATE         DEFAULT NULL,
    actif           BOOLEAN      NOT NULL DEFAULT TRUE,
    cree_le         DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (createur_id) REFERENCES joueurs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 15. TABLE : devoirs_resultats (Résultats et notes des élèves sur les devoirs)
-- =============================================================================
CREATE TABLE IF NOT EXISTS devoirs_resultats (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    devoir_id     INT          NOT NULL,
    joueur_id     INT          DEFAULT NULL,
    nom_eleve     VARCHAR(120) NOT NULL,
    score         INT          NOT NULL DEFAULT 0,
    total         INT          NOT NULL DEFAULT 10,
    note_sur_20   DECIMAL(4,2) NOT NULL DEFAULT 0.00,
    temps_sec     INT          NOT NULL DEFAULT 0,
    certificat    VARCHAR(64)  NOT NULL, -- Hash anti-triche signé
    termine_le    DATETIME     DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (devoir_id) REFERENCES devoirs(id) ON DELETE CASCADE,
    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- 16. VUES ANALYTIQUES
-- =============================================================================

-- Vue 1 : Progression détaillée par joueur
CREATE OR REPLACE VIEW v_progression_joueur AS
SELECT
    j.id AS joueur_id,
    j.username,
    j.email,
    p.matiere,
    p.niveau,
    p.niveau_num,
    p.etoiles,
    p.debloque,
    p.termine_le
FROM progression p
JOIN joueurs j ON j.id = p.joueur_id
ORDER BY j.username, p.matiere, p.niveau, p.niveau_num;

-- Vue 2 : Résumé des compétences par joueur et par matière
CREATE OR REPLACE VIEW v_resume_joueur AS
SELECT
    j.id AS joueur_id,
    j.username,
    p.matiere,
    p.niveau,
    COUNT(p.id)                                  AS niveaux_total,
    COALESCE(SUM(p.etoiles), 0)                  AS etoiles_total,
    COALESCE(SUM(CASE WHEN p.debloque THEN 1 ELSE 0 END), 0) AS niveaux_debloques,
    COALESCE(SUM(CASE WHEN p.etoiles > 0 THEN 1 ELSE 0 END), 0) AS niveaux_termines
FROM progression p
JOIN joueurs j ON j.id = p.joueur_id
GROUP BY j.id, j.username, p.matiere, p.niveau;

-- Vue 3 : Classement général des élèves (XP, étoiles et séries de victoires)
CREATE OR REPLACE VIEW v_classement_general AS
SELECT
    j.id AS joueur_id,
    j.username,
    j.role,
    j.xp,
    j.coins,
    j.streak,
    j.max_streak,
    COALESCE(SUM(p.etoiles), 0) AS total_etoiles,
    COUNT(CASE WHEN p.etoiles = 3 THEN 1 END) AS total_parfaits,
    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_reussis
FROM joueurs j
LEFT JOIN progression p ON p.joueur_id = j.id
WHERE j.role = 'eleve'
GROUP BY j.id, j.username, j.role, j.xp, j.coins, j.streak, j.max_streak
ORDER BY j.xp DESC, total_etoiles DESC;

-- Vue 4 : Statistiques globales par matière et classe pour le tableau de bord Enseignant
CREATE OR REPLACE VIEW v_statistiques_matieres AS
SELECT
    p.matiere,
    p.niveau,
    COUNT(DISTINCT p.joueur_id) AS nb_eleves_actifs,
    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS total_niveaux_valides,
    COALESCE(SUM(p.etoiles), 0) AS somme_etoiles,
    ROUND(AVG(CASE WHEN p.etoiles > 0 THEN p.etoiles ELSE NULL END), 2) AS moyenne_etoiles
FROM progression p
GROUP BY p.matiere, p.niveau;

-- =============================================================================
-- 17. DONNÉES DE DÉMONSTRATION & AMORÇAGE INITIAL
-- =============================================================================

-- Joueur élève de test (mot de passe : eleve123)
INSERT IGNORE INTO joueurs (id, email, username, password_hash, role, xp, coins, streak, max_streak)
VALUES (1, 'eleve@eduquest.fr', 'ÉlèveExplorateur', '$2y$10$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 120, 45, 3, 5);

-- Administrateur de test (mot de passe : admin123)
INSERT IGNORE INTO joueurs (id, email, username, password_hash, role, xp, coins, streak, max_streak)
VALUES (2, 'admin@eduquest.fr', 'ProfesseurAdmin', '$2y$10$NKSGQ5D4j4tlNoNi31rrRu2qYh9gK1aJdc0yRy2aKtwn3Iwu.6Qt6', 'admin', 500, 500, 5, 10);

-- Élèves camarades de démonstration pour un classement vivant dès l'installation
INSERT IGNORE INTO joueurs (id, email, username, password_hash, role, xp, coins, streak, max_streak) VALUES
    (3, 'lucas@eduquest.fr',  'Lucas_Astro',   '$2y$10$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 680, 210, 7, 12),
    (4, 'emma@eduquest.fr',   'Emma_Nova',     '$2y$10$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 540, 175, 5, 9),
    (5, 'chloe@eduquest.fr',  'Chloé_Phénix',  '$2y$10$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 410, 130, 4, 6),
    (6, 'hugo@eduquest.fr',   'Hugo_Quantum',  '$2y$10$YOCrGjBrRkwafV1TN57qGeQOyYYH4FcWJFpszEZp/XbioZ2mTRQEG', 'eleve', 290, 95,  2, 4);

-- Options par défaut de l'élève
INSERT IGNORE INTO parametres (joueur_id, cle, valeur) VALUES
    (1, 'volumeMusique',     '75'),
    (1, 'volumeEffets',      '80'),
    (1, 'sonsActifs',        'true'),
    (1, 'musiqueActive',     'true'),
    (1, 'effetsActifs',      'true'),
    (1, 'particules',        'true'),
    (1, 'animationsActives', 'true'),
    (1, 'ecoMode',           'false'),
    (1, 'modeChrono',        'false'),
    (1, 'pleinEcran',        'false'),
    (1, 'niveau_actuel',     '6eme'),
    (1, 'dash_xp',           '120'),
    (1, 'dash_coins',        '45');

-- Configuration globale du site (synchronisée avec AdminStore.getSiteConfig)
INSERT IGNORE INTO configuration_site (cle, valeur, description) VALUES
    ('title',                  'EDUQUEST',                                        'Titre court du site'),
    ('siteTitle',              'EDUQUEST — Révision Gamifiée',                    'Titre principal affiché dans l’en-tête'),
    ('tagline',                'Le jeu de révision pour le collège et le lycée',  'Slogan affiché sur la page d’accueil'),
    ('announcement',           '',                                                'Bannière d’annonce globale en haut du tableau de bord'),
    ('quizTimerSeconds',       '45',                                              'Durée en secondes du compte à rebours chrono'),
    ('chronoQuestionSeconds',  '45',                                              'Alias durée du défi chronométré'),
    ('xpMultiplier',           '1.0',                                             'Multiplicateur global d’expérience'),
    ('coinMultiplier',         '1.0',                                             'Multiplicateur global de pièces'),
    ('coinsMultiplier',        '1.0',                                             'Alias multiplicateur de pièces'),
    ('defaultSfxVolume',       '60',                                              'Volume par défaut des effets sonores (0-100)'),
    ('defaultBgmVolume',       '35',                                              'Volume par défaut de la musique (0-100)'),
    ('soundEnabledByDefault',  'true',                                            'Son actif par défaut'),
    ('allowRegistration',      'true',                                            'Autoriser l’auto-inscription des élèves');

-- Configuration de l’IA et Webhooks Make.com (synchronisée avec AdminStore.getAiConfig)
INSERT IGNORE INTO configuration_ia (cle, valeur, description) VALUES
    ('provider',           'offline', 'Fournisseur IA actif (offline, openai, gemini, claude, mistral, make)'),
    ('apiKey',             '',        'Clé API secrète stockée côté serveur PHP uniquement'),
    ('model',              '',        'Modèle LLM sélectionné'),
    ('generateWebhookUrl', '',        'Webhook Make pour la génération de questions par IA'),
    ('validateWebhookUrl', '',        'Webhook Make pour la validation de réponses ouvertes'),
    ('fetchTimeoutMs',     '8000',    'Délai d’attente réseau maximal en millisecondes'),
    ('fallbackToOffline',  'true',    'Basculer automatiquement sur la banque locale en cas d’erreur');

-- Configuration des 13 matières canoniques (identifiants alignés avec js/app.js et js/question-bank.js)
INSERT IGNORE INTO matieres_config (id, nom, icone, bande, classes_json, active, est_custom, description) VALUES
    ('maths',    'Mathématiques', '📐', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Algèbre, géométrie, fonctions et logique'),
    ('francais', 'Français',      '📖', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Grammaire, conjugaison, littérature et orthographe'),
    ('histoire', 'Histoire',      '🏛️', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Grandes époques, civilisations et repères historiques'),
    ('geo',      'Géographie',    '🌍', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Territoires, démographie, mondialisation et cartes'),
    ('svt',      'SVT',           '🧬', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Sciences de la Vie et de la Terre, écologie et génétique'),
    ('anglais',  'Anglais',       '🇬🇧', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Vocabulaire, verbes irréguliers et compréhension'),
    ('physique', 'Physique',      '⚡', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Électricité, mécanique, énergie et optique'),
    ('chimie',   'Chimie',        '🧪', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Atomes, molécules, solutions et réactions chimiques'),
    ('techno',   'Technologie',   '⚙️', 'college', '["6eme","5eme","4eme","3eme"]',                           TRUE, FALSE, 'Algorithmique, objets techniques, capteurs et réseaux du collège'),
    ('nsi',      'NSI Numérique', '💻', 'lycee',   '["2nde","1ere","terminale"]',                             TRUE, FALSE, 'Informatique, Python, architectures, web et algorithmique'),
    ('ses',      'SES Économie',  '📊', 'lycee',   '["2nde","1ere","terminale"]',                             TRUE, FALSE, 'Sciences économiques, sociologie et sciences politiques'),
    ('philo',    'Philosophie',   '🧠', 'lycee',   '["terminale"]',                                            TRUE, FALSE, 'Concepts, auteurs et réflexions philosophiques de Terminale'),
    ('emc',      'EMC Citoyen',   '⚖️', 'tous',    '["6eme","5eme","4eme","3eme","2nde","1ere","terminale"]', TRUE, FALSE, 'Enseignement Moral et Civique, institutions et valeurs');

-- Inventaire initial de l'élève de démo
INSERT IGNORE INTO inventaire (joueur_id, item_id, categorie, quantite, equipe) VALUES
    (1, 'boost-shield', 'booster', 1, FALSE),
    (1, 'boost-xp',     'booster', 1, FALSE),
    (1, 'robot',        'avatar',  1, TRUE),
    (1, 'aurore',       'aura',    1, TRUE);

-- Progression initiale de démonstration (utilisant l'identifiant canonique 'maths')
INSERT IGNORE INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le) VALUES
    (1, 'maths', '6eme', 1, 3, TRUE, NOW()),
    (1, 'maths', '6eme', 2, 2, TRUE, NOW()),
    (1, 'maths', '6eme', 3, 0, TRUE, NULL),
    (3, 'maths', '3eme', 1, 3, TRUE, NOW()),
    (3, 'maths', '3eme', 2, 3, TRUE, NOW()),
    (4, 'francais', '4eme', 1, 3, TRUE, NOW());
