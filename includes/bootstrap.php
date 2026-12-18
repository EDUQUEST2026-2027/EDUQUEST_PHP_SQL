<?php
/* =============================================================================
   BOOTSTRAP.PHP — EDUQUEST v3.4.0 — Point d'entrée serveur commun (pages & API)
   -----------------------------------------------------------------------------
   Chargé en tête de chaque page PHP et de chaque route api/*.php :
     1. Charge la couche SQL-first : db.php, security-log.php, accounts.php,
        catalog.php, n8n-client.php, state.php, questions.php et gate.php.
     2. Configure la session PHP durcie (EDUQUESTSID, HttpOnly, SameSite=Lax,
        Secure sous HTTPS, use_strict_mode) et génère/fait tourner le jeton CSRF.
     3. Envoie les en-têtes HTTP de sécurité (CSP, HSTS, X-Frame-Options: DENY,
        nosniff, COOP, Permissions-Policy, Cache-Control: no-store).
     4. Fournit l'authentification, le contrôle PIN / inactivité admin, les
        helpers de réponse JSON bornés en taille et le pont eq_head_bridge().
   ============================================================================= */

declare(strict_types=1);

// Masque les erreurs AVANT de charger les includes (une erreur fatale dans un include ou dans
// config.local.php ne doit jamais afficher de chemin / DSN). Réactivé plus bas si debug=true.
@ini_set('display_errors', '0');
@ini_set('display_startup_errors', '0');
@ini_set('log_errors', '1');
@ini_set('zend.exception_ignore_args', '1');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/security-log.php';
require_once __DIR__ . '/accounts.php';
require_once __DIR__ . '/catalog.php';
require_once __DIR__ . '/n8n-client.php';
require_once __DIR__ . '/state.php';
require_once __DIR__ . '/questions.php';
require_once __DIR__ . '/gate.php';
require_once __DIR__ . '/totp.php'; // double authentification admin (option)
require_once __DIR__ . '/teacher-policy.php'; // droits & limites de l'Espace Enseignant pilotés en admin
require_once __DIR__ . '/privacy.php'; // export, effacement complet, conservation (lot 6)
require_once __DIR__ . '/csp.php'; // CSP stricte en mode observation (Report-Only) et rapports (lot 8, V-14)

require_once __DIR__ . '/version.php'; // EQ_VERSION
const EQ_MAX_API_BYTES_USER = 524288;      // 512 Ko max par requête API élève
const EQ_MAX_API_BYTES_ADMIN = 4194304;    // 4 Mo max par requête API admin (configuration globale)
const EQ_SESSION_LIFETIME = 2592000;       // 30 jours glissants pour la session jeu (joueurs, enseignants, admins)
const EQ_REMEMBER_COOKIE = 'EDUQUEST_REM'; // Jeton persistant HttpOnly (restaure la session jeu, jamais le panneau admin)
const EQ_REMEMBER_GRACE_SECONDS = 20;     // Ancien validateur toléré après rotation (requêtes parallèles du même navigateur)

date_default_timezone_set('Europe/Paris');

// Masque les erreurs PHP brutes en production (évite la fuite de chemins / DSN)
$eqCfgBoot = eq_config();
if (!empty($eqCfgBoot['debug'])) {
    @ini_set('display_errors', '1');
}

// Journal d'erreurs lisible depuis le panneau admin (Système → Journal des erreurs PHP) :
// si l'hébergeur n'en définit pas, les erreurs vont dans storage/logs/php-errors.log (interdit en HTTP).
if (PHP_SAPI !== 'cli' && (string)ini_get('error_log') === '') {
    $eqLogDir = dirname(__DIR__) . '/storage/logs';
    if (is_dir($eqLogDir) && is_writable($eqLogDir)) {
        @ini_set('log_errors', '1');
        @ini_set('error_log', $eqLogDir . '/php-errors.log');
    }
    unset($eqLogDir);
}

// Filet de sécurité global : toute exception non interceptée est journalisée côté serveur et
// produit une réponse générique (jamais de trace, de requête SQL ni de DSN côté client).
if (PHP_SAPI !== 'cli') {
    set_exception_handler(static function (Throwable $e): void {
        error_log('[EDUQUEST] Exception non interceptée : ' . get_class($e) . ' — ' . $e->getMessage()
            . ' @ ' . $e->getFile() . ':' . $e->getLine());
        if (!headers_sent()) {
            http_response_code(500);
            header('Cache-Control: no-store');
        }
        $script = str_replace('\\', '/', (string)($_SERVER['SCRIPT_NAME'] ?? ''));
        if (str_contains($script, '/api/')) {
            if (!headers_sent()) {
                header('Content-Type: application/json; charset=utf-8');
            }
            echo '{"ok":false,"error":"Erreur interne du serveur."}';
        } else {
            echo 'Erreur interne du serveur.';
        }
    });
}

// Compression GZIP PHP de secours pour les réponses HTML / JSON si non gérée par Apache/zlib.output_compression
if (
    PHP_SAPI !== 'cli'
    && !headers_sent()
    && extension_loaded('zlib')
    && !ini_get('zlib.output_compression')
    && ob_get_level() === 0
    && stripos((string)($_SERVER['HTTP_ACCEPT_ENCODING'] ?? ''), 'gzip') !== false
) {
    @ob_start('ob_gzhandler');
}

/**
 * Détecte HTTPS, y compris derrière un reverse proxy (AlwaysData, Nginx, Cloudflare).
 * Les en-têtes X-Forwarded-* ne sont pris en compte que si la connexion directe provient
 * d'une IP privée/loopback (proxy de l'hébergeur), jamais d'un client Internet.
 */
