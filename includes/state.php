<?php
/* =============================================================================
   STATE.PHP — EDUQUEST v3.4.0 — Correspondance clés localStorage ⇄ tables SQL
   -----------------------------------------------------------------------------
   SÉCURITÉ & ANTI-TRICHE :
   - Les clés API et webhooks IA privés ne sont JAMAIS renvoyés aux élèves / visiteurs
     (masqués même pour l'admin par le marqueur __SERVER_SECRET__).
   - Validation stricte et garde-fous anti-triche côté serveur sur les options
     (liste blanche EQ_ALLOWED_OPTION_KEYS), XP, pièces, progression (continuité
     & monotonie des étoiles), boosters, articles boutique gratuits/payants,
     séries et tailles maximales des payloads JSON.
   ============================================================================= */

const EQ_DATA_KEYS = [
    'streak'           => 'eduquest_streak_',
    'boosters_history' => 'eduquest_boosters_history_',
    'attempts'         => 'eduquest_attempts_',
    'adaptive'         => 'eduquest_adaptive_',
];

const EQ_MAX_LEVEL = 100;
const EQ_SECRET_MASK = '__SERVER_SECRET__';

/**
 * Empreinte de la destination d'un secret (URL + type + en-tête). Un secret masqué n'est
 * restauré que si cette empreinte est inchangée : modifier l'URL d'un fournisseur impose de
 * ressaisir la clé, ce qui empêche de rediriger une clé stockée vers un serveur tiers.
 *
 * @param mixed $endpoint
 * @param mixed $type
 * @param mixed $header
 * @param mixed $validateEndpoint URL de validation du fournisseur (le secret y est aussi envoyé)
 */
function eq_secret_binding($endpoint, $type, $header, $validateEndpoint = ''): string
{
    $type = is_string($type) ? strtolower(trim($type)) : '';
    if ($type === 'make_webhook') {
        $type = 'n8n_webhook';
    }
    return hash('sha256', implode("\n", [
        is_string($endpoint) ? trim($endpoint) : '',
        $type,
        is_string($header) ? strtolower(trim($header)) : '',
        is_string($validateEndpoint) ? trim($validateEndpoint) : '',
    ]));
}

// Bornes anti-triche pour les joueurs non-admin (par synchronisation)
const EQ_MAX_XP_TOTAL = 5000000;
const EQ_MAX_COINS_TOTAL = 5000000;
const EQ_MAX_XP_DELTA_PER_SYNC = 2500;
const EQ_MAX_COINS_DELTA_PER_SYNC = 1500;
const EQ_MAX_LEVEL_JUMP_PER_SYNC = 5;
/** V-17 : plafond de lignes de progression par compte (matière contrôlée par le format, pas par le catalogue). */
const EQ_MAX_PROGRESS_ROWS = 2000;
const EQ_MAX_BOOSTER_STACK = 99;
const EQ_MAX_BOOSTER_GAIN_PER_SYNC = 10;
const EQ_MAX_STREAK_JUMP_PER_SYNC = 5;

// Options autorisées dans la table parametres (empêche le flooding arbitraire)
const EQ_ALLOWED_OPTION_KEYS = [
    'sonsActifs',
    'musiqueActive',
    'effetsActifs',
    'volumeMusique',
    'volumeEffets',
    'modeChrono',
    'particules',
    'animationsActives',
    'ecoMode',
    'uiPreset',
    'uiColor',
    'uiAccent',
    'btnPreset',
    'btnColor',
    'btnBrightness',
    'dash_xp',
    'dash_coins',
    'dash_total_score',
    'dash_badges',
    'dash_progress',
    'dash_ownedSkins',
    'dash_equippedSkin',
    'dash_equippedAura',
    'dash_equippedAvatar',
    'dash_equippedTitle',
    'dash_equippedTheme',
    'dash_quests_collapsed',
    'mobile_bottom_nav_hidden',
    'niveau_actuel',
    'filiere_actuelle',
];

const EQ_FREE_STARTER_ITEMS = ['aurore', 'robot', 'david-martinez', 'default'];

/**
 * Calcule le préfixe d'isolation localStorage d'un utilisateur (`u_<email_normalise>`).
 * Doit rester strictement identique à `_userScope()` dans js/db.js.
 *
 * @param string $email Adresse e-mail du joueur
 * @return string Identifiant de portée sûr pour les clés localStorage
 */
function eq_scope(string $email): string
{
    $lower = function_exists('mb_strtolower') ? mb_strtolower(trim($email), 'UTF-8') : strtolower(trim($email));
    return 'u_' . preg_replace('/[^a-z0-9]/u', '_', $lower);
}

/* ---------------------------------------------------------------------------
   Configuration globale (table configuration_globale : clé → JSON brut)
   --------------------------------------------------------------------------- */

/**
 * Lit la chaîne brute stockée dans `configuration_globale` pour la clé demandée (ou null),
 * avec cache statique par requête HTTP pour éviter les lectures SQL répétitives.
 */
function eq_get_global_raw(string $cle): ?string
{
    if (!isset($GLOBALS['eq_global_cache']) || !is_array($GLOBALS['eq_global_cache'])) {
        $GLOBALS['eq_global_cache'] = [];
    }
    if (array_key_exists($cle, $GLOBALS['eq_global_cache'])) {
        return $GLOBALS['eq_global_cache'][$cle];
    }
    try {
        $row = eq_query('SELECT valeur FROM configuration_globale WHERE cle = ?', [$cle])->fetch();
    } catch (Throwable $e) {
        return null;
    }
    $val = $row ? (string)$row['valeur'] : null;
    $GLOBALS['eq_global_cache'][$cle] = $val;
    return $val;
}

/** Décode en tableau associatif la valeur JSON stockée dans `configuration_globale` (ou null). */
function eq_get_global_json(string $cle)
{
    $raw = eq_get_global_raw($cle);
    return $raw === null ? null : json_decode($raw, true);
}

/** Décode en objet stdClass la valeur JSON stockée dans `configuration_globale` (ou null si absente ou non-objet). */
function eq_get_global_object(string $cle): ?stdClass
{
    $raw = eq_get_global_raw($cle);
    if ($raw === null) {
        return null;
    }
    $decoded = json_decode($raw, false);
    return ($decoded instanceof stdClass) ? $decoded : null;
}

/** Enregistre ou supprime (si $valeur === null) une entrée dans `configuration_globale` et met à jour le cache mémoire. */
function eq_set_global(string $cle, ?string $valeur): void
{
    if (!isset($GLOBALS['eq_global_cache']) || !is_array($GLOBALS['eq_global_cache'])) {
        $GLOBALS['eq_global_cache'] = [];
    }
    if ($valeur === null) {
        eq_query('DELETE FROM configuration_globale WHERE cle = ?', [$cle]);
        $GLOBALS['eq_global_cache'][$cle] = null;
        return;
    }
    eq_upsert('configuration_globale', ['cle' => $cle, 'valeur' => $valeur, 'modifie_le' => eq_now()], ['cle']);
    $GLOBALS['eq_global_cache'][$cle] = $valeur;
}

/**
 * Lit un réglage global du site en priorité depuis la table SQL `configuration_site`
 * (fusionnée avec `admin_data.siteConfig`), avec repli sur `$default`.
 *
 * @param string $key     Nom de la clé (ex. 'allowRegistration', 'title')
 * @param mixed  $default Valeur par défaut si absente
 * @return mixed
 */
function eq_site_config(string $key, $default = null)
{
    if (function_exists('eq_catalog_get_site_config')) {
        $cfg = eq_catalog_get_site_config();
        if (array_key_exists($key, $cfg)) {
            return $cfg[$key];
        }
    }
    $data = eq_get_global_json('admin_data');
    if (
        is_array($data) && isset($data['siteConfig']) && is_array($data['siteConfig'])
        && array_key_exists($key, $data['siteConfig'])
    ) {
        return $data['siteConfig'][$key];
    }
    return $default;
}

/**
 * Indique si au moins un fournisseur IA distant ou webhook n8n est actif côté serveur.
 *
 * @return bool
 */
function eq_has_server_ai(): bool
{
    if (function_exists('eq_n8n_get_active_providers')) {
        $cfg = eq_n8n_get_active_providers();
        return !empty($cfg['providers']);
    }
    $data = eq_get_global_json('admin_data');
    if (!is_array($data) || !isset($data['aiConfig']) || !is_array($data['aiConfig'])) {
        return false;
    }
    $ai = $data['aiConfig'];
    return !empty($ai['generateWebhookUrl']) && is_string($ai['generateWebhookUrl']);
}