function eq_is_https(): bool
{
    if (!empty($_SERVER['HTTPS']) && strtolower((string)$_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    $fromProxy = filter_var($remote, FILTER_VALIDATE_IP) !== false
        && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
    if ($fromProxy) {
        if (strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https') {
            return true;
        }
        if (strtolower((string)($_SERVER['HTTP_X_FORWARDED_SSL'] ?? '')) === 'on') {
            return true;
        }
    }
    return (int)($_SERVER['SERVER_PORT'] ?? 0) === 443;
}

/** Longueur UTF-8 sûre même sans l'extension mbstring. */
function eq_str_len(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
}

/** Découpe UTF-8 sûre même sans l'extension mbstring. */
function eq_str_sub(string $s, int $start, ?int $length = null): string
{
    if (function_exists('mb_substr')) {
        return $length === null ? mb_substr($s, $start, null, 'UTF-8') : mb_substr($s, $start, $length, 'UTF-8');
    }
    return $length === null ? substr($s, $start) : substr($s, $start, $length);
}

/**
 * V-26 : décide s'il faut rediriger HTTP -> HTTPS. Retourne l'URL cible ou null (ne rien faire).
 * Règles anti-boucle : jamais si UN indice indique déjà https (X-Forwarded-Proto, X-Forwarded-Ssl,
 * X-Forwarded-Scheme, HTTPS, port 443, REQUEST_SCHEME), quelle que soit l'IP (un faux en-tête ne profite
 * qu'à son auteur) ; seulement GET/HEAD ; jamais pour /api/ ; jamais pour localhost, une IP, .localhost, .test.
 * Derrière un proxy (REMOTE_ADDR public) sans en-tête « http » explicite : pas de redirection.
 */
function eq_https_redirect_target(array $server, array $cfg): ?string
{
    if (array_key_exists('forceHttps', $cfg) && !filter_var($cfg['forceHttps'], FILTER_VALIDATE_BOOLEAN)) {
        return null;
    }
    $fwd = strtolower(trim((string)($server['HTTP_X_FORWARDED_PROTO'] ?? '')));
    if (
        (!empty($server['HTTPS']) && strtolower((string)$server['HTTPS']) !== 'off')
        || str_contains($fwd, 'https')
        || strtolower(trim((string)($server['HTTP_X_FORWARDED_SSL'] ?? ''))) === 'on'
        || strtolower(trim((string)($server['HTTP_X_FORWARDED_SCHEME'] ?? ''))) === 'https'
        || strtolower((string)($server['REQUEST_SCHEME'] ?? '')) === 'https'
        || (int)($server['SERVER_PORT'] ?? 0) === 443
    ) {
        return null;
    }
    $method = strtoupper((string)($server['REQUEST_METHOD'] ?? 'GET'));
    if (!in_array($method, ['GET', 'HEAD'], true)) {
        return null;
    }
    $host = strtolower((string)preg_replace('/:\d+$/', '', trim((string)($server['HTTP_HOST'] ?? ''))));
    if (
        $host === '' || $host === 'localhost' || str_ends_with($host, '.localhost') || str_ends_with($host, '.test')
        || str_starts_with($host, '[') || filter_var($host, FILTER_VALIDATE_IP) !== false
        || preg_match('/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/', $host) !== 1
    ) {
        return null;
    }
    $remote = (string)($server['REMOTE_ADDR'] ?? '');
    $viaProxy = filter_var($remote, FILTER_VALIDATE_IP) !== false
        && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
    if ($viaProxy && $fwd !== 'http') {
        return null; // proxy sans information fiable sur le protocole
    }
    $uri = (string)($server['REQUEST_URI'] ?? '/');
    $uri = ($uri !== '' && $uri[0] === '/') ? (string)preg_replace('/[\x00-\x1F\x7F\s]+/', '', $uri) : '/';
    if (stripos((string)parse_url($uri, PHP_URL_PATH), '/api/') !== false) {
        return null; // les clients JSON ne suivent pas forcément les redirections
    }
    return 'https://' . $host . $uri;
}

function eq_enforce_https(): void
{
    if (PHP_SAPI === 'cli' || PHP_SAPI === 'cli-server' || headers_sent() || eq_is_https()) {
        return;
    }
    $target = eq_https_redirect_target($_SERVER, eq_config());
    if ($target === null) {
        return;
    }
    http_response_code(301);
    header('Location: ' . $target);
    header('Cache-Control: no-store');
    exit;
}

eq_enforce_https();

if (PHP_SAPI !== 'cli' && !defined('EQ_STATELESS_ENDPOINT') && session_status() !== PHP_SESSION_ACTIVE) {
    $secure = eq_is_https();
    $cookieLife = EQ_SESSION_LIFETIME;
    try {
        if (function_exists('eq_session_lifetime_seconds') && eq_db_ready()) {
            $cookieLife = eq_session_lifetime_seconds();
        }
    } catch (Throwable $e) {
        $cookieLife = EQ_SESSION_LIFETIME;
    }
    @ini_set('session.use_strict_mode', '1');
    @ini_set('session.use_only_cookies', '1');
    @ini_set('session.cookie_httponly', '1');
    @ini_set('session.gc_maxlifetime', (string)$cookieLife);
    @ini_set('session.cookie_lifetime', (string)$cookieLife);
    if ($secure) {
        @ini_set('session.cookie_secure', '1');
    }
    session_name('EDUQUESTSID');
    session_set_cookie_params([
        'lifetime' => $cookieLife,
        'path'     => '/',
        'secure'   => $secure,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
    // Fenêtre glissante : prolonge le cookie de session au plus une fois par heure
    if (!empty($_SESSION['uid']) && !headers_sent()) {
        $lastRef = (int)($_SESSION['sid_refreshed_at'] ?? 0);
        if ((time() - $lastRef) >= 3600) {
            $_SESSION['sid_refreshed_at'] = time();
            $life = $cookieLife;
            setcookie(session_name(), session_id(), [
                'expires'  => time() + $life,
                'path'     => '/',
                'secure'   => $secure,
                'httponly' => true,
                'samesite' => 'Lax',
            ]);
        }
    }
} elseif (session_status() !== PHP_SESSION_ACTIVE && !isset($_SESSION)) {
    $_SESSION = [];
}

/** Envoie les en-têtes de sécurité HTTP (pages HTML ou réponses API JSON). */
function eq_send_security_headers(bool $isApi = false): void
{
    if (PHP_SAPI === 'cli' || headers_sent()) {
        return;
    }
    header_remove('X-Powered-By');
    header('Cache-Control: no-store, no-cache, must-revalidate, private');
    header('Pragma: no-cache');
    header('X-Frame-Options: DENY');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    header('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    header('Cross-Origin-Opener-Policy: same-origin');
    header('X-Permitted-Cross-Domain-Policies: none');
    if (eq_is_https()) {
        header('Strict-Transport-Security: max-age=31536000; includeSubDomains');
    }
    if ($isApi) {
        header('X-Robots-Tag: noindex, nofollow');
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
        header_remove('Content-Security-Policy-Report-Only');
    } else {
        header(
            "Content-Security-Policy: default-src 'self'; "
                . "script-src 'self'; "
                . "style-src 'self' 'unsafe-inline'; "
                . "font-src 'self' data:; "
                . "img-src 'self' data: blob: https:; "
                . "media-src 'self'; "
                . "connect-src 'self' https:; "
                . "worker-src 'self'; "
                . "manifest-src 'self'; "
                . "object-src 'none'; "
                . "base-uri 'self'; "
                . "form-action 'self'; "
                . "frame-ancestors 'none'"
        );
        // Lot 8 (V-14) : CSP stricte en observation seulement (aucun blocage), voir includes/csp.php
        eq_csp_send_report_only_header();
    }
}

eq_send_security_headers(false);

if (empty($_SESSION['csrf']) || !is_string($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

// Portail d'accès privé (mode tests) : bloque les pages publiques et API non exemptées si actif
// (sauf point de collecte sans session ni donnée, ex. api/csp-report.php)
if (!defined('EQ_STATELESS_ENDPOINT')) {
    eq_gate_enforce();
}

/** Renouvelle le jeton CSRF (à appeler lors d'une connexion / déconnexion). */
function eq_rotate_csrf(): string
{
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
    return $_SESSION['csrf'];
}

/**
 * Échappe une valeur pour une sortie HTML UTF-8 sûre.
 *
 * @param mixed $value Valeur à échapper (scalaire, Stringable ou null)
 * @return string Chaîne échappée prête pour l'injection HTML
 */
function eq_e(mixed $value): string
{
    if ($value === null) {
        return '';
    }
    $str = (is_scalar($value) || $value instanceof Stringable) ? (string)$value : '';
    return htmlspecialchars($str, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/**
 * URL absolue (échappée HTML) d'un fichier du site, exigée par les balises de partage (og:image).
 * Repli sur le chemin relatif si l'en-tête Host est absent ou suspect.
 */
function eq_abs_url(string $path): string
{
    $host = (string)($_SERVER['HTTP_HOST'] ?? '');
    if (!preg_match('/^[A-Za-z0-9.\-]+(:\d{1,5})?$/', $host)) {
        return eq_e($path);
    }
    $dir = rtrim(str_replace('\\', '/', dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/'))), '/.');
    return eq_e((eq_is_https() ? 'https://' : 'http://') . $host . $dir . '/' . ltrim($path, '/'));
}

/** Retourne l'URL d'un asset statique local suffixée par `?v=EQ_VERSION-<mtime>` (invalidation instantanée du cache). */
function eq_asset(string $path): string
{
    $ver = EQ_VERSION;
    $full = dirname(__DIR__) . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, ltrim($path, '/'));
    $mtime = @filemtime($full);
    if (is_int($mtime) && $mtime > 0) {
        $ver .= '-' . $mtime;
    }
    return eq_e($path . '?v=' . $ver);
}

/** Vrai si la base est joignable ET installée (table joueurs présente). */
function eq_db_ready(): bool
{
    static $ready = null;
    if ($ready === null) {
        try {
            eq_pdo();
            $ready = eq_table_exists('joueurs');
        } catch (Throwable $e) {
            $ready = false;
        }
    }
    return $ready;
}

/** Normalise un rôle utilisateur parmi 'eleve', 'enseignant' et 'admin'. */
function eq_normalize_role(mixed $role): string
{
    $r = strtolower(trim((string)$role));
    if ($r === 'admin') {
        return 'admin';
    }
    if ($r === 'enseignant') {
        return 'enseignant';
    }
    return 'eleve';
}

/** Retourne la durée de persistance des sessions jeu en secondes (réglable 1..365 j dans Admin → Réglages). */
function eq_session_lifetime_seconds(): int
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }
    $days = 30;
    if (eq_db_ready() && function_exists('eq_site_config')) {
        try {
            $raw = eq_site_config('sessionDurationDays', 30);
            if (is_numeric($raw)) {
                $days = min(365, max(1, (int)$raw));
            }
        } catch (Throwable $e) {
            $days = 30;
        }
    }
    $cached = $days * 86400;
    return $cached;
}

/**
 * Plafond ABSOLU d'une connexion « rester connecté », en secondes depuis la connexion d'origine
 * (réglage admin `sessionAbsoluteMaxDays`, 365 j par défaut, 30 à 730). Jamais inférieur à la durée glissante.
 */
function eq_session_absolute_max_seconds(): int
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }
    $days = 365;
    if (eq_db_ready() && function_exists('eq_site_config')) {
        try {
            $raw = eq_site_config('sessionAbsoluteMaxDays', 365);
            if (is_numeric($raw)) {
                $days = min(730, max(30, (int)$raw));
            }
        } catch (Throwable $e) {
            $days = 365;
        }
    }
    $cached = max($days * 86400, eq_session_lifetime_seconds());
    return $cached;
}

/** Calcule l'empreinte de révocation du hash de mot de passe d'un joueur. */
function eq_password_fingerprint(string $passwordHash): string
{
    return substr(hash('sha256', 'eq-pwfp|' . $passwordHash), 0, 32);
}

/**
 * Retourne la clé secrète HMAC-SHA256 dédiée aux cookies persistants `EDUQUEST_REM`.
 * Auto-générée une seule fois (256 bits) dans `configuration_globale` (`remember_secret`),
 * jamais exposée au client, et combinée à la configuration DB en poivre.
 * Permet des sessions persistantes sans table SQL supplémentaire.
 */
function eq_remember_secret(): string
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }
    if (!eq_db_ready() || !function_exists('eq_get_global_raw')) {
        return '';
    }
    $cfg = eq_config();
    $pepper = (string)($cfg['host'] ?? '') . '|' . (string)($cfg['database'] ?? '') . '|'
        . (string)($cfg['username'] ?? '') . '|' . (string)($cfg['password'] ?? '');
    $stored = '';
    try {
        $raw = eq_get_global_raw('remember_secret');
        if (is_string($raw) && preg_match('/^[a-f0-9]{64}$/', $raw) === 1) {
            $stored = $raw;
        } elseif (function_exists('eq_set_global')) {
            $stored = bin2hex(random_bytes(32));
            eq_set_global('remember_secret', $stored);
        }
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Clé remember_secret indisponible : ' . $e->getMessage());
        return '';
    }
    if ($stored === '') {
        return '';
    }
    $cached = hash_hmac('sha256', 'eq-rem-v2|' . $stored, $pepper);
    return $cached;
}

/** Envoie ou efface le cookie persistant `EDUQUEST_REM` (HttpOnly, SameSite=Lax). */
function eq_set_remember_cookie_header(string $value, int $expires): void
{
    if (PHP_SAPI === 'cli' || headers_sent()) {
        return;
    }
    setcookie(EQ_REMEMBER_COOKIE, $value, [
        'expires'  => $expires,
        'path'     => '/',
        'secure'   => eq_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

/* ---------------------------------------------------------------------------
   Jetons persistants révocables `EDUQUEST_REM` (audit 17/12/2026, lot 5, V-06)
   ---------------------------------------------------------------------------
   Cookie = `selecteur:validateur` (12 + 32 octets aléatoires, hexadécimal). La table
   `sessions_appareils` ne stocke que le sélecteur et l'EMPREINTE SHA-256 du validateur :
   une lecture de la base ne permet pas de forger un cookie. Chaque restauration fait
   tourner le validateur ; la déconnexion supprime la ligne ; « déconnecter tous mes
   appareils », un changement ou une réinitialisation de mot de passe et une suspension
   suppriment toutes les lignes du compte. Expiration GLISSANTE : `sessionDurationDays`
   (réglage admin, 30 j par défaut, 365 max) prolongée à chaque restauration, avec un plafond
   ABSOLU depuis la connexion d'origine : `sessionAbsoluteMaxDays` (365 j par défaut, 30 à 730).
   Compatibilité : sans la table (migration non jouée), l'ancien cookie HMAC sans état
   (`v2:uid:exp:sig`) reste émis et accepté comme avant. Avec la table, un ancien cookie
   HMAC encore valide est accepté UNE seule fois puis converti au nouveau format
   (aucune déconnexion massive des élèves au déploiement).
   --------------------------------------------------------------------------- */

/** Vrai si la table des jetons persistants révocables `sessions_appareils` existe. */
function eq_remember_table_ready(): bool
{
    return eq_db_ready() && eq_table_exists('sessions_appareils');
}

/** Empreinte stockée en base pour un validateur de cookie (jamais le validateur lui-même). */
function eq_remember_validator_hash(string $validator): string
{
    return hash('sha256', 'eq-rem-v3|' . $validator);
}

/** Analyse le cookie `EDUQUEST_REM` courant : ['v3', selecteur, validateur], ['v2', brut] ou null. */
function eq_remember_parse_cookie(?string $raw = null): ?array
{
    $raw = $raw ?? (string)($_COOKIE[EQ_REMEMBER_COOKIE] ?? '');
    if (preg_match('/^([a-f0-9]{24}):([a-f0-9]{64})$/', $raw, $m) === 1) {
        return ['v3', $m[1], $m[2]];
    }
    if (preg_match('/^v2:[1-9][0-9]{0,10}:[1-9][0-9]{8,12}:[a-f0-9]{64}$/', $raw) === 1) {
        return ['v2', $raw];
    }
    return null;
}

/** Clé `kv_counters` marquant un ancien cookie HMAC déjà utilisé (converti ou déconnecté). */
function eq_remember_legacy_used_key(string $raw): string
{
    return 'eq_rem_v2_used:' . sha1($raw);
}

/** Génération de sessions du compte (`joueurs.generation_sessions`), ou null si la colonne manque. */
function eq_session_generation(int $uid): ?int
{
    if ($uid <= 0 || !eq_column_exists('joueurs', 'generation_sessions')) {
        return null;
    }
    try {
        $gen = eq_query('SELECT generation_sessions FROM joueurs WHERE id = ?', [$uid])->fetchColumn();
        return $gen === false ? null : (int)$gen;
    } catch (Throwable $e) {
        return null;
    }
}

/** Purge les jetons expirés : ceux du compte donné, plus une purge globale probabiliste (~1 %). */
function eq_remember_purge_expired(?int $uid = null): void
{
    if (!eq_remember_table_ready()) {
        return;
    }
    try {
        $now = eq_now();
        if ($uid !== null && $uid > 0) {
            eq_query('DELETE FROM sessions_appareils WHERE joueur_id = ? AND expire_le <= ?', [$uid, $now]);
        }
        if (mt_rand(1, 100) === 1) {
            eq_query('DELETE FROM sessions_appareils WHERE expire_le <= ?', [$now]);
        }
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Purge des jetons persistants échouée : ' . $e->getMessage());
    }
}

/**
 * Crée un jeton persistant pour l'appareil courant et envoie le cookie `selecteur:validateur`.
 * `$expiresAt` permet de conserver l'échéance d'un ancien cookie converti (jamais au-delà du plafond).
 */
function eq_remember_create_token(int $uid, string $passwordHash, ?int $expiresAt = null): bool
{
    $now = time();
    $cap = $now + eq_session_lifetime_seconds();
    $exp = $expiresAt !== null ? min($expiresAt, $cap) : $cap;
    if ($exp <= $now) {
        return false;
    }
    $selector = bin2hex(random_bytes(12));
    $validator = bin2hex(random_bytes(32));
    $ua = eq_str_sub(trim((string)preg_replace('/[\x00-\x1F\x7F]+/', ' ', (string)($_SERVER['HTTP_USER_AGENT'] ?? ''))), 0, 160);
    eq_query(
        'INSERT INTO sessions_appareils (joueur_id, selecteur, validateur_hash, empreinte_mdp, cree_le, dernier_usage_le, expire_le, user_agent) '
        . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [
            $uid,
            $selector,
            eq_remember_validator_hash($validator),
            eq_password_fingerprint($passwordHash),
            date('Y-m-d H:i:s', $now),
            date('Y-m-d H:i:s', $now),
            date('Y-m-d H:i:s', $exp),
            $ua !== '' ? $ua : null,
        ]
    );
    $cookieVal = $selector . ':' . $validator;
    $_COOKIE[EQ_REMEMBER_COOKIE] = $cookieVal;
    eq_set_remember_cookie_header($cookieVal, $exp);
    return true;
}

/** Oublie le jeton de l'appareil courant (ligne supprimée ; ancien cookie HMAC marqué comme utilisé). */
function eq_remember_forget_current(): void
{
    $parsed = eq_remember_parse_cookie();
    if ($parsed === null || !eq_db_ready()) {
        return;
    }
    try {
        if ($parsed[0] === 'v3' && eq_remember_table_ready()) {
            eq_query('DELETE FROM sessions_appareils WHERE selecteur = ?', [$parsed[1]]);
        } elseif ($parsed[0] === 'v2') {
            // Un ancien cookie HMAC ne peut pas être supprimé côté serveur : on le marque comme
            // utilisé jusqu'à son échéance (une copie volée devient inutilisable après la déconnexion).
            $expTs = (int)explode(':', $parsed[1])[2];
            if ($expTs > time()) {
                eq_counter_hit(eq_remember_legacy_used_key($parsed[1]), $expTs - time() + 3600);
            }
        }
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Révocation du jeton persistant courant échouée : ' . $e->getMessage());
    }
}

/**
 * Révoque TOUS les appareils d'un compte : supprime ses jetons persistants et incrémente sa
 * génération de sessions (les sessions PHP déjà ouvertes sur d'autres appareils et les anciens
 * cookies HMAC tombent à leur prochaine requête). Avec `$keepCurrentSession`, la session courante
 * (si elle appartient à ce compte) reste ouverte. Retourne le nombre de jetons supprimés.
 */
function eq_revoke_all_devices(int $uid, bool $keepCurrentSession = false): int
{
    if ($uid <= 0 || !eq_db_ready()) {
        return 0;
    }
    $deleted = 0;
    try {
        if (eq_remember_table_ready()) {
            $deleted = eq_query('DELETE FROM sessions_appareils WHERE joueur_id = ?', [$uid])->rowCount();
        }
        if (eq_column_exists('joueurs', 'generation_sessions')) {
            eq_query('UPDATE joueurs SET generation_sessions = generation_sessions + 1 WHERE id = ?', [$uid]);
            if ($keepCurrentSession && (int)($_SESSION['uid'] ?? 0) === $uid) {
                $_SESSION['sess_gen'] = eq_session_generation($uid);
            }
        }
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Révocation des appareils du compte #' . $uid . ' échouée : ' . $e->getMessage());
    }
    return $deleted;
}

/**
 * Émet le cookie persistant `EDUQUEST_REM` de l'appareil courant (restaure la session JEU,
 * jamais le panneau admin). Avec la table `sessions_appareils` : jeton révocable
 * `selecteur:validateur` (l'éventuel jeton précédent de cet appareil est remplacé).
 * Sans la table : ancien cookie HMAC sans état lié à l'empreinte du mot de passe (`pwfp`).
 */
function eq_issue_remember_cookie(int $uid, string $passwordHash): void
{
    if ($uid <= 0 || !eq_db_ready()) {
        return;
    }
    try {
        if (eq_remember_table_ready()) {
            eq_remember_forget_current();
            eq_remember_purge_expired($uid);
            eq_remember_create_token($uid, $passwordHash);
            return;
        }
        $secret = eq_remember_secret();
        if ($secret === '') {
            return;
        }
        $pwfp = eq_password_fingerprint($passwordHash);
        $expTs = time() + eq_session_lifetime_seconds();
        $sig = hash_hmac('sha256', "v2|{$uid}|{$expTs}|{$pwfp}", $secret);
        $cookieVal = "v2:{$uid}:{$expTs}:{$sig}";
        $_COOKIE[EQ_REMEMBER_COOKIE] = $cookieVal;
        eq_set_remember_cookie_header($cookieVal, $expTs);
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Émission cookie persistant échouée : ' . $e->getMessage());
    }
}

/**
 * Efface le cookie persistant `EDUQUEST_REM` de l'appareil courant et révoque son jeton en base.
 * Avec `$allDevices` et un identifiant de compte, révoque aussi tous les autres appareils du compte
 * (changement de mot de passe, suspension, suppression).
 */
function eq_clear_remember_cookie(?int $uid = null, bool $allDevices = false): void
{
    eq_remember_forget_current();
    if ($allDevices && $uid !== null && $uid > 0) {
        eq_revoke_all_devices($uid);
    }
    unset($_COOKIE[EQ_REMEMBER_COOKIE]);
    eq_set_remember_cookie_header('', time() - 3600);
}

/**
 * Restaure depuis un jeton `selecteur:validateur` (table `sessions_appareils`).
 * Retourne [uid, pwfp, authAt, génération] si le jeton est valide, sinon null.
 * Le validateur tourne à chaque usage ; l'ancien reste toléré EQ_REMEMBER_GRACE_SECONDS secondes
 * (requêtes parallèles d'un même navigateur), puis tout rejeu supprime le jeton (vol présumé).
 */
function eq_remember_restore_token(string $selector, string $validator): ?array
{
    $hasStatus = eq_column_exists('joueurs', 'statut');
    $hasGen = eq_column_exists('joueurs', 'generation_sessions');
    $row = eq_query(
        'SELECT s.id, s.joueur_id, s.validateur_hash, s.validateur_prec_hash, s.rotation_le, s.empreinte_mdp, s.cree_le, s.expire_le, '
        . 'j.password_hash' . ($hasStatus ? ', j.statut' : '') . ($hasGen ? ', j.generation_sessions' : '')
        . ' FROM sessions_appareils s JOIN joueurs j ON j.id = s.joueur_id WHERE s.selecteur = ? LIMIT 1',
        [$selector]
    )->fetch();
    if (!$row) {
        eq_clear_remember_cookie();
        return null;
    }
    $now = time();
    $id = (int)$row['id'];
    $uid = (int)$row['joueur_id'];
    $createdTs = (int)strtotime((string)$row['cree_le']);
    // Échéance glissante du jeton ET plafond absolu depuis la connexion d'origine
    if ((int)strtotime((string)$row['expire_le']) <= $now || $createdTs + eq_session_absolute_max_seconds() <= $now) {
        eq_query('DELETE FROM sessions_appareils WHERE id = ?', [$id]);
        eq_clear_remember_cookie();
        return null;
    }
    if (($row['statut'] ?? 'actif') === 'suspendu') {
        eq_clear_remember_cookie($uid, true);
        return null;
    }
    $curFp = eq_password_fingerprint((string)$row['password_hash']);
    if (!hash_equals((string)$row['empreinte_mdp'], $curFp)) {
        // Mot de passe changé par un autre chemin (phpMyAdmin, outils/create-admin.php…) : jeton caduc
        eq_query('DELETE FROM sessions_appareils WHERE id = ?', [$id]);
        eq_clear_remember_cookie();
        return null;
    }
    $result = [$uid, $curFp, $createdTs, $hasGen ? (int)$row['generation_sessions'] : null];
    $presented = eq_remember_validator_hash($validator);
    $nowSql = date('Y-m-d H:i:s', $now);

    if (hash_equals((string)$row['validateur_hash'], $presented)) {
        // Rotation du validateur (mise à jour conditionnelle : une seule requête concurrente gagne)
        $newValidator = bin2hex(random_bytes(32));
        // Prolongation glissante, plafonnée à la connexion d'origine + sessionAbsoluteMaxDays
        $newExpTs = min($now + eq_session_lifetime_seconds(), $createdTs + eq_session_absolute_max_seconds());
        $upd = eq_query(
            'UPDATE sessions_appareils SET validateur_prec_hash = validateur_hash, validateur_hash = ?, rotation_le = ?, dernier_usage_le = ?, expire_le = ? '
            . 'WHERE id = ? AND validateur_hash = ?',
            [eq_remember_validator_hash($newValidator), $nowSql, $nowSql, date('Y-m-d H:i:s', $newExpTs), $id, $presented]
        )->rowCount();
        if ($upd === 1) {
            $cookieVal = $selector . ':' . $newValidator;
            $_COOKIE[EQ_REMEMBER_COOKIE] = $cookieVal;
            eq_set_remember_cookie_header($cookieVal, $newExpTs);
        }
        // $upd === 0 : une requête parallèle vient de faire tourner le validateur ; elle a envoyé le
        // nouveau cookie au navigateur, celle-ci ne doit pas l'écraser.
        return $result;
    }
    $prev = (string)($row['validateur_prec_hash'] ?? '');
    if ($prev !== '' && hash_equals($prev, $presented)) {
        $rotatedTs = (int)strtotime((string)($row['rotation_le'] ?? ''));
        if ($rotatedTs > 0 && ($now - $rotatedTs) <= EQ_REMEMBER_GRACE_SECONDS) {
            // Requête partie en même temps que celle qui a fait tourner le validateur : tolérée,
            // sans renvoyer de cookie (le navigateur garde le nouveau validateur).
            return $result;
        }
        // Rejeu d'un validateur périmé : le cookie a probablement été copié. Jeton supprimé.
        eq_query('DELETE FROM sessions_appareils WHERE id = ?', [$id]);
        if (function_exists('eq_log_auth_event')) {
            eq_log_auth_event('session_restore', false, ['userId' => $uid, 'reason' => 'remember_token_replay']);
        }
        eq_clear_remember_cookie();
        return null;
    }
    eq_clear_remember_cookie();
    return null;
}

/**
 * Restaure silencieusement la session jeu (`$_SESSION['uid']` + `$_SESSION['pwfp']`)
 * depuis le cookie HttpOnly `EDUQUEST_REM` si la session PHP a expiré sur le serveur.
 *
 * SÉCURITÉ :
 * - Jeton révocable `selecteur:validateur` (voir eq_remember_restore_token) ; ancien cookie
 *   HMAC-SHA256 vérifié en temps constant (`hash_equals`) puis converti une seule fois.
 * - Nouvel identifiant de session (`session_regenerate_id(true)`) et nouveau jeton CSRF.
 * - Ne restaure JAMAIS `admin_panel_ok` ni `pin_ok` (le panneau admin reste verrouillé).
 * - Refuse tout compte inexistant, suspendu ou dont le mot de passe a changé (`pwfp`).
 */
function eq_try_restore_remember_session(): bool
{
    if (!empty($_SESSION['uid']) || !eq_db_ready()) {
        return false;
    }
    $raw = (string)($_COOKIE[EQ_REMEMBER_COOKIE] ?? '');
    if ($raw === '') {
        return false;
    }
    $parsed = eq_remember_parse_cookie($raw);
    if ($parsed === null || ($parsed[0] === 'v3' && !eq_remember_table_ready())) {
        eq_clear_remember_cookie();
        return false;
    }
    try {
        if ($parsed[0] === 'v3') {
            $res = eq_remember_restore_token($parsed[1], $parsed[2]);
            if ($res === null) {
                return false;
            }
            eq_remember_finalize_restore($res[0], $res[1], $res[2], $res[3]);
            return true;
        }
        return eq_remember_restore_legacy($raw);
    } catch (Throwable $e) {
        error_log('[EDUQUEST] Restauration cookie persistant échouée : ' . $e->getMessage());
        return false;
    }
}

/**
 * Ancien cookie HMAC sans état `v2:uid:exp:sig`. Sans la table `sessions_appareils`, comportement
 * historique (prolongation glissante). Avec la table : accepté UNE seule fois (marqueur dans
 * `kv_counters`), puis converti en jeton révocable qui garde l'échéance d'origine. Refusé si le
 * compte a révoqué ses appareils depuis le déploiement (`generation_sessions` > 0).
 */
function eq_remember_restore_legacy(string $raw): bool
{
    if (preg_match('/^v2:([1-9][0-9]{0,10}):([1-9][0-9]{8,12}):([a-f0-9]{64})$/', $raw, $m) !== 1) {
        eq_clear_remember_cookie();
        return false;
    }
    $uid = (int)$m[1];
    $expTs = (int)$m[2];
    $sig = $m[3];
    $nowTs = time();
    if ($expTs <= $nowTs) {
        eq_clear_remember_cookie();
        return false;
    }
    $secret = eq_remember_secret();
    if ($secret === '') {
        return false;
    }
    $tableReady = eq_remember_table_ready();
    $usedKey = eq_remember_legacy_used_key($raw);
    if (eq_counter_get($usedKey) > 0) {
        // Déjà converti ou déconnecté : on n'efface pas le cookie (une requête parallèle a pu
        // envoyer le nouveau jeton au navigateur).
        return false;
    }
    $hasStatusCols = eq_column_exists('joueurs', 'statut');
    $statusSel = $hasStatusCols ? 'statut' : "'actif' AS statut";
    $row = eq_query(
        "SELECT id, password_hash, {$statusSel} FROM joueurs WHERE id = ? LIMIT 1",
        [$uid]
    )->fetch();
    if (!$row || ($row['statut'] ?? 'actif') === 'suspendu') {
        eq_clear_remember_cookie();
        return false;
    }
    $curFp = eq_password_fingerprint((string)$row['password_hash']);
    $expected = hash_hmac('sha256', "v2|{$uid}|{$expTs}|{$curFp}", $secret);
    if (!hash_equals($expected, $sig)) {
        eq_clear_remember_cookie();
        return false;
    }
    $life = eq_session_lifetime_seconds();
    $gen = eq_session_generation($uid);
    if ($tableReady) {
        if ($gen !== null && $gen > 0) {
            eq_clear_remember_cookie(); // appareils révoqués après le déploiement du lot 5
            return false;
        }
        // Acceptation unique : le marqueur est posé AVANT la conversion (anti requêtes parallèles)
        if (eq_counter_hit($usedKey, $expTs - $nowTs + 3600) > 1) {
            return false;
        }
        if (!eq_remember_create_token($uid, (string)$row['password_hash'], $expTs)) {
            return false;
        }
        eq_remember_finalize_restore($uid, $curFp, max($nowTs - $life, $expTs - $life), $gen);
        return true;
    }

    // Mode historique (table absente) : prolongation glissante au plus une fois par heure
    if (($expTs - $nowTs) <= ($life - 3600)) {
        $newExpTs = $nowTs + $life;
        $newSig = hash_hmac('sha256', "v2|{$uid}|{$newExpTs}|{$curFp}", $secret);
        $newCookieVal = "v2:{$uid}:{$newExpTs}:{$newSig}";
        $_COOKIE[EQ_REMEMBER_COOKIE] = $newCookieVal;
        eq_set_remember_cookie_header($newCookieVal, $newExpTs);
    }
    eq_remember_finalize_restore($uid, $curFp, $nowTs, $gen);
    return true;
}

/**
 * Ouvre la session JEU restaurée : nouvel identifiant de session, nouveau jeton CSRF, compte,
 * empreinte du mot de passe, date de connexion d'origine (plafond absolu) et génération.
 * Ne restaure JAMAIS le panneau d'administration (ni `admin_panel_ok`, ni `pin_ok`).
 */
function eq_remember_finalize_restore(int $uid, string $fp, int $authAt, ?int $gen): void
{
    $nowTs = time();
    if (PHP_SAPI !== 'cli' && !headers_sent() && session_status() === PHP_SESSION_ACTIVE) {
        session_regenerate_id(true);
    }
    eq_rotate_csrf();
    unset($_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['admin_last_active']);
    $_SESSION['uid'] = $uid;
    $_SESSION['pwfp'] = $fp;
    $_SESSION['sid_refreshed_at'] = $nowTs;
    $_SESSION['auth_at'] = $authAt;
    if ($gen !== null) {
        $_SESSION['sess_gen'] = $gen;
    } else {
        unset($_SESSION['sess_gen']);
    }
    // Met à jour derniere_cnx pour que le suivi pédagogique (Analytics) voie le joueur actif
    eq_query('UPDATE joueurs SET derniere_cnx = ? WHERE id = ?', [eq_now(), $uid]);
    if (PHP_SAPI !== 'cli' && !headers_sent() && session_status() === PHP_SESSION_ACTIVE) {
        setcookie(session_name(), session_id(), [
            'expires'  => $nowTs + eq_session_lifetime_seconds(),
            'path'     => '/',
            'secure'   => eq_is_https(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }
}

/** Utilisateur connecté (ligne de la table joueurs) ou null. */
function eq_current_user(): ?array
{
    if (array_key_exists('eq_user_cache', $GLOBALS)) {
        return $GLOBALS['eq_user_cache'];
    }
    $GLOBALS['eq_user_cache'] = null;
    if (!eq_db_ready()) {
        return null;
    }
    if (empty($_SESSION['uid'])) {
        eq_try_restore_remember_session();
    }
    if (empty($_SESSION['uid'])) {
        return null;
    }
    $hasStatusCols = eq_column_exists('joueurs', 'statut');
    $cols = $hasStatusCols
        ? 'id, email, username, role, statut, motif_suspension, doit_changer_mdp, niveau, filiere, xp, coins, password_hash'
        : 'id, email, username, role, niveau, filiere, xp, coins, password_hash';
    $hasGenCol = eq_column_exists('joueurs', 'generation_sessions');
    if ($hasGenCol) {
        $cols .= ', generation_sessions';
    }
    $row = eq_query(
        "SELECT {$cols} FROM joueurs WHERE id = ?",
        [(int)$_SESSION['uid']]
    )->fetch();
    if (!$row) {
        unset($_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
        eq_clear_remember_cookie();
        return null;
    }
    if ($hasStatusCols && (($row['statut'] ?? 'actif') === 'suspendu')) {
        $suspendedId = (int)$row['id'];
        unset($_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
        eq_clear_remember_cookie($suspendedId, true);
        return null;
    }
    // Révocation des sessions : l'empreinte du hash de mot de passe est mémorisée en session ;
    // si le mot de passe change (par l'utilisateur ou un admin), toutes les autres sessions tombent.
    $fp = eq_password_fingerprint((string)$row['password_hash']);
    unset($row['password_hash']);
    if (!isset($_SESSION['pwfp']) || !is_string($_SESSION['pwfp'])) {
        $_SESSION['pwfp'] = $fp;
    } elseif (!hash_equals($_SESSION['pwfp'], $fp)) {
        unset($_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
        eq_clear_remember_cookie();
        return null;
    }
    // Lot 5 (V-06) : « déconnecter tous les appareils » (génération de sessions du compte) et
    // plafond ABSOLU de la connexion (sessionAbsoluteMaxDays après la connexion d'origine).
    $gen = $hasGenCol ? (int)($row['generation_sessions'] ?? 0) : null;
    unset($row['generation_sessions']);
    $authAt = (int)($_SESSION['auth_at'] ?? 0);
    if ($authAt <= 0) {
        $_SESSION['auth_at'] = $authAt = time(); // session ouverte avant le lot 5
    }
    $revoked = false;
    if ($gen !== null) {
        if (!isset($_SESSION['sess_gen'])) {
            // Session antérieure au lot 5 : adoptée tant qu'aucune révocation n'a eu lieu
            $revoked = $gen > 0;
            $_SESSION['sess_gen'] = $gen;
        } elseif ((int)$_SESSION['sess_gen'] !== $gen) {
            $revoked = true;
        }
    }
    if ($revoked || (time() - $authAt) > eq_session_absolute_max_seconds()) {
        unset($_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active'], $_SESSION['auth_at'], $_SESSION['sess_gen']);
        eq_clear_remember_cookie();
        return null;
    }
    $row['role'] = eq_normalize_role($row['role'] ?? 'eleve');
    $row['statut'] = (string)($row['statut'] ?? 'actif');
    $row['motif_suspension'] = $row['motif_suspension'] ?? null;
    $row['doit_changer_mdp'] = !empty($row['doit_changer_mdp']);
    $GLOBALS['eq_user_cache'] = $row;
    return $row;
}

/** Oublie l'utilisateur mis en cache (après connexion / déconnexion / modification dans la même requête). */
function eq_forget_user(): void
{
    unset($GLOBALS['eq_user_cache']);
}

/**
 * Projette une ligne `joueurs` vers son sous-ensemble public minimal (sans hash ni champs internes).
 *
 * @param array|null $user Ligne complète retournée par eq_current_user()
 * @return array{id: int, email: string, username: string, role: string}|null
 */
function eq_public_user(?array $user): ?array
{
    if (!$user) {
        return null;
    }
    return [
        'id'                 => (int)$user['id'],
        'email'              => $user['email'],
        'username'           => $user['username'],
        'role'               => eq_normalize_role($user['role'] ?? 'eleve'),
        'mustChangePassword' => !empty($user['doit_changer_mdp']),
    ];
}

/** Politique partagée de robustesse des mots de passe administrateurs. Retourne null si valide, sinon le message d'erreur. */
function eq_validate_admin_password(string $pw): ?string
{
    $weak = [
        'password1',
        'admin123',
        'admin1234',
        '12345678',
        'azerty12',
        'azerty123',
        'qwerty12',
        'eduquest1',
        'motdepasse1',
    ];
    if (strlen($pw) > EQ_PASSWORD_MAX_BYTES) {
        return 'Mot de passe trop long : 72 octets maximum (environ 72 caractères sans accents). Au-delà, la fin serait ignorée par le hachage.';
    }
    if (
        strlen($pw) < 8
        || !preg_match('/[A-Za-zÀ-ÿ]/u', $pw)
        || !preg_match('/[0-9]/', $pw)
        || in_array(strtolower($pw), $weak, true)
        || eq_password_is_common($pw)
    ) {
        return 'Mot de passe administrateur trop faible (8 caractères à 72 octets, au moins une lettre et un chiffre, pas un mot de passe courant).';
    }
    return null;
}

/** Un administrateur a-t-il activé un code PIN ? */
function eq_admin_pin_enabled(): bool
{
    $sec = eq_get_global_json('admin_security');
    return is_array($sec) && !empty($sec['pinEnabled']) && !empty($sec['pinHash']);
}

/** Délai d'inactivité admin configuré en secondes (1 à 240 min, défaut 15 min). */
function eq_admin_inactivity_seconds(): int
{
    $sec = eq_get_global_json('admin_security');
    $mins = is_array($sec) ? (int)($sec['inactivityMinutes'] ?? 15) : 15;
    $mins = min(240, max(1, $mins));
    return $mins * 60;
}

/** Empreinte de la configuration PIN courante (change à chaque nouveau PIN / activation / désactivation). */
function eq_admin_pin_version(): string
{
    $sec = eq_get_global_json('admin_security');
    $hash = is_array($sec) && !empty($sec['pinEnabled']) ? (string)($sec['pinHash'] ?? '') : '';
    return substr(hash('sha256', 'eq-pinver|' . $hash), 0, 16);
}

/**
 * Administrateur connecté ET panneau d'administration déverrouillé (non expiré par inactivité).
 *
 * SÉCURITÉ & EXPÉRIENCE :
 * - La session JEU (`$_SESSION['uid']`, `EDUQUEST_REM`) reste persistante 30 jours même pour un admin.
 * - Seul le déverrouillage du PANNEAU ADMIN (`admin_panel_ok`, `pin_ok`) expire après
 *   `eq_admin_inactivity_seconds()` (15 min par défaut, réglable 1–120 min dans les paramètres).
 * - À expiration, SEUL l'accès au panneau admin est verrouillé : l'admin reste connecté au jeu.
 * - Le minuteur est rafraîchi par les requêtes POST avec jeton CSRF vérifié (actions admin ou ping_admin).
 * - Un changement de PIN invalide immédiatement les panneaux déverrouillés avec l'ancien PIN.
 */
function eq_is_admin(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    if (!$user || $user['role'] !== 'admin') {
        return false;
    }
    if (empty($_SESSION['admin_panel_ok'])) {
        return false;
    }
    $timeout = eq_admin_inactivity_seconds();
    $now = time();
    if (empty($_SESSION['admin_last_active']) || ($now - (int)$_SESSION['admin_last_active']) > $timeout) {
        // Verrouille UNIQUEMENT le panneau d'administration : la session jeu ($_SESSION['uid']) reste intacte.
        if (!empty($GLOBALS['eq_csrf_verified']) || ($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
            unset($_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['admin_last_active']);
        }
        return false;
    }
    if (eq_admin_pin_enabled()) {
        if (empty($_SESSION['pin_ok'])) {
            return false;
        }
        if (!isset($_SESSION['pin_ver']) || !hash_equals((string)$_SESSION['pin_ver'], eq_admin_pin_version())) {
            if (!empty($GLOBALS['eq_csrf_verified']) || ($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
                unset($_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver']);
            }
            return false;
        }
    }
    if (!empty($GLOBALS['eq_csrf_verified'])) {
        $_SESSION['admin_last_active'] = $now;
    }
    return true;
}

/** Rôle admin en base (sans vérifier PIN / inactivité, sans effet de bord) : sert uniquement au dimensionnement. */
function eq_has_admin_role(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    return (bool)($user && eq_normalize_role($user['role'] ?? '') === 'admin');
}

/** Enseignant connecté et actif (rôle intermédiaire pédagogique). */
function eq_is_teacher(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    return (bool)($user && eq_normalize_role($user['role'] ?? '') === 'enseignant');
}

/**
 * Contrôle de capacité RBAC côté serveur.
 * - `admin` : accès complet à toutes les capacités.
 * - `enseignant` : accès aux capacités pédagogiques listées dans `$teacherCaps`
 *   (`teacher.panel` pour prof.php, matières, questions, signalements, statistiques,
 *   classes/groupes, consultation et aide des élèves). Le cloisonnement « uniquement
 *   ses propres classes » est appliqué ensuite par chaque route (voir
 *   `eq_teacher_owns_student()` et `eq_assert_teacher_student_access()`).
 *
 * @param string     $capability Nom de la capacité
 * @param array|null $user       Utilisateur courant (optionnel)
 * @return bool
 */
function eq_user_can(string $capability, ?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    if (!$user) {
        return false;
    }
    if (eq_is_admin($user)) {
        return true;
    }
    if (!eq_is_teacher($user)) {
        return false;
    }
    static $teacherCaps = [
        'teacher.panel'    => true,
        'subjects.manage'  => true,
        'questions.manage' => true,
        'reports.manage'   => true,
        'analytics.view'   => true,
        'classes.manage'   => true,
        'students.view'    => true,
        'students.help'    => true,
    ];
    return !empty($teacherCaps[$capability]);
}

/** Exige une capacité RBAC sur une route API ou répond immédiatement en HTTP 403. */
function eq_require_capability(string $capability): array
{
    $user = eq_current_user();
    if (!$user || !eq_user_can($capability, $user)) {
        eq_fail('Accès non autorisé pour votre rôle.', 403);
    }
    return $user;
}

/**
 * Vérifie qu'un élève appartient à au moins une classe gérée par l'enseignant donné.
 * Garantit le cloisonnement strict : un enseignant ne peut consulter ni aider un élève hors de ses classes.
 * Une invitation en attente (`classes_invitations`, V-04) ne compte PAS : seule une inscription
 * active dans `classes_membres` (acceptée, par code, compte créé par l'enseignant ou ajout admin).
 */
function eq_teacher_owns_student(int $teacherId, int $studentId): bool
{
    if ($teacherId <= 0 || $studentId <= 0) {
        return false;
    }
    if (!eq_table_exists('classes_groupes') || !eq_table_exists('classes_membres')) {
        return false;
    }
    $found = eq_query(
        'SELECT 1
         FROM classes_membres cm
         JOIN classes_groupes cg ON cg.id = cm.classe_id
         WHERE cm.joueur_id = ? AND cg.prof_id = ?
         LIMIT 1',
        [$studentId, $teacherId]
    )->fetchColumn();
    return $found !== false;
}

const EQ_TEACHER_EMAIL_LOOKUPS_PER_DAY = 200;

/**
 * Quota anti-énumération : chaque e-mail qu'un enseignant soumet (ajout à une classe, import par
 * lot, création de compte) révèle si un compte existe. On plafonne donc le nombre d'adresses
 * vérifiables par enseignant à EQ_TEACHER_EMAIL_LOOKUPS_PER_DAY sur 24 h glissantes.
 * Les administrateurs validés ne sont pas limités. Répond HTTP 429 si le quota est dépassé.
 */
function eq_teacher_consume_email_lookups(array $staff, int $count): void
{
    if ($count <= 0 || eq_is_admin($staff)) {
        return;
    }
    $key = 'eq_tch_lookup:' . (int)$staff['id'];
    // Quota réglable en admin (Réglages → Espace Enseignant), jamais au-delà de la constante historique
    $max = function_exists('eq_teacher_policy_cap')
        ? eq_teacher_policy_cap($staff, 'emailLookupsPerDay', EQ_TEACHER_EMAIL_LOOKUPS_PER_DAY)
        : EQ_TEACHER_EMAIL_LOOKUPS_PER_DAY;
    $used = function_exists('eq_counter_get') ? eq_counter_get($key) : 0;
    if ($used + $count > $max) {
        $left = max(0, $max - $used);
        eq_fail('Limite quotidienne atteinte : ' . $max
            . ' adresses e-mail vérifiables par 24 h (encore ' . $left . ' possible(s)). '
            . 'Utilisez le code de la classe pour inviter les autres élèves.', 429);
    }
    $now = time();
    try {
        eq_query('DELETE FROM kv_counters WHERE `key` = ? AND expires_at <= ?', [$key, $now]);
        eq_query(
            'INSERT INTO kv_counters (`key`, `value`, expires_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `value` = `value` + ?',
            [$key, $count, $now + 86400, $count]
        );
    } catch (Throwable $e) {
        for ($i = 0; $i < $count; $i++) {
            eq_counter_hit($key, 86400);
        }
    }
}

/**
 * Inscrit un élève dans une classe en mémorisant l'origine de l'inscription.
 *
 * SÉCURITÉ : `ajoute_par_prof = 1` signale qu'un enseignant a ajouté un compte EXISTANT par son
 * e-mail, sans consentement de l'élève. Ces inscriptions donnent accès au suivi mais pas aux
 * actions sensibles (mot de passe temporaire). Un élève qui rejoint ensuite avec le code de la
 * classe (`$byStaff = false`) efface ce marqueur. Depuis le lot 4 (V-04), un enseignant crée une
 * INVITATION (`eq_class_invitation_create`) au lieu d'appeler cette fonction, sauf si l'admin a
 * désactivé le réglage `teacherEmailAddRequiresConsent`. Toute inscription efface l'invitation.
 */
function eq_class_member_add(int $classeId, int $joueurId, bool $byStaff, ?string $now = null): void
{
    $now = $now ?? eq_now();
    if (!eq_column_exists('classes_membres', 'ajoute_par_prof')) {
        eq_query(
            'INSERT IGNORE INTO classes_membres (classe_id, joueur_id, rejoint_le) VALUES (?, ?, ?)',
            [$classeId, $joueurId, $now]
        );
        eq_class_invitation_forget($classeId, $joueurId);
        return;
    }
    if ($byStaff) {
        eq_query(
            'INSERT IGNORE INTO classes_membres (classe_id, joueur_id, rejoint_le, ajoute_par_prof) VALUES (?, ?, ?, 1)',
            [$classeId, $joueurId, $now]
        );
        eq_class_invitation_forget($classeId, $joueurId);
        return;
    }
    eq_query(
        'INSERT INTO classes_membres (classe_id, joueur_id, rejoint_le, ajoute_par_prof) VALUES (?, ?, ?, 0)
         ON DUPLICATE KEY UPDATE ajoute_par_prof = 0',
        [$classeId, $joueurId, $now]
    );
    eq_class_invitation_forget($classeId, $joueurId);
}

/**
 * Ajout par e-mail d'un compte élève EXISTANT par un enseignant : faut-il l'accord de l'élève ?
 * Réglage admin `teacherEmailAddRequiresConsent` (Admin → Réglages du site), ACTIVÉ par défaut
 * (audit 17/12/2026, V-04). Désactivé, on revient à l'ajout direct marqué `ajoute_par_prof = 1`.
 */
function eq_class_invitations_required(): bool
{
    $v = function_exists('eq_site_config') ? eq_site_config('teacherEmailAddRequiresConsent', true) : true;
    return !($v === false || $v === 0 || $v === '0' || $v === 'false');
}

/** Supprime l'éventuelle invitation en attente (élève devenu membre, invitation refusée ou annulée). */
function eq_class_invitation_forget(int $classeId, int $joueurId): void
{
    if (eq_table_exists('classes_invitations')) {
        eq_query('DELETE FROM classes_invitations WHERE classe_id = ? AND joueur_id = ?', [$classeId, $joueurId]);
    }
}

/**
 * Invite un élève existant dans une classe (V-04). L'inscription n'existe qu'après acceptation :
 * jusque-là, `eq_teacher_owns_student()` et toutes les requêtes sur `classes_membres` l'ignorent.
 *
 * @return string 'member' (déjà inscrit), 'pending' (invitation déjà en attente) ou 'invited'
 */
function eq_class_invitation_create(int $classeId, int $joueurId, int $invitedBy, bool $alignLevel, ?string $now = null): string
{
    if (!eq_table_exists('classes_invitations')) {
        // Échec FERMÉ : sans la table, on n'ajoute pas l'élève sans son accord
        eq_fail('Invitations indisponibles : exécutez la migration SQL (Système & SQL → Migrer).', 503);
    }
    $isMember = eq_query('SELECT 1 FROM classes_membres WHERE classe_id = ? AND joueur_id = ? LIMIT 1', [$classeId, $joueurId])->fetchColumn();
    if ($isMember !== false) {
        return 'member';
    }
    $st = eq_query(
        'INSERT IGNORE INTO classes_invitations (classe_id, joueur_id, invite_par, aligner_niveau, cree_le) VALUES (?, ?, ?, ?, ?)',
        [$classeId, $joueurId, $invitedBy > 0 ? $invitedBy : null, $alignLevel ? 1 : 0, $now ?? eq_now()]
    );
    return $st->rowCount() > 0 ? 'invited' : 'pending';
}

/**
 * Invitations en attente d'une classe, telles que l'enseignant peut les voir : pseudo et statut
 * uniquement (ni e-mail, ni identifiant de compte, ni donnée de progression).
 *
 * @return array<int, array{id: int, username: string, statut: string, inviteLe: string|null}>
 */
function eq_class_pending_invitations(int $classeId): array
{
    if (!eq_table_exists('classes_invitations')) {
        return [];
    }
    $rows = eq_query(
        'SELECT ci.id, j.username, ci.cree_le
         FROM classes_invitations ci
         JOIN joueurs j ON j.id = ci.joueur_id
         WHERE ci.classe_id = ?
         ORDER BY ci.cree_le DESC, ci.id DESC
         LIMIT 200',
        [$classeId]
    )->fetchAll();
    return array_map(static fn(array $r): array => [
        'id'       => (int)$r['id'],
        'username' => (string)$r['username'],
        'statut'   => 'en_attente',
        'inviteLe' => $r['cree_le'] ?? null,
    ], $rows);
}

/**
 * Validité du mot de passe INITIAL d'un compte créé par un enseignant, en heures (réglage admin
 * `initialPasswordTtlDays`, 30 jours par défaut, 1 à 365) : le compte peut être créé bien avant le premier cours.
 */
function eq_initial_password_ttl_hours(): int
{
    $raw = function_exists('eq_site_config') ? eq_site_config('initialPasswordTtlDays', 30) : 30;
    return (is_numeric($raw) ? min(365, max(1, (int)$raw)) : 30) * 24;
}

/** Durée de validité d'un mot de passe temporaire, en heures (réglage admin `tempPasswordTtlHours`, 72 h par défaut, 1 à 720). */
function eq_temp_password_ttl_hours(): int
{
    $raw = function_exists('eq_site_config') ? eq_site_config('tempPasswordTtlHours', 72) : 72;
    return is_numeric($raw) ? min(720, max(1, (int)$raw)) : 72;
}

/**
 * Pose la date d'expiration du mot de passe temporaire qui vient d'être généré (V-19).
 * Sans la colonne (migration non appliquée) : comportement antérieur, pas d'expiration.
 */
function eq_temp_password_set_expiry(int $uid, ?int $hours = null): void
{
    if ($uid > 0 && eq_column_exists('joueurs', 'mdp_temp_expire_le')) {
        eq_query(
            'UPDATE joueurs SET mdp_temp_expire_le = ? WHERE id = ?',
            [date('Y-m-d H:i:s', time() + ($hours ?? eq_temp_password_ttl_hours()) * 3600), $uid]
        );
    }
}

/** Efface la date d'expiration (mot de passe définitif choisi par l'utilisateur). */
function eq_temp_password_clear_expiry(int $uid): void
{
    if ($uid > 0 && eq_column_exists('joueurs', 'mdp_temp_expire_le')) {
        eq_query('UPDATE joueurs SET mdp_temp_expire_le = NULL WHERE id = ?', [$uid]);
    }
}

/** Le mot de passe temporaire de ce compte (doit_changer_mdp = 1) a-t-il expiré ? */
function eq_temp_password_expired(int $uid): bool
{
    if ($uid <= 0 || !eq_column_exists('joueurs', 'mdp_temp_expire_le') || !eq_column_exists('joueurs', 'doit_changer_mdp')) {
        return false;
    }
    $found = eq_query(
        'SELECT 1 FROM joueurs WHERE id = ? AND doit_changer_mdp = 1 AND mdp_temp_expire_le IS NOT NULL AND mdp_temp_expire_le < ? LIMIT 1',
        [$uid, eq_now()]
    )->fetchColumn();
    return $found !== false;
}

/**
 * Les deux classes ont-elles le même enseignant responsable (prof_id non nul et identique) ?
 * Sert à décider si le consentement d'une inscription peut suivre l'élève d'une classe à l'autre.
 */
function eq_classes_same_teacher(int $classeA, int $classeB): bool
{
    if ($classeA === $classeB) {
        return true;
    }
    $rows = eq_query('SELECT id, prof_id FROM classes_groupes WHERE id IN (?, ?)', [$classeA, $classeB])->fetchAll();
    if (count($rows) !== 2) {
        return false;
    }
    $a = (int)($rows[0]['prof_id'] ?? 0);
    return $a > 0 && $a === (int)($rows[1]['prof_id'] ?? 0);
}

/**
 * Copie l'inscription d'un élève d'une classe vers une autre en conservant son origine
 * (un ajout par e-mail reste un ajout par e-mail après transfert ou duplication).
 */
function eq_class_member_copy(int $fromClasseId, int $toClasseId, int $joueurId, ?string $now = null): void
{
    // Le consentement (code d'invitation) a été donné à UN enseignant : il ne suit l'élève que vers
    // une autre classe du même enseignant. Vers la classe d'un autre enseignant, l'inscription
    // copiée devient non consentie (ce dernier ne peut pas réinitialiser le mot de passe).
    $byStaff = !eq_classes_same_teacher($fromClasseId, $toClasseId);
    if (!$byStaff && eq_column_exists('classes_membres', 'ajoute_par_prof')) {
        $byStaff = (int)eq_query(
            'SELECT ajoute_par_prof FROM classes_membres WHERE classe_id = ? AND joueur_id = ? LIMIT 1',
            [$fromClasseId, $joueurId]
        )->fetchColumn() === 1;
    }
    if ($byStaff) {
        eq_class_member_add($toClasseId, $joueurId, true, $now);
        return;
    }
    eq_query(
        'INSERT IGNORE INTO classes_membres (classe_id, joueur_id, rejoint_le) VALUES (?, ?, ?)',
        [$toClasseId, $joueurId, $now ?? eq_now()]
    );
}

/**
 * Un enseignant peut-il effectuer une action sensible (mot de passe temporaire) sur cet élève ?
 * Oui seulement si l'élève est dans l'une de ses classes via une inscription consentie
 * (code d'invitation ou compte créé par l'enseignant). Un ajout par e-mail ou par un administrateur
 * (fiche élève) ne vaut pas consentement : l'administrateur peut toujours réinitialiser lui-même.
 */
function eq_teacher_trusts_student(int $teacherId, int $studentId): bool
{
    if (!eq_teacher_owns_student($teacherId, $studentId)) {
        return false;
    }
    // Échec FERMÉ : sans la colonne (migration non appliquée), on ne peut pas prouver le consentement
    if (!eq_column_exists('classes_membres', 'ajoute_par_prof')) {
        return false;
    }
    $found = eq_query(
        'SELECT 1
         FROM classes_membres cm
         JOIN classes_groupes cg ON cg.id = cm.classe_id
         WHERE cm.joueur_id = ? AND cg.prof_id = ? AND cm.ajoute_par_prof = 0
         LIMIT 1',
        [$studentId, $teacherId]
    )->fetchColumn();
    return $found !== false;
}

/**
 * Charge un compte élève et vérifie que le membre du personnel ($staff) a le droit d'y accéder :
 * - `admin` : accès autorisé à tout compte `eleve`.
 * - `enseignant` : accès autorisé uniquement si l'élève est inscrit dans l'une de ses classes.
 * Refuse systématiquement toute action ciblant un compte `admin` ou `enseignant`.
 */
function eq_assert_teacher_student_access(array $staff, int $studentId): array
{
    if ($studentId <= 0) {
        eq_fail('Identifiant élève invalide.', 400);
    }
    $hasStatus = eq_column_exists('joueurs', 'statut');
    $hasStreak = eq_column_exists('joueurs', 'streak');
    $hasMaxStreak = eq_column_exists('joueurs', 'max_streak');
    $colList = ['id', 'email', 'username', 'role'];
    if ($hasStatus) {
        $colList[] = 'statut';
        $colList[] = 'motif_suspension';
        $colList[] = 'doit_changer_mdp';
    }
    array_push($colList, 'niveau', 'filiere', 'xp', 'coins');
    $colList[] = $hasStreak ? 'streak' : '0 AS streak';
    $colList[] = $hasMaxStreak ? 'max_streak' : '0 AS max_streak';
    array_push($colList, 'cree_le', 'derniere_cnx');
    $cols = implode(', ', $colList);
    $student = eq_query("SELECT {$cols} FROM joueurs WHERE id = ? LIMIT 1", [$studentId])->fetch();
    if (!$student) {
        eq_fail('Élève introuvable.', 404);
    }
    if (eq_normalize_role($student['role'] ?? '') !== 'eleve') {
        eq_fail('Action autorisée uniquement sur un compte élève.', 403);
    }
    if (!eq_is_admin($staff)) {
        if (!eq_is_teacher($staff) || !eq_teacher_owns_student((int)$staff['id'], $studentId)) {
            eq_fail('Accès refusé : cet élève n\'appartient à aucune de vos classes.', 403);
        }
    }
    return $student;
}

/* ---------------------------------------------------------------------------
   Réponses JSON & lecture du corps des requêtes (routes api/*)
   --------------------------------------------------------------------------- */

/**
 * Émet une réponse HTTP JSON encodée en UTF-8 avec en-têtes de sécurité API puis termine le script.
 *
 * @param mixed $data   Charge utile sérialisable en JSON
 * @param int   $status Code de statut HTTP (200 par défaut)
 */
function eq_json($data, int $status = 200): never
{
    http_response_code($status);
    eq_send_security_headers(true);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

/**
 * Raccourci de réponse d'erreur JSON uniformisée `{ ok: false, error, ...extra }`.
 *
 * @param string $message Message d'erreur lisible par l'utilisateur
 * @param int    $status  Code HTTP d'erreur (400 par défaut)
 * @param array  $extra   Champs complémentaires optionnels (ex. ['loggedOut' => true])
 */
function eq_fail(string $message, int $status = 400, array $extra = []): never
{
    eq_json(['ok' => false, 'error' => $message] + $extra, $status);
}

/**
 * Formate une cellule CSV (RFC 4180) en neutralisant l'injection de formules tableur
 * (=, +, -, @, tabulation, saut de ligne, |, %), y compris après espaces/retours initiaux.
 */
function eq_csv_cell(mixed $value): string
{
    $s = (is_scalar($value) || $value instanceof Stringable) ? (string)$value : '';
    $s = str_replace(["\r\n", "\r"], "\n", $s);
    $triggers = ['=', '+', '-', '@', "\t", "\n", '|', '%'];
    $trimmed = ltrim($s, " \t\n\0\x0B");
    if ($s !== '' && (
        in_array($s[0], $triggers, true)
        || ($trimmed !== '' && in_array($trimmed[0], $triggers, true))
    )) {
        $s = "'" . $s;
    }
    return '"' . str_replace('"', '""', $s) . '"';
}

/** Corps JSON de la requête (tableau associatif), borné en taille pour éviter les DoS mémoire. */
function eq_input(?int $maxBytes = null): array
{
    static $input = null;
    static $rawLen = null;
    $limit = $maxBytes ?? (int)($GLOBALS['eq_api_max_bytes'] ?? EQ_MAX_API_BYTES_USER);
    if ($input === null) {
        $contentLen = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
        if ($contentLen > $limit) {
            eq_fail('Requête trop volumineuse.', 413);
        }
        $raw = file_get_contents('php://input', false, null, 0, $limit + 1);
        if ($raw === false) {
            $raw = '';
        }
        $rawLen = strlen($raw);
        if ($rawLen > $limit) {
            eq_fail('Requête trop volumineuse.', 413);
        }
        $decoded = $raw !== '' ? json_decode($raw, true) : null;
        $contentType = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? $_SERVER['HTTP_CONTENT_TYPE'] ?? ''));
        if (str_contains($contentType, 'application/json') && $raw !== '' && json_last_error() !== JSON_ERROR_NONE) {
            eq_fail('Corps JSON invalide.', 400);
        }
        $input = is_array($decoded) ? $decoded : $_POST;
    } elseif ($rawLen !== null && $rawLen > $limit) {
        eq_fail('Requête trop volumineuse.', 413);
    }
    return $input;
}

/** Vérifie le jeton CSRF (en-tête X-CSRF-Token, champ POST `csrf` ou corps JSON). */
function eq_require_csrf(?int $maxBytes = null): void
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN']
        ?? $_SERVER['REDIRECT_HTTP_X_CSRF_TOKEN']
        ?? ($_POST['csrf'] ?? null);
    if ($sent === null) {
        $csrfLimit = $maxBytes !== null ? min($maxBytes, EQ_MAX_API_BYTES_USER) : EQ_MAX_API_BYTES_USER;
        $sent = eq_input($csrfLimit)['csrf'] ?? '';
    }
    if (!is_string($sent) || $sent === '' || empty($_SESSION['csrf']) || !hash_equals((string)$_SESSION['csrf'], $sent)) {
        eq_fail('Session expirée : rechargez la page.', 419);
    }
    $GLOBALS['eq_csrf_verified'] = true;
}

/**
 * Défense en profondeur anti-CSRF : si le navigateur envoie un en-tête Origin, il doit
 * correspondre à l'hôte servi. (Le jeton CSRF reste la protection principale.)
 */
function eq_require_same_origin(): void
{
    $origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin === '' || $origin === 'null') {
        return; // absent (anciens navigateurs, requêtes même origine GET) : le jeton CSRF fait foi
    }
    $originHost = strtolower((string)parse_url($origin, PHP_URL_HOST));
    $originPort = parse_url($origin, PHP_URL_PORT);
    $host = strtolower((string)($_SERVER['HTTP_HOST'] ?? ''));
    $hostOnly = preg_replace('/:\d+$/', '', $host) ?? $host;
    $allowed = [$hostOnly];
    // Derrière le reverse proxy de l'hébergeur (REMOTE_ADDR privée), l'hôte public peut figurer
    // dans X-Forwarded-Host si le proxy réécrit Host.
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    if (filter_var($remote, FILTER_VALIDATE_IP) !== false
        && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false
        && !empty($_SERVER['HTTP_X_FORWARDED_HOST'])) {
        $fwd = strtolower(trim(explode(',', (string)$_SERVER['HTTP_X_FORWARDED_HOST'])[0]));
        $allowed[] = preg_replace('/:\d+$/', '', $fwd) ?? $fwd;
    }
    if ($originHost === '' || !in_array($originHost, $allowed, true)) {
        eq_fail('Origine de la requête refusée.', 403);
    }
    if ($originHost !== $hostOnly) {
        return; // hôte validé via X-Forwarded-Host : pas de comparaison de port avec Host interne
    }
    if ($originPort !== null && $originPort !== false && str_contains($host, ':') && !str_ends_with($host, ':' . $originPort)) {
        eq_fail('Origine de la requête refusée.', 403);
    }
}

/** Prépare une route d'API : en-têtes stricts, méthode POST, base prête, CSRF valide. */
function eq_api_init(?int $maxBytes = null): void
{
    eq_send_security_headers(true);
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        eq_fail('Méthode non autorisée.', 405);
    }
    eq_require_same_origin();
    if (!eq_db_ready()) {
        eq_fail('Base de données indisponible ou tables non créées (voir sql/schema.sql).', 503);
    }
    // 1. Contrôle CSRF AVANT tout appel à eq_is_admin() ou mutation de $_SESSION
    //    (en-tête/POST sans lecture illimitée de php://input, sinon lecture bornée à EQ_MAX_API_BYTES_USER).
    eq_require_csrf($maxBytes !== null ? min($maxBytes, EQ_MAX_API_BYTES_USER) : EQ_MAX_API_BYTES_USER);
    // 2. Le plafond admin n'est accordé qu'à un admin pleinement validé (PIN + inactivité) après CSRF.
    $isValidatedAdmin = eq_has_admin_role() && eq_is_admin();
    $limit = $maxBytes ?? ($isValidatedAdmin ? EQ_MAX_API_BYTES_ADMIN : EQ_MAX_API_BYTES_USER);
    if ($maxBytes !== null && $maxBytes > EQ_MAX_API_BYTES_USER && !$isValidatedAdmin) {
        $limit = EQ_MAX_API_BYTES_USER; // les routes « grand format » (upload) restent bornées pour les non-admins
    }
    $GLOBALS['eq_api_max_bytes'] = $limit;
    // 3. Contrôle de taille (413) et validité JSON (400) sous le plafond résolu.
    eq_input($limit);
    // 4. Mot de passe temporaire : tant qu'il n'est pas remplacé, seules les routes de compte répondent.
    eq_enforce_password_change();
}

/**
 * Bloque les routes API pour un compte dont le mot de passe temporaire doit être changé
 * (`joueurs.doit_changer_mdp = 1`, posé par un admin ou un enseignant). Seules restent
 * ouvertes les routes nécessaires pour changer de mot de passe ou se déconnecter.
 */
function eq_enforce_password_change(): void
{
    $script = basename(str_replace('\\', '/', (string)($_SERVER['SCRIPT_NAME'] ?? '')));
    if (in_array($script, ['auth.php', 'session.php', 'gate.php'], true)) {
        return;
    }
    $user = eq_current_user();
    if ($user && !empty($user['doit_changer_mdp'])) {
        eq_fail('Choisissez un nouveau mot de passe personnel avant de continuer.', 403, ['mustChangePassword' => true]);
    }
}

/** Horodatage serveur en millisecondes (sert à détecter une page en cache périmée). */
function eq_ms(): int
{
    return (int)round(microtime(true) * 1000);
}

/* ---------------------------------------------------------------------------
   Pages : injection de l'état serveur avant les scripts du jeu
   --------------------------------------------------------------------------- */

/**
 * À appeler dans le <head> de chaque page PHP ($withQuestions = true sur les pages de quiz).
 * Expose `window.EDUQUEST_SERVER` (mode SQL prioritaire ou secours JS, catalogue SQL,
 * utilisateur, état de jeu filtré sans secrets, jeton CSRF et questions publiques filtrées)
 * puis charge `js/server-sync.js`.
 *
 * SÉCURITÉ & PERFORMANCE :
 * - Les questions de `questions_bank` sont envoyées SANS bonne réponse ni explication :
 *   la correction s'effectue exclusivement côté serveur via `api/quiz.php`.
 * - Les paramètres `$onlySubject` et `$onlyLevel` permettent de ne charger que la matière
 *   ou la classe utile (ex. `map.php?matiere=maths`), réduisant fortement le poids HTML.
 * - Les clés API / webhooks / jetons n8n ne sont jamais exposés aux élèves ni aux visiteurs.
 *
 * @param bool        $withQuestions Inclure les questions publiques SQL dans le pont
 * @param string|null $onlySubject   Restreindre les questions à une matière (optionnel)
 * @param string|null $onlyLevel     Restreindre les questions à une classe (optionnel)
 * @param string      $scope         Portée d'hydratation ('minimal'|'menu'|'full') pour éviter requêtes et JSON inutiles
 * @return void
 */
function eq_head_bridge(bool $withQuestions = false, ?string $onlySubject = null, ?string $onlyLevel = null, string $scope = 'full'): void
{
    if (!in_array($scope, ['minimal', 'menu', 'full'], true)) {
        $scope = 'full';
    }
    if (!eq_db_ready()) {
        $fallbackJson = json_encode([
            'dbMode'             => 'fallback',
            'apiBase'            => '',
            'csrf'               => '',
            'user'               => null,
            'adminPanelUnlocked' => false,
            'state'              => new stdClass(),
            'catalog'            => null,
            'partialState'       => ($scope !== 'full'),
            'generatedAt'        => eq_ms(),
            'version'            => EQ_VERSION,
            'hasServerAi'        => false,
            'gate'               => null,
            'questions'          => [],
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
        // Lot 8 (V-14) : données JSON non exécutées + lecteur externe (aucun script inline)
        echo '<script type="application/json" id="eq-server-bridge">' . $fallbackJson . "</script>\n";
        echo '    <script src="' . eq_asset('js/core/safe-actions.js') . "\"></script>\n";
        echo '    <script src="' . eq_asset('js/core/server-bridge.js') . "\"></script>\n";
        if ($withQuestions) {
            echo '    <script src="' . eq_asset('js/core/question-expander.js') . "\"></script>\n";
            echo '    <script src="' . eq_asset('js/question-bank.js') . "\"></script>\n";
        }
        return;
    }
    $user = eq_current_user();
    $isAdmin = $user && eq_is_admin($user);
    $isFull = ($scope === 'full');
    $includeQuestions = $isFull && $withQuestions;
    $payload = [
        'dbMode'             => 'sql',
        'apiBase'            => 'api/',
        'csrf'               => $_SESSION['csrf'],
        'user'               => eq_public_user($user),
        'adminPanelUnlocked' => (bool)$isAdmin,
        'state'              => eq_build_state($user, $scope),
        'catalog'            => eq_catalog_public_payload($isAdmin, $scope),
        'partialState'       => !$isFull,
        'generatedAt'        => eq_ms(),
        'version'            => EQ_VERSION,
        'hasServerAi'        => $isFull ? eq_has_server_ai() : false,
        'gate'               => $isFull ? eq_gate_public_config($isAdmin) : null,
        // Questions publiques de questions_bank (SANS correct / accepted / exp) : servies par
        // questions-data.php (fichier JS cachable, ETag) au lieu d'être recopiées dans chaque page.
        'questions'          => [],
    ];
    $json = json_encode(
        $payload,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE
    );
    // Lot 8 (V-14) : l'état est un bloc JSON NON exécuté (JSON_HEX_TAG : aucun « </script> » possible),
    // lu par js/core/server-bridge.js qui définit window.EDUQUEST_SERVER (compatible CSP sans 'unsafe-inline').
    echo '<script type="application/json" id="eq-server-bridge">' . $json . "</script>\n";
    echo '    <script src="' . eq_asset('js/core/safe-actions.js') . "\"></script>\n";
    echo '    <script src="' . eq_asset('js/core/server-bridge.js') . "\"></script>\n";
    if ($includeQuestions) {
        // Script classique (bloquant) : les questions sont en place avant app.js, comme avant
        $qs = http_build_query(array_filter([
            'm' => $onlySubject,
            'l' => $onlyLevel,
            'h' => eq_bank_public_fingerprint($onlySubject, $onlyLevel),
        ], static fn($v) => $v !== null && $v !== ''));
        echo '    <script src="questions-data.php?' . eq_e($qs) . "\"></script>\n";
    }
    echo '    <script src="' . eq_asset('js/server-sync.js') . "\"></script>\n";
    if ($user && !empty($user['doit_changer_mdp'])) {
        // Mot de passe temporaire : fenêtre bloquante de changement obligatoire sur toutes les pages
        echo '    <script src="' . eq_asset('js/core/force-password.js') . "\" defer></script>\n";
    }
}