/**
 * Garantit que les dictionnaires JSON d'admin_data restent toujours des objets
 * (`stdClass` → `{}` en JSON) et jamais des tableaux PHP vides (`[]`).
 * Corrige aussi à la volée les anciens snapshots déjà corrompus en base MySQL.
 */
function eq_normalize_admin_data_objects(object $data): object
{
    if (!isset($data->subjects) || !($data->subjects instanceof stdClass)) {
        $data->subjects = (object)['overrides' => new stdClass(), 'customs' => []];
    } else {
        if (!isset($data->subjects->overrides) || !($data->subjects->overrides instanceof stdClass)) {
            $data->subjects->overrides = new stdClass();
        }
        if (!isset($data->subjects->customs) || !is_array($data->subjects->customs)) {
            $data->subjects->customs = [];
        }
    }

    if (!isset($data->credits) || !($data->credits instanceof stdClass)) {
        $data->credits = new stdClass();
    }

    foreach (['shop', 'badges'] as $section) {
        if (!isset($data->$section) || !($data->$section instanceof stdClass)) {
            $data->$section = (object)['overrides' => new stdClass(), 'customs' => []];
        } else {
            if (!isset($data->$section->overrides) || !($data->$section->overrides instanceof stdClass)) {
                $data->$section->overrides = new stdClass();
            }
            if (!isset($data->$section->customs) || !is_array($data->$section->customs)) {
                $data->$section->customs = [];
            }
        }
    }

    foreach (['siteConfig', 'aiConfig', 'rewards'] as $optObj) {
        if (property_exists($data, $optObj) && $data->$optObj !== null && !($data->$optObj instanceof stdClass)) {
            $data->$optObj = null;
        }
    }

    return $data;
}

/**
 * Nettoie admin_data avant envoi au navigateur :
 * - Ne divulgue JAMAIS les clés API (providers[].apiKey) ni aux visiteurs ni dans le HTML.
 * - Pour les non-admins : masque également les URLs privées d'endpoints/webhooks IA.
 * - Décode en stdClass (associative=false) afin de préserver `{}` vs `[]` lors du ré-encodage.
 */
function eq_sanitize_admin_data_for_client(string $rawJson, bool $isAdmin): string
{
    $data = json_decode($rawJson, false);
    if (!($data instanceof stdClass)) {
        // Échec fermé : une valeur illisible n'est jamais renvoyée brute (elle pourrait contenir des secrets)
        return '{}';
    }
    $data = eq_normalize_admin_data_objects($data);
    if (isset($data->aiConfig) && $data->aiConfig instanceof stdClass) {
        if (!$isAdmin) {
            // Les élèves / visiteurs ne voient jamais les URLs de webhooks n8n ni les clés/jetons
            $data->aiConfig->generateWebhookUrl = '';
            $data->aiConfig->validateWebhookUrl = '';
            $data->aiConfig->n8nAuthToken = '';
        } elseif (!empty($data->aiConfig->n8nAuthToken) && is_string($data->aiConfig->n8nAuthToken)) {
            $data->aiConfig->n8nAuthToken = EQ_SECRET_MASK;
        }
        if (isset($data->aiConfig->providers) && is_array($data->aiConfig->providers)) {
            foreach ($data->aiConfig->providers as $p) {
                if (!($p instanceof stdClass)) {
                    continue;
                }
                if (isset($p->type) && $p->type === 'make_webhook') {
                    $p->type = 'n8n_webhook';
                }
                $hasKey = !empty($p->apiKey) && is_string($p->apiKey);
                $hasToken = !empty($p->authToken) && is_string($p->authToken);
                if ($isAdmin) {
                    $p->apiKey = $hasKey ? EQ_SECRET_MASK : '';
                    if (property_exists($p, 'authToken')) {
                        $p->authToken = $hasToken ? EQ_SECRET_MASK : '';
                    }
                } else {
                    $p->apiKey = '';
                    $p->authToken = '';
                    $p->endpoint = '';
                    $p->validateEndpoint = '';
                }
            }
        }
    }
    return (string)json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
}

/**
 * Ajoute une entrée horodatée au journal d'audit côté serveur (`logs_audit` SQL +
 * miroir rétrocompatible `configuration_globale.admin_audit` borné à 100 entrées).
 *
 * @param string $actor    Acteur (e-mail ou identifiant)
 * @param string $action   Code d'action
 * @param string $detail   Détail descriptif
 * @param bool   $writeSql true pour insérer également dans la table SQL `logs_audit`
 * @return void
 */
function eq_append_server_audit(string $actor, string $action, string $detail = '', bool $writeSql = true): void
{
    if ($writeSql && function_exists('eq_log_audit_sql_only')) {
        eq_log_audit_sql_only($actor, $action, $detail);
    }
    try {
        $log = eq_get_global_json('admin_audit');
        if (!is_array($log)) {
            $log = [];
        }
        array_unshift($log, [
            'ts'     => gmdate('Y-m-d\TH:i:s\Z'),
            'actor'  => eq_str_sub($actor ?: 'anonyme', 0, 80),
            'action' => eq_str_sub($action ?: 'event', 0, 40),
            'detail' => eq_str_sub($detail, 0, 200),
        ]);
        if (count($log) > 100) {
            $log = array_slice($log, 0, 100);
        }
        eq_set_global('admin_audit', json_encode($log, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    } catch (Throwable $e) {
        // Ne bloque jamais la requête principale en cas d'erreur d'audit
    }
}

/* ---------------------------------------------------------------------------
   LECTURE : construit l'état envoyé au navigateur
   --------------------------------------------------------------------------- */

/**
 * Construit le dictionnaire d'état synchronisé (clé localStorage → chaîne) envoyé au client.
 *
 * Scopes supportés pour limiter les requêtes SQL et le poids HTML :
 * - `'minimal'` (credits.php, legal.php) : `admin_data` + `parametres` (thème/audio).
 * - `'menu'`    (index.php)              : + `admin_security`, classe & filière du joueur.
 * - `'full'`    (dashboard, map, admin)  : état complet (progression, quêtes, inventaire, données).
 *
 * @param array|null $user  Ligne joueur courante ou null
 * @param string     $scope Portée d'hydratation ('minimal'|'menu'|'full')
 * @return array<string,string> clé localStorage => valeur (chaîne)
 */
function eq_build_state(?array $user, string $scope = 'full'): array
{
    $state = [];
    $isAdmin = $user && eq_is_admin($user);
    $isMinimal = ($scope === 'minimal');
    $isMenu = ($scope === 'menu');

    // --- Données globales (configuration administrateur filtrée sans secrets) ---
    $adminData = eq_get_global_raw('admin_data');
    if ($adminData !== null) {
        $state['eduquest_admin_data'] = eq_sanitize_admin_data_for_client($adminData, $isAdmin);
    }
    if (!$isMinimal) {
        $sec = eq_get_global_json('admin_security');
        if (is_array($sec)) {
            $pinOn = !empty($sec['pinEnabled']) && !empty($sec['pinHash']);
            $state['eduquest_admin_security'] = json_encode([
                'pinEnabled'        => $pinOn,
                'pinHash'           => $pinOn ? 'server' : '', // le vrai hash reste côté serveur
                'inactivityMinutes' => (int)($sec['inactivityMinutes'] ?? 15),
            ]);
        }
    }
    if ($isAdmin && !$isMinimal && !$isMenu) {
        $audit = eq_get_global_raw('admin_audit');
        if ($audit !== null) {
            $state['eduquest_admin_audit'] = $audit;
        }
    }

    if (!$user) {
        return $state;
    }

    $uid = (int)$user['id'];
    $s = eq_scope($user['email']);

    // --- Options (thème, audio, préférences visuelles) ---
    $rows = eq_query('SELECT cle, valeur, type_valeur FROM parametres WHERE joueur_id = ?', [$uid])->fetchAll();
    if ($rows) {
        $opts = new stdClass();
        foreach ($rows as $r) {
            $opts->{$r['cle']} = $r['type_valeur'] === 'json' ? json_decode((string)$r['valeur']) : (string)$r['valeur'];
        }
        $state['eduquest_opts_' . $s] = json_encode($opts, JSON_UNESCAPED_UNICODE);
    }

    if ($isMinimal) {
        return $state;
    }

    // --- Classe & filière ---
    if (!empty($user['niveau'])) {
        $state['eduquest_niveau_' . $s] = (string)$user['niveau'];
    }
    if (!empty($user['filiere'])) {
        $state['eduquest_filiere_' . $s] = (string)$user['filiere'];
    }

    if ($isMenu) {
        return $state;
    }

    // --- Progression ---
    $rows = eq_query(
        'SELECT matiere, niveau, niveau_num, etoiles, debloque FROM progression WHERE joueur_id = ? ORDER BY matiere, niveau, niveau_num',
        [$uid]
    )->fetchAll();
    $groups = [];
    foreach ($rows as $r) {
        $k = 'eduquest_prog_' . $s . '_' . $r['matiere'] . '_' . $r['niveau'];
        $groups[$k][(int)$r['niveau_num']] = ['unlocked' => (bool)$r['debloque'], 'stars' => (int)$r['etoiles']];
    }
    foreach ($groups as $k => $levels) {
        $state[$k] = json_encode(['levels' => (object)$levels], JSON_UNESCAPED_UNICODE);
    }

    // --- Quêtes du jour (dernier état connu) ---
    $q = eq_query(
        'SELECT quetes_json FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 1',
        [$uid]
    )->fetch();
    if ($q) {
        $state['eduquest_quests_' . $s] = (string)$q['quetes_json'];
    }

    // --- Potions ---
    $rows = eq_query("SELECT item_id, quantite FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid])->fetchAll();
    if ($rows) {
        $b = new stdClass();
        foreach ($rows as $r) {
            $b->{$r['item_id']} = (int)$r['quantite'];
        }
        $state['eduquest_boosters_' . $s] = json_encode($b);
    }

    // --- Données JSON (série, historique potions, anti-triche, moteur adaptatif) ---
    $rows = eq_query('SELECT cle, valeur FROM donnees_joueur WHERE joueur_id = ?', [$uid])->fetchAll();
    foreach ($rows as $r) {
        if (array_key_exists($r['cle'], EQ_DATA_KEYS)) {
            $state[EQ_DATA_KEYS[$r['cle']] . $s] = (string)$r['valeur'];
        }
    }

    return $state;
}

/* ---------------------------------------------------------------------------
   ÉCRITURE : applique une modification envoyée par le navigateur
   --------------------------------------------------------------------------- */

/** Table des prix des articles de boutique (catalogue par défaut + surcharges/ajouts admin). */
function eq_shop_item_costs(): array
{
    static $defaultCosts = [
        // Halos & auras
        'aurore' => 0, 'or' => 60, 'ametiste' => 90, 'rose' => 130, 'braise' => 170,
        'neon' => 250, 'magma' => 300, 'nebuleuse' => 350, 'supernova' => 450, 'dragon-aura' => 600,
        'halo-cyber-grid' => 280, 'halo-sante' => 220, 'aura-solaire' => 140, 'aura-glacier' => 160,
        'aura-emeraude' => 190, 'aura-rubis' => 210, 'aura-saphir' => 230, 'aura-sakura' => 240,
        'aura-plasma' => 270, 'aura-obsidian' => 320, 'aura-prisme' => 380, 'aura-phoenix' => 420,
        'aura-galaxie' => 500, 'aura-celeste' => 750,
        // Avatars
        'robot' => 0, 'david-martinez' => 0, 'fall-guys' => 150, 'hope-fortnite' => 200,
        'kasane-teto' => 250, 'helldiver' => 300, 'space-marine' => 350, 'doom-guy' => 400,
        'einstein' => 150, 'marie-curie' => 150, 'christophe-colomb' => 200, 'lovelace' => 250,
        'pythagore' => 300, 'davinci' => 350, 'hugo' => 350, 'astronaute' => 400, 'mage' => 500,
        'nikola-tesla' => 220, 'pasteur' => 220, 'rosalind-franklin' => 240, 'galilee' => 240,
        'alan-turing' => 260, 'hypatie' => 260, 'cleopatre' => 280, 'samourai-cyber' => 360,
        'alchimiste-etoile' => 420, 'chevalier-astral' => 550,
        // Titres
        'titre-apprenti' => 50, 'titre-chrono' => 120, 'titre-explorateur' => 200, 'titre-erudit' => 500,
        'titre-cyber' => 160, 'titre-codeur' => 160, 'titre-stratege' => 160, 'titre-ingenieur' => 160,
        'titre-soignant' => 160, 'titre-geopolitique' => 160, 'titre-labo' => 160, 'titre-designer' => 160,
        'titre-chef' => 160, 'titre-agronome' => 160, 'titre-scene' => 160, 'titre-humaniste' => 160,
        'titre-scientifique' => 160, 'titre-dev-sio' => 180, 'titre-manager-mco' => 180,
        'titre-expert-cg' => 180, 'titre-elec-melec' => 180, 'titre-accompagnant' => 180,
        'titre-sans-faute' => 250, 'titre-stratege-combo' => 300, 'titre-polyvalent' => 450,
        'titre-legende' => 650,
        // Thèmes
        'default' => 0, 'theme-cyber' => 180, 'theme-galaxie' => 220, 'theme-or' => 300,
        'theme-emeraude' => 200, 'theme-matrix' => 240, 'theme-ocean' => 200, 'theme-aurore' => 210,
        'theme-foret' => 210, 'theme-volcan' => 230, 'theme-sakura' => 240, 'theme-amethyste' => 250,
        'theme-rubis' => 250, 'theme-parchemin' => 260, 'theme-retro' => 280, 'theme-celeste' => 360,
        // Boosters
        'boost-xp' => 75, 'boost-shield' => 100, 'boost-coins' => 80, 'boost-time' => 65, 'boost-combo' => 95,
    ];
    $costs = $defaultCosts;
    $admin = eq_get_global_json('admin_data');
    if (is_array($admin) && isset($admin['shop']) && is_array($admin['shop'])) {
        if (isset($admin['shop']['overrides']) && is_array($admin['shop']['overrides'])) {
            foreach ($admin['shop']['overrides'] as $id => $item) {
                if (is_string($id) && is_array($item) && array_key_exists('cost', $item) && is_numeric($item['cost'])) {
                    $costs[$id] = max(0, (int)$item['cost']);
                }
            }
        }
        if (isset($admin['shop']['customs']) && is_array($admin['shop']['customs'])) {
            foreach ($admin['shop']['customs'] as $item) {
                if (is_array($item) && !empty($item['id']) && array_key_exists('cost', $item) && is_numeric($item['cost'])) {
                    $costs[(string)$item['id']] = max(0, (int)$item['cost']);
                }
            }
        }
    }
    return $costs;
}

/** Liste des identifiants d'articles gratuits (offerts d'origine ou coût 0 en admin). */
function eq_free_shop_item_ids(): array
{
    $free = EQ_FREE_STARTER_ITEMS;
    $admin = eq_get_global_json('admin_data');
    if (is_array($admin) && isset($admin['shop']) && is_array($admin['shop'])) {
        foreach (['overrides', 'customs'] as $section) {
            if (!isset($admin['shop'][$section]) || !is_array($admin['shop'][$section])) {
                continue;
            }
            foreach ($admin['shop'][$section] as $id => $item) {
                if (!is_array($item)) {
                    continue;
                }
                $itemId = is_string($id) && $section === 'overrides' ? $id : (string)($item['id'] ?? '');
                if ($itemId !== '' && array_key_exists('cost', $item) && (int)$item['cost'] === 0) {
                    $free[] = $itemId;
                }
            }
        }
    }
    return array_values(array_unique($free));
}

/**
 * @return bool true si la clé a été enregistrée, false si elle est ignorée (non autorisée / invalide)
 */
function eq_apply_change(array $user, string $key, ?string $value, bool $isGuestMigration = false): bool
{
    $uid = (int)$user['id'];
    $s = eq_scope($user['email']);
    $isAdmin = eq_is_admin($user);

    // --- Clés globales : réservées à l'administrateur ---
    if (in_array($key, ['eduquest_admin_data', 'eduquest_admin_security', 'eduquest_admin_audit'], true)) {
        if (!$isAdmin) {
            return false;
        }
        return eq_save_admin_key($key, $value);
    }

    if ($key === 'eduquest_opts_' . $s) {
        return eq_save_options($uid, $value, $isAdmin, $isGuestMigration);
    }
    if ($key === 'eduquest_niveau_' . $s || $key === 'eduquest_filiere_' . $s) {
        $col = $key === 'eduquest_niveau_' . $s ? 'niveau' : 'filiere';
        $optKey = $col === 'niveau' ? 'niveau_actuel' : 'filiere_actuelle';
        $clean = $value === null ? null : eq_str_sub(trim($value), 0, 50);
        if ($clean !== null && $clean !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $clean)) {
            return false;
        }
        $dbVal = $clean === '' ? null : $clean;
        eq_query("UPDATE joueurs SET `$col` = ? WHERE id = ?", [$dbVal, $uid]);
        if ($dbVal === null) {
            eq_query('DELETE FROM parametres WHERE joueur_id = ? AND cle = ?', [$uid, $optKey]);
        } else {
            eq_upsert('parametres', [
                'joueur_id'   => $uid,
                'cle'         => $optKey,
                'valeur'      => $dbVal,
                'type_valeur' => 'string',
                'modifie_le'  => eq_now(),
            ], ['joueur_id', 'cle']);
        }
        eq_sync_profil($uid);
        return true;
    }
    if ($key === 'eduquest_quests_' . $s) {
        return eq_save_quests($uid, $value);
    }
    if ($key === 'eduquest_boosters_' . $s) {
        return eq_save_boosters($uid, $value, $isAdmin, $isGuestMigration);
    }
    foreach (EQ_DATA_KEYS as $cle => $prefix) {
        if ($key === $prefix . $s) {
            return eq_save_data($uid, $cle, $value, $isAdmin, $isGuestMigration);
        }
    }
    $progPrefix = 'eduquest_prog_' . $s . '_';
    if (strncmp($key, $progPrefix, strlen($progPrefix)) === 0) {
        $rest = substr($key, strlen($progPrefix));
        $pos = strrpos($rest, '_');
        if ($pos === false || $pos === 0) {
            return false;
        }
        return eq_save_progress($uid, substr($rest, 0, $pos), substr($rest, $pos + 1), $value, $isAdmin, $isGuestMigration);
    }
    return false;
}

/**
 * Enregistre les options du joueur (`eduquest_opts_<scope>`) dans `parametres`,
 * met à jour `joueurs.xp/coins` et synchronise le miroir d'articles dans `inventaire`.
 * Applique la liste blanche EQ_ALLOWED_OPTION_KEYS et les garde-fous anti-triche
 * (plafond de delta XP/pièces par sync, blocage des achats boutique sans débit de pièces).
 *
 * @param int         $uid     Identifiant du joueur
 * @param string|null $value   JSON encodé des options ou null pour effacement (admin seul)
 * @param bool        $isAdmin Si true, lève les plafonds anti-triche pour la modération
 * @return bool true si persisté, false si rejeté
 */
function eq_save_options(int $uid, ?string $value, bool $isAdmin = false, bool $isGuestMigration = false): bool
{
    if ($value === null) {
        if (!$isAdmin) {
            // Un élève ne peut pas effacer ses propres paramètres/compteurs d'un coup via sync
            return false;
        }
        eq_query('DELETE FROM parametres WHERE joueur_id = ?', [$uid]);
        return true;
    }
    if (strlen($value) > 131072) { // 128 Ko max pour les options d'un joueur
        return false;
    }
    $opts = json_decode($value);
    if (!($opts instanceof stdClass)) {
        return false;
    }

    // Lecture de l'état courant en base pour contrôle anti-triche et mise à jour différentielle de l'inventaire
    $currentPlayer = eq_query('SELECT xp, coins FROM joueurs WHERE id = ?', [$uid])->fetch();
    $oldXp = $currentPlayer ? (int)$currentPlayer['xp'] : 0;
    $oldCoins = $currentPlayer ? (int)$currentPlayer['coins'] : (function_exists('eq_starting_coins') ? eq_starting_coins() : 30);
    $existingArticleRows = eq_query(
        "SELECT item_id, equipe FROM inventaire WHERE joueur_id = ? AND categorie = 'article'",
        [$uid]
    )->fetchAll();
    $existingArticleEquipped = [];
    foreach ($existingArticleRows as $ar) {
        $existingArticleEquipped[(string)$ar['item_id']] = (int)$ar['equipe'];
    }
    $existingArticles = array_keys($existingArticleEquipped);

    $xp = isset($opts->dash_xp) ? max(0, min(EQ_MAX_XP_TOTAL, (int)$opts->dash_xp)) : $oldXp;
    $coins = isset($opts->dash_coins) ? max(0, min(EQ_MAX_COINS_TOTAL, (int)$opts->dash_coins)) : $oldCoins;
    $evXpMult = 1.0;
    $evCoinsMult = 1.0;
    $siteXpMult = 1.0;
    $siteCoinsMult = 1.0;
    $maxCoinsDelta = $isGuestMigration ? 10000 : EQ_MAX_COINS_DELTA_PER_SYNC;

    if (!$isAdmin) {
        // Garde-fou anti-triche XP / pièces : bloque les injections arbitraires tout en tenant compte des événements actifs
        if (function_exists('eq_catalog_get_active_events')) {
            foreach (eq_catalog_get_active_events() as $ev) {
                $evXpMult = max($evXpMult, (float)($ev['xpMult'] ?? 1.0));
                $evCoinsMult = max($evCoinsMult, (float)($ev['coinsMult'] ?? 1.0));
            }
        }
        $siteXpMult = max(1.0, (float)eq_site_config('xpMultiplier', 1.0));
        $siteCoinsMult = max(1.0, (float)eq_site_config('coinMultiplier', 1.0));
        $baseMaxXpDelta = min(100000, max(500, (int)eq_site_config('maxXpDeltaPerSync', EQ_MAX_XP_DELTA_PER_SYNC)));
        $baseMaxCoinsDelta = min(100000, max(200, (int)eq_site_config('maxCoinsDeltaPerSync', EQ_MAX_COINS_DELTA_PER_SYNC)));
        $maxXpDelta = $isGuestMigration ? 25000 : (int)ceil($baseMaxXpDelta * $evXpMult * $siteXpMult);
        $maxCoinsDelta = $isGuestMigration ? 10000 : (int)ceil($baseMaxCoinsDelta * $evCoinsMult * $siteCoinsMult);
        if ($xp - $oldXp > $maxXpDelta || $xp < 0) {
            error_log("[EDUQUEST anti-cheat] XP suspect refusé pour joueur #$uid ($oldXp -> $xp)");
            $xp = $oldXp;
            $opts->dash_xp = (string)$oldXp;
        }
        if ($coins - $oldCoins > $maxCoinsDelta || $coins < 0) {
            error_log("[EDUQUEST anti-cheat] Pièces suspectes refusées pour joueur #$uid ($oldCoins -> $coins)");
            $coins = $oldCoins;
            $opts->dash_coins = (string)$oldCoins;
        }
        // V-17 : plafond JOURNALIER (par compte) de XP et de pièces gagnés via la synchronisation, en plus du
        // plafond par synchronisation. Réglages admin maxXpPerDay / maxCoinsPerDay (valeurs généreuses : un vrai
        // joueur ne les atteint pas). L'excédent est ramené au reste disponible du jour, jamais refusé en bloc.
        if (!$isGuestMigration) {
            $dayKey = date('Ymd');
            $capXp = eq_privacy_int('maxXpPerDay', 20000, 1000, 1000000);
            $capCoins = eq_privacy_int('maxCoinsPerDay', 10000, 500, 1000000);
            if ($xp > $oldXp) {
                $roomXp = max(0, $capXp - eq_counter_get('eq_day_xp:' . $uid . ':' . $dayKey));
                if ($xp - $oldXp > $roomXp) {
                    $xp = $oldXp + $roomXp;
                    $opts->dash_xp = (string)$xp;
                }
                if ($xp > $oldXp) {
                    eq_counter_add('eq_day_xp:' . $uid . ':' . $dayKey, $xp - $oldXp, 172800);
                }
            }
            if ($coins > $oldCoins) {
                $roomCoins = max(0, $capCoins - eq_counter_get('eq_day_coins:' . $uid . ':' . $dayKey));
                if ($coins - $oldCoins > $roomCoins) {
                    $coins = $oldCoins + $roomCoins;
                    $opts->dash_coins = (string)$coins;
                }
                if ($coins > $oldCoins) {
                    eq_counter_add('eq_day_coins:' . $uid . ':' . $dayKey, $coins - $oldCoins, 172800);
                }
            }
        }
    }

    // Vérification des articles de boutique possédés (empêche le déblocage gratuit massif)
    $validatedIds = null;
    if (isset($opts->dash_ownedSkins) && is_string($opts->dash_ownedSkins)) {
        $owned = json_decode($opts->dash_ownedSkins, true);
        if (is_array($owned)) {
            $isList = $owned === [] || array_keys($owned) === range(0, count($owned) - 1);
            $ids = $isList ? $owned : array_keys(array_filter($owned));
            $ids = array_values(array_unique(array_filter(
                array_map('strval', array_filter($ids, 'is_scalar')),
                static fn($id) => preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $id) === 1
            )));
            if (count($ids) > 250) {
                $ids = array_slice($ids, 0, 250);
            }
            if (!$isAdmin) {
                $freeSet = array_flip(eq_free_shop_item_ids());
                $existingSet = array_flip($existingArticles);
                $newlyAddedPaid = [];
                foreach ($ids as $id) {
                    if (!isset($existingSet[$id]) && !isset($freeSet[$id])) {
                        $newlyAddedPaid[] = $id;
                    }
                }
                if ($isGuestMigration) {
                    $shopSuspicious = (count($newlyAddedPaid) > 20);
                } elseif (count($newlyAddedPaid) > 5) {
                    $shopSuspicious = true;
                } elseif (count($newlyAddedPaid) > 0) {
                    $itemCosts = eq_shop_item_costs();
                    $totalCost = 0;
                    foreach ($newlyAddedPaid as $pid) {
                        $totalCost += $itemCosts[$pid] ?? 50;
                    }
                    $adminData = eq_get_global_json('admin_data');
                    $rewards = (is_array($adminData) && isset($adminData['rewards']) && is_array($adminData['rewards'])) ? $adminData['rewards'] : [];
                    $xpBase = max(1, (int)($rewards['xpBase'] ?? 15));
                    $coinsBase = max(0, (int)($rewards['coinsBase'] ?? 10));
                    $dailyChest = min(5000, max(0, (int)($rewards['dailyChestCoins'] ?? 50)));
                    $xpGain = max(0, $xp - $oldXp);
                    $coinsPerXp = max(2.0, ($coinsBase / $xpBase) * 3.0) * $siteCoinsMult * $evCoinsMult;
                    $maxEarnedThisSync = $xpGain > 0
                        ? min($maxCoinsDelta, $dailyChest + (int)ceil($xpGain * $coinsPerXp))
                        : $dailyChest;
                    $maxEndingCoins = $oldCoins + $maxEarnedThisSync - $totalCost;
                    $shopSuspicious = ($coins > $maxEndingCoins);
                } else {
                    $shopSuspicious = false;
                }
                if ($shopSuspicious) {
                    error_log("[EDUQUEST anti-cheat] Déblocage boutique suspect refusé pour joueur #$uid (" . implode(',', $newlyAddedPaid) . ')');
                    $ids = array_values(array_diff($ids, $newlyAddedPaid));
                    $opts->dash_ownedSkins = json_encode($ids, JSON_UNESCAPED_UNICODE);
                }
            }
            $validatedIds = $ids;
        }
    }

    $now = eq_now();
    $allowedSet = array_flip(EQ_ALLOWED_OPTION_KEYS);
    $keptKeys = [];
    $ins = eq_pdo()->prepare(
        'INSERT INTO parametres (joueur_id, cle, valeur, type_valeur, modifie_le) VALUES (?, ?, ?, ?, ?)'
            . ' ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), type_valeur = VALUES(type_valeur), modifie_le = VALUES(modifie_le)'
    );

    $writtenCount = 0;
    foreach (get_object_vars($opts) as $cle => $v) {
        $cle = (string)$cle;
        if ($cle === '' || strlen($cle) > 100 || !isset($allowedSet[$cle])) {
            continue;
        }
        if (++$writtenCount > 60) {
            break;
        }
        if (is_string($v)) {
            if (strlen($v) > 32768) {
                continue;
            }
            $ins->execute([$uid, $cle, $v, 'string', $now]);
        } else {
            $encoded = json_encode($v, JSON_UNESCAPED_UNICODE);
            if (!is_string($encoded) || strlen($encoded) > 32768) {
                continue;
            }
            $ins->execute([$uid, $cle, $encoded, 'json', $now]);
        }
        $keptKeys[] = $cle;
    }

    if ($keptKeys) {
        $deleteExclude = array_values(array_unique(array_merge($keptKeys, ['niveau_actuel', 'filiere_actuelle'])));
        $placeholders = implode(', ', array_fill(0, count($deleteExclude), '?'));
        eq_query(
            "DELETE FROM parametres WHERE joueur_id = ? AND cle NOT IN ($placeholders)",
            array_merge([$uid], $deleteExclude)
        );
    } else {
        eq_query("DELETE FROM parametres WHERE joueur_id = ? AND cle NOT IN ('niveau_actuel', 'filiere_actuelle')", [$uid]);
    }

    // Colonnes lisibles dans joueurs (classement, panneau admin)
    if (isset($opts->dash_xp) || isset($opts->dash_coins)) {
        eq_query('UPDATE joueurs SET xp = ?, coins = ? WHERE id = ?', [$xp, $coins, $uid]);
    }

    // Miroir des articles de boutique possédés dans la table inventaire
    if ($validatedIds !== null) {
        $equipped = [];
        foreach (['dash_equippedSkin', 'dash_equippedAura', 'dash_equippedAvatar', 'dash_equippedTitle', 'dash_equippedTheme'] as $f) {
            if (isset($opts->$f) && is_string($opts->$f) && $opts->$f !== '') {
                $equipped[$opts->$f] = true;
            }
        }
        foreach ($validatedIds as $id) {
            $wantEquipped = isset($equipped[$id]) ? 1 : 0;
            if (array_key_exists($id, $existingArticleEquipped)) {
                // Mise à jour différentielle : n'exécute UPDATE que si le statut équipé a réellement changé
                if ($existingArticleEquipped[$id] !== $wantEquipped) {
                    eq_query('UPDATE inventaire SET equipe = ? WHERE joueur_id = ? AND item_id = ?', [$wantEquipped, $uid, $id]);
                }
            } else {
                eq_upsert('inventaire', [
                    'joueur_id' => $uid,
                    'item_id' => $id,
                    'categorie' => 'article',
                    'quantite' => 1,
                    'equipe' => $wantEquipped,
                    'obtenu_le' => $now,
                ], ['joueur_id', 'item_id'], ['equipe']);
            }
        }
        foreach (array_diff($existingArticles, $validatedIds) as $gone) {
            eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND item_id = ? AND categorie = 'article'", [$uid, $gone]);
        }
    }
    return true;
}

/**
 * La matière et la classe d'une ligne de progression sont-elles plausibles ? Le client construit la clé avec
 * l'identifiant OU le libellé en minuscules de la matière (`js/db.js` `_progressKey`, ex. « mathématiques »,
 * « histoire-géographie », « arts & musique », « sns (sciences numériques) »). On ne refuse donc JAMAIS sur
 * la comparaison au catalogue : contrôle de FORMAT (lettres Unicode, chiffres, espaces, tirets, apostrophes,
 * quelques signes) et plafond du nombre de lignes par compte (EQ_MAX_PROGRESS_ROWS, voir eq_save_progress).
 * La classe, elle, doit exister dans le catalogue SQL quand il est chargé (identifiants courts, stables).
 */
function eq_progress_target_known(string $matiere, string $niveau): bool
{
    static $levels = null;
    if (mb_strlen($matiere, 'UTF-8') > 60 || preg_match('/^[\p{L}\p{M}\p{N} _\'’&.,()\/+:-]{1,60}$/u', $matiere) !== 1) {
        return false;
    }
    if ($levels === null) {
        $levels = [];
        if (function_exists('eq_catalog_get_levels')) {
            foreach (eq_catalog_get_levels(true) as $r) {
                $levels[(string)$r['id']] = true;
            }
        }
    }
    if (!$levels) {
        return preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau) === 1;
    }
    return isset($levels[$niveau]);
}

/**
 * Enregistre la progression d'une matière pour une classe (`eduquest_prog_<scope>_<matiere>_<niveau>`).
 * Impose côté serveur : saut maximal par sync (EQ_MAX_LEVEL_JUMP_PER_SYNC), continuité des niveaux
 * (niveau N-1 réussi avant N) et monotonie des étoiles (un élève ne peut pas réduire ses étoiles).
 *
 * @param int         $uid     Identifiant du joueur
 * @param string      $matiere Identifiant de matière (ex. 'maths', 'allemand')
 * @param string      $niveau  Identifiant de classe (ex. '6eme', 'terminale')
 * @param string|null $value   JSON `{ levels: { "1": { unlocked, stars }, ... } }` ou null (admin seul)
 * @param bool        $isAdmin Autorise les sauts / suppressions manuelles depuis admin.php
 * @return bool true si persisté, false si rejeté
 */
function eq_save_progress(int $uid, string $matiere, string $niveau, ?string $value, bool $isAdmin = false, bool $isGuestMigration = false): bool
{
    $matiere = eq_str_sub(trim($matiere), 0, 100);
    $niveau = eq_str_sub(trim($niveau), 0, 50);
    if ($matiere === '' || $niveau === '' || preg_match('/[\x00-\x1F]/', $matiere . $niveau)) {
        return false;
    }
    if ($value === null) {
        if (!$isAdmin) {
            return false; // Un élève ne peut pas supprimer sa progression via API sync
        }
        eq_query('DELETE FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ?', [$uid, $matiere, $niveau]);
        return true;
    }
    // V-17 : matière et classe doivent exister dans le catalogue (aucune ligne de progression inventée)
    if (!$isAdmin && !eq_progress_target_known($matiere, $niveau)) {
        return false;
    }
    if (strlen($value) > 65536) {
        return false;
    }
    $data = json_decode($value, true);
    if (!is_array($data) || !isset($data['levels']) || !is_array($data['levels'])) {
        return false;
    }

    $existing = [];
    $maxExistingUnlocked = 1;
    foreach (
        eq_query(
            'SELECT niveau_num, etoiles, debloque, termine_le FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ?',
            [$uid, $matiere, $niveau]
        )->fetchAll() as $r
    ) {
        $num = (int)$r['niveau_num'];
        $existing[$num] = $r;
        if ((int)$r['debloque'] === 1 && $num > $maxExistingUnlocked) {
            $maxExistingUnlocked = $num;
        }
    }

    $levelsRaw = $data['levels'];
    ksort($levelsRaw, SORT_NUMERIC);

    $wanted = [];
    foreach ($levelsRaw as $num => $lvl) {
        $n = (int)$num;
        if ($n < 1 || $n > EQ_MAX_LEVEL || !is_array($lvl)) {
            continue;
        }
        // Anti-triche saut de niveaux : empêche un élève de débloquer le niveau 100 d'un seul coup
        // (en migration invité unique à l'inscription, la continuité 1→N reste strictement exigée)
        if (!$isAdmin && !$isGuestMigration && $n > $maxExistingUnlocked + EQ_MAX_LEVEL_JUMP_PER_SYNC) {
            continue;
        }
        $stars = max(0, min(3, (int)($lvl['stars'] ?? 0)));
        $unlocked = !empty($lvl['unlocked']) || $stars > 0;
        if ($unlocked) {
            // Vérifie la continuité : pour débloquer ou gagner des étoiles au niveau N>1, le niveau N-1 doit être réussi
            if (!$isAdmin && $n > 1) {
                $prevStars = isset($wanted[$n - 1])
                    ? $wanted[$n - 1]['stars']
                    : (isset($existing[$n - 1]) ? (int)$existing[$n - 1]['etoiles'] : 0);
                if ($prevStars <= 0 && !isset($existing[$n])) {
                    continue;
                }
            }
            $wanted[$n] = ['stars' => $stars, 'unlocked' => 1];
        }
    }

    // Plafond de lignes de progression par compte (le contrôle de matière est un contrôle de format)
    if (!$isAdmin && !$existing && $wanted
        && (int)eq_query('SELECT COUNT(*) FROM progression WHERE joueur_id = ?', [$uid])->fetchColumn() >= EQ_MAX_PROGRESS_ROWS) {
        return false;
    }

    $now = eq_now();
    foreach ($wanted as $n => $w) {
        if (isset($existing[$n])) {
            $old = $existing[$n];
            // Un joueur ne peut pas baisser frauduleusement ses étoiles déjà enregistrées (monotone)
            $finalStars = $isAdmin ? $w['stars'] : max((int)$old['etoiles'], $w['stars']);
            if ((int)$old['etoiles'] !== $finalStars || (int)$old['debloque'] !== 1) {
                $termine = $old['termine_le'] ?: ($finalStars > 0 ? $now : null);
                eq_query(
                    'UPDATE progression SET etoiles = ?, debloque = 1, termine_le = ?, modifie_le = ? WHERE joueur_id = ? AND matiere = ? AND niveau = ? AND niveau_num = ?',
                    [$finalStars, $termine, $now, $uid, $matiere, $niveau, $n]
                );
            }
        } else {
            eq_query(
                'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le, modifie_le) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
                [$uid, $matiere, $niveau, $n, $w['stars'], $w['stars'] > 0 ? $now : null, $now]
            );
        }
    }
    if ($isAdmin) {
        foreach (array_diff_key($existing, $wanted) as $n => $_) {
            eq_query('DELETE FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ? AND niveau_num = ?', [$uid, $matiere, $niveau, $n]);
        }
    }
    return true;
}

/**
 * Enregistre l'état JSON des missions quotidiennes du joueur dans `quetes_journalieres`.
 *
 * @param int         $uid   Identifiant du joueur
 * @param string|null $value JSON des quêtes du jour (ou null pour purge)
 * @return bool true si enregistré, false si payload invalide ou trop volumineux (> 32 Ko)
 */
function eq_save_quests(int $uid, ?string $value): bool
{
    if ($value === null) {
        eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ?', [$uid]);
        return true;
    }
    if (strlen($value) > 32768) {
        return false;
    }
    $data = json_decode($value, true);
    if (!is_array($data)) {
        return false;
    }
    // SÉCURITÉ : la date de la ligne est imposée par le serveur (jour courant). Une date fournie
    // par le client permettait de créer une ligne de 32 Ko par date inventée (saturation de la
    // base) ou d'épingler une date future. On tolère seulement la veille (synchro après minuit).
    $today = date('Y-m-d');
    $yesterday = date('Y-m-d', time() - 86400);
    $clientDate = (isset($data['date']) && is_string($data['date'])) ? $data['date'] : '';
    $date = ($clientDate === $yesterday) ? $yesterday : $today;
    eq_upsert('quetes_journalieres', [
        'joueur_id'     => $uid,
        'date_quete'    => $date,
        'quetes_json'   => $value,
        'bonus_reclame' => !empty($data['bonusClaimed']) ? 1 : 0,
        'modifie_le'    => eq_now(),
    ], ['joueur_id', 'date_quete']);
    // Rétention : seules les 30 dernières journées de quêtes sont conservées par joueur
    eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ? AND date_quete < ?', [$uid, date('Y-m-d', time() - 30 * 86400)]);
    return true;
}

/**
 * Enregistre le stock de potions/boosters (`eduquest_boosters_<scope>`) dans `inventaire`.
 * Plafonne chaque pile à EQ_MAX_BOOSTER_STACK et limite les gains par synchronisation
 * à EQ_MAX_BOOSTER_GAIN_PER_SYNC pour les joueurs non-administrateurs.
 *
 * @param int         $uid     Identifiant du joueur
 * @param string|null $value   JSON `{ "boost-xp": 2, ... }` ou null pour vider
 * @param bool        $isAdmin Lève la limite de gain si true
 * @return bool true si enregistré, false si invalide
 */
function eq_save_boosters(int $uid, ?string $value, bool $isAdmin = false, bool $isGuestMigration = false): bool
{
    if ($value === null) {
        eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid]);
        return true;
    }
    if (strlen($value) > 16384) {
        return false;
    }
    $map = json_decode($value, true);
    if (!is_array($map)) {
        return false;
    }

    $existingRows = eq_query(
        "SELECT item_id, quantite FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'",
        [$uid]
    )->fetchAll();
    $existingMap = [];
    foreach ($existingRows as $r) {
        $existingMap[(string)$r['item_id']] = (int)$r['quantite'];
    }

    $keep = [];
    $totalGain = 0;
    foreach ($map as $id => $qty) {
        $id = (string)$id;
        if (!preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $id)) {
            continue;
        }
        $cleanQty = max(0, min(EQ_MAX_BOOSTER_STACK, (int)$qty));
        $oldQty = $existingMap[$id] ?? 0;
        if (!$isAdmin && $cleanQty > $oldQty) {
            $gain = $cleanQty - $oldQty;
            $maxBoosterGain = $isGuestMigration ? 25 : EQ_MAX_BOOSTER_GAIN_PER_SYNC;
            if ($totalGain + $gain > $maxBoosterGain) {
                error_log("[EDUQUEST anti-cheat] Gain de boosters suspect refusé pour joueur #$uid ($id: $oldQty -> $cleanQty)");
                $cleanQty = $oldQty;
            } else {
                $totalGain += $gain;
            }
        }
        $keep[] = $id;
        eq_upsert('inventaire', [
            'joueur_id' => $uid,
            'item_id' => $id,
            'categorie' => 'booster',
            'quantite' => $cleanQty,
            'equipe' => 0,
            'obtenu_le' => eq_now(),
        ], ['joueur_id', 'item_id'], ['categorie', 'quantite']);
    }
    foreach (array_diff(array_keys($existingMap), $keep) as $gone) {
        eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND item_id = ? AND categorie = 'booster'", [$uid, $gone]);
    }
    return true;
}

/**
 * Enregistre un bloc JSON structuré dans `donnees_joueur` (`streak`, `boosters_history`,
 * `attempts`, `adaptive`). Protège la table anti-triche `attempts` contre l'effacement élève
 * et borne les sauts de série (`EQ_MAX_STREAK_JUMP_PER_SYNC`) avant miroir dans `joueurs`.
 *
 * @param int         $uid     Identifiant du joueur
 * @param string      $cle     Clé de bloc (`streak` | `boosters_history` | `attempts` | `adaptive`)
 * @param string|null $value   Chaîne JSON (≤ 256 Ko) ou null pour suppression
 * @param bool        $isAdmin Autorise les opérations privilégiées (reset admin)
 * @return bool true si enregistré, false si refusé
 */
function eq_save_data(int $uid, string $cle, ?string $value, bool $isAdmin = false, bool $isGuestMigration = false): bool
{
    if ($value === null) {
        if (!$isAdmin && $cle === 'attempts') {
            // Un élève ne peut pas purger la table anti-triche des erreurs via sync
            return false;
        }
        eq_query('DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = ?', [$uid, $cle]);
        if ($cle === 'streak') {
            eq_query('UPDATE joueurs SET streak = 0 WHERE id = ?', [$uid]);
        }
        return true;
    }
    if (strlen($value) > 262144) { // 256 Ko max par bloc JSON joueur
        return false;
    }
    $decoded = json_decode($value, true);
    if ($decoded === null && trim($value) !== 'null') {
        return false;
    }
    if (!$isAdmin && $cle === 'attempts' && (!is_array($decoded) || $decoded === [])) {
        // Un élève ne peut pas non plus vider la table anti-triche via les chaînes "null" / "{}" / "[]"
        return false;
    }
    if ($cle === 'streak' && is_array($decoded)) {
        $oldRow = eq_query('SELECT streak, max_streak FROM joueurs WHERE id = ?', [$uid])->fetch();
        $oldStreak = $oldRow ? (int)$oldRow['streak'] : 0;
        $oldBest = $oldRow ? (int)$oldRow['max_streak'] : 0;
        $newCount = max(0, (int)($decoded['count'] ?? 0));
        $newBest = max(0, (int)($decoded['best'] ?? 0));
        if (!$isAdmin) {
            $maxStreakJump = $isGuestMigration ? 30 : EQ_MAX_STREAK_JUMP_PER_SYNC;
            if ($newCount - $oldStreak > $maxStreakJump) {
                $newCount = $oldStreak;
                $decoded['count'] = $newCount;
            }
            if ($newBest - $oldBest > $maxStreakJump) {
                $newBest = max($oldBest, $newCount);
                $decoded['best'] = $newBest;
            }
            $value = (string)json_encode($decoded, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }
        eq_upsert('donnees_joueur', ['joueur_id' => $uid, 'cle' => $cle, 'valeur' => $value, 'modifie_le' => eq_now()], ['joueur_id', 'cle']);
        eq_query('UPDATE joueurs SET streak = ?, max_streak = ? WHERE id = ?', [$newCount, max($newBest, $oldBest), $uid]);
        return true;
    }

    eq_upsert('donnees_joueur', ['joueur_id' => $uid, 'cle' => $cle, 'valeur' => $value, 'modifie_le' => eq_now()], ['joueur_id', 'cle']);
    return true;
}

/**
 * Persiste une clé de configuration globale réservée aux administrateurs
 * (`eduquest_admin_data`, `eduquest_admin_security` ou `eduquest_admin_audit`).
 * Préserve les clés API déjà stockées si le client renvoie le marqueur EQ_SECRET_MASK,
 * met à jour les tables miroirs lisibles (`configuration_site`, `configuration_ia`),
 * valide le format cryptographique du hash PIN et plafonne le journal d'audit à 100 entrées.
 *
 * @param string      $key   Nom de la clé globale
 * @param string|null $value JSON sérialisé ou null pour réinitialisation
 * @return bool true si enregistré, false si invalide
 */
function eq_save_admin_key(string $key, ?string $value): bool
{
    if ($key === 'eduquest_admin_data') {
        if ($value === null) {
            eq_set_global('admin_data', null);
            return true;
        }
        if (strlen($value) > EQ_MAX_API_BYTES_ADMIN) {
            return false;
        }
        $dataObj = json_decode($value, false);
        if (!($dataObj instanceof stdClass)) {
            return false;
        }
        $dataObj = eq_normalize_admin_data_objects($dataObj);

        // Préserve les clés API et jetons n8n existants si l'interface admin renvoie __SERVER_SECRET__
        $oldData = eq_get_global_json('admin_data');
        $oldKeysById = [];
        $oldTokensById = [];
        $oldBindingById = [];
        $oldGlobalN8nToken = (is_array($oldData) && !empty($oldData['aiConfig']['n8nAuthToken']) && is_string($oldData['aiConfig']['n8nAuthToken']))
            ? $oldData['aiConfig']['n8nAuthToken']
            : '';
        $oldAi = is_array($oldData) && is_array($oldData['aiConfig'] ?? null) ? $oldData['aiConfig'] : [];
        $oldGlobalBinding = eq_secret_binding(
            ($oldAi['generateWebhookUrl'] ?? '') . '|' . ($oldAi['validateWebhookUrl'] ?? ''),
            'n8n',
            $oldAi['n8nAuthHeader'] ?? ''
        );
        if (is_array($oldData) && isset($oldData['aiConfig']['providers']) && is_array($oldData['aiConfig']['providers'])) {
            foreach ($oldData['aiConfig']['providers'] as $op) {
                if (!is_array($op) || empty($op['id'])) {
                    continue;
                }
                $oid = (string)$op['id'];
                // Le secret reste lié à sa destination (endpoint + type + en-tête) : s'ils changent,
                // le masque __SERVER_SECRET__ ne restaure PLUS l'ancien secret (anti exfiltration de clé).
                $oldBindingById[$oid] = eq_secret_binding($op['endpoint'] ?? '', $op['type'] ?? '', $op['authHeader'] ?? '', $op['validateEndpoint'] ?? '');
                if (!empty($op['apiKey']) && is_string($op['apiKey'])) {
                    $oldKeysById[$oid] = $op['apiKey'];
                }
                if (!empty($op['authToken']) && is_string($op['authToken'])) {
                    $oldTokensById[$oid] = $op['authToken'];
                }
            }
        }
        if (isset($dataObj->aiConfig) && $dataObj->aiConfig instanceof stdClass) {
            if (isset($dataObj->aiConfig->n8nAuthToken) && (string)$dataObj->aiConfig->n8nAuthToken === EQ_SECRET_MASK) {
                $ac = $dataObj->aiConfig;
                $newGlobalBinding = eq_secret_binding(
                    (string)($ac->generateWebhookUrl ?? '') . '|' . (string)($ac->validateWebhookUrl ?? ''),
                    'n8n',
                    (string)($ac->n8nAuthHeader ?? '')
                );
                $dataObj->aiConfig->n8nAuthToken = hash_equals($oldGlobalBinding, $newGlobalBinding) ? $oldGlobalN8nToken : '';
            }
            if (isset($dataObj->aiConfig->providers) && is_array($dataObj->aiConfig->providers)) {
                foreach ($dataObj->aiConfig->providers as $np) {
                    if (!($np instanceof stdClass)) {
                        continue;
                    }
                    if (isset($np->type) && $np->type === 'make_webhook') {
                        $np->type = 'n8n_webhook';
                    }
                    $pid = isset($np->id) ? (string)$np->id : '';
                    $sameDest = isset($oldBindingById[$pid]) && hash_equals(
                        $oldBindingById[$pid],
                        eq_secret_binding((string)($np->endpoint ?? ''), (string)($np->type ?? ''), (string)($np->authHeader ?? ''), (string)($np->validateEndpoint ?? ''))
                    );
                    $sentKey = isset($np->apiKey) ? (string)$np->apiKey : '';
                    if ($sentKey === EQ_SECRET_MASK) {
                        $np->apiKey = ($sameDest && isset($oldKeysById[$pid])) ? $oldKeysById[$pid] : '';
                    }
                    $sentToken = isset($np->authToken) ? (string)$np->authToken : '';
                    if ($sentToken === EQ_SECRET_MASK) {
                        $np->authToken = ($sameDest && isset($oldTokensById[$pid])) ? $oldTokensById[$pid] : '';
                    }
                }
            }
        }
        $value = (string)json_encode($dataObj, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);

        eq_set_global('admin_data', $value);
        $data = json_decode($value, true);
        // Synchronisation push-safe vers les tables SQL dédiées (modifie_par_admin = 1)
        if (is_array($data) && function_exists('eq_catalog_sync_from_admin_data')) {
            eq_catalog_sync_from_admin_data($data);
        }
        return true;
    }

    if ($key === 'eduquest_admin_security') {
        if ($value === null) {
            eq_set_global('admin_security', null);
            return true;
        }
        $new = json_decode($value, true);
        if (!is_array($new)) {
            return false;
        }
        $old = eq_get_global_json('admin_security');
        $oldHash = is_array($old) ? (string)($old['pinHash'] ?? '') : '';
        $hash = (string)($new['pinHash'] ?? '');
        if ($hash === 'server') {
            $hash = $oldHash; // le navigateur ne connaît que le marqueur
        } elseif ($hash !== '' && $hash !== $oldHash) {
            // Valide que le format du hash PIN est bien pbkdf2_ (jamais du texte brut). Le format
            // historique sh2_ (SHA-256 simple salé, trop rapide à casser) reste vérifiable s'il est
            // déjà stocké, mais n'est plus accepté pour un NOUVEAU code PIN.
            if (!preg_match('/^pbkdf2_[0-9a-f]{16,64}_[0-9a-f]{32,128}$/i', $hash)) {
                return false;
            }
            $_SESSION['pin_ok'] = true; // l'admin qui vient de définir le PIN est déjà authentifié
            $_SESSION['admin_last_active'] = time();
        }
        eq_set_global('admin_security', json_encode([
            'pinEnabled'        => !empty($new['pinEnabled']) && $hash !== '',
            'pinHash'           => $hash,
            'inactivityMinutes' => min(240, max(1, (int)($new['inactivityMinutes'] ?? 15))),
        ]));
        // La session de l'admin auteur du changement reste valide ; toutes les AUTRES sessions
        // déverrouillées avec l'ancien PIN (pin_ver différent) devront ressaisir le nouveau.
        if (!empty($_SESSION['pin_ok']) && function_exists('eq_admin_pin_version')) {
            $_SESSION['pin_ver'] = eq_admin_pin_version();
        }
        return true;
    }

    // eduquest_admin_audit : validation stricte et plafonnement
    if ($value === null) {
        eq_set_global('admin_audit', null);
        return true;
    }
    $decoded = json_decode($value, true);
    if (!is_array($decoded)) {
        return false;
    }
    $clean = [];
    foreach (array_slice($decoded, 0, 100) as $ev) {
        if (!is_array($ev)) {
            continue;
        }
        $clean[] = [
            'ts'     => eq_str_sub((string)($ev['ts'] ?? gmdate('Y-m-d\TH:i:s\Z')), 0, 40),
            'actor'  => eq_str_sub((string)($ev['actor'] ?? 'anonyme'), 0, 80),
            'action' => eq_str_sub((string)($ev['action'] ?? 'event'), 0, 40),
            'detail' => eq_str_sub((string)($ev['detail'] ?? ''), 0, 200),
        ];
    }
    eq_set_global('admin_audit', json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    return true;
}

/** Met à jour la table profils (workflow n8n) : user_id = id du joueur (tolère l'absence de la table n8n). */
function eq_sync_profil(int $uid): void
{
    try {
        $u = eq_query('SELECT username, niveau, filiere FROM joueurs WHERE id = ?', [$uid])->fetch();
        if (!$u) {
            return;
        }
        $prefs = json_encode([
            'username' => $u['username'],
            'niveau'   => $u['niveau'],
            'filiere'  => $u['filiere'],
        ], JSON_UNESCAPED_UNICODE);
        eq_upsert('profils', [
            'user_id'       => (string)$uid,
            'niveau_global' => $u['niveau'],
            'preferences'   => $prefs,
        ], ['user_id'], ['niveau_global', 'preferences']);
    } catch (Throwable $e) {
        // Table profils (n8n) facultative
    }
}

/* ---------------------------------------------------------------------------
   Membres (panneau d'administration)
   --------------------------------------------------------------------------- */

/**
 * Formate une ligne SQL `joueurs` pour le tableau Membres du panneau d'administration
 * en y adjoignant le nombre de succès débloqués (`dash_badges`).
 *
 * @param array $j Ligne issue de la table `joueurs`
 * @return array{email: string, username: string, role: string, created: ?string, niveau: string, filiere: string, xp: int, coins: int, badgesCount: int}
 */
function eq_member_row(array $j): array
{
    // Utilise la colonne jointe `badges_raw` si présente (évite toute requête N+1 lors du listing)
    $badges = array_key_exists('badges_raw', $j)
        ? $j['badges_raw']
        : eq_query("SELECT valeur FROM parametres WHERE joueur_id = ? AND cle = 'dash_badges'", [(int)$j['id']])->fetchColumn();
    $list = $badges ? json_decode((string)$badges, true) : [];
    return [
        'id'                 => (int)($j['id'] ?? 0),
        'email'              => $j['email'],
        'username'           => $j['username'],
        'role'               => function_exists('eq_normalize_role') ? eq_normalize_role($j['role'] ?? 'eleve') : ($j['role'] === 'admin' ? 'admin' : 'eleve'),
        'statut'             => (string)($j['statut'] ?? 'actif'),
        'motifSuspension'    => $j['motif_suspension'] ?? null,
        'mustChangePassword' => !empty($j['doit_changer_mdp']),
        'created'            => $j['cree_le'] ? date('c', strtotime((string)$j['cree_le'])) : null,
        'lastLogin'          => !empty($j['derniere_cnx']) ? date('c', strtotime((string)$j['derniere_cnx'])) : null,
        'niveau'             => $j['niveau'] ?: '6eme',
        'filiere'            => $j['filiere'] ?: 'generale',
        'xp'                 => (int)$j['xp'],
        'coins'              => (int)$j['coins'],
        'badgesCount'        => is_array($list) ? count($list) : 0,
    ];
}

/** Remise à zéro de la progression d'un joueur (le compte et ses options sont conservés). */
function eq_reset_progress(int $uid): void
{
    $startCoins = function_exists('eq_starting_coins') ? eq_starting_coins() : 30;
    eq_query('DELETE FROM progression WHERE joueur_id = ?', [$uid]);
    eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ?', [$uid]);
    eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid]);
    // La preuve de déclaration d'âge (RGPD) suit le compte, pas la progression
    eq_query("DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle <> 'rgpd_inscription'", [$uid]);
    foreach (['dash_xp' => '0', 'dash_coins' => (string)$startCoins, 'dash_badges' => '[]', 'dash_progress' => '{}', 'dash_total_score' => '0'] as $cle => $v) {
        eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => $cle, 'valeur' => $v, 'type_valeur' => 'string', 'modifie_le' => eq_now()], ['joueur_id', 'cle']);
    }
    eq_query('UPDATE joueurs SET xp = 0, coins = ?, streak = 0, max_streak = 0 WHERE id = ?', [$startCoins, $uid]);
}
