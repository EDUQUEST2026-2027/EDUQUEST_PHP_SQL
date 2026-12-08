<?php
/* =============================================================================
   BOOTSTRAP.PHP — EDUQUEST v3.0.0 — Point d'entrée serveur commun (pages & API)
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

const EQ_VERSION = '3.0.0';
const EQ_MAX_API_BYTES_USER = 524288;      // 512 Ko max par requête API élève
const EQ_MAX_API_BYTES_ADMIN = 4194304;    // 4 Mo max par requête API admin (configuration globale)

date_default_timezone_set('Europe/Paris');

// Masque les erreurs PHP brutes en production (évite la fuite de chemins / DSN)
$eqCfgBoot = eq_config();
if (!empty($eqCfgBoot['debug'])) {
    @ini_set('display_errors', '1');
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

if (PHP_SAPI !== 'cli' && session_status() !== PHP_SESSION_ACTIVE) {
    $secure = eq_is_https();
    @ini_set('session.use_strict_mode', '1');
    @ini_set('session.use_only_cookies', '1');
    @ini_set('session.cookie_httponly', '1');
    if ($secure) {
        @ini_set('session.cookie_secure', '1');
    }
    session_name('EDUQUESTSID');
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => $secure,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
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
    } else {
        header(
            "Content-Security-Policy: default-src 'self'; "
                . "script-src 'self' 'unsafe-inline'; "
                . "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                . "font-src 'self' https://fonts.gstatic.com data:; "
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
    }
}

eq_send_security_headers(false);

if (empty($_SESSION['csrf']) || !is_string($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

// Portail d'accès privé (mode tests) : bloque les pages publiques et API non exemptées si actif
eq_gate_enforce();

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

/** Utilisateur connecté (ligne de la table joueurs) ou null. */
function eq_current_user(): ?array
{
    if (array_key_exists('eq_user_cache', $GLOBALS)) {
        return $GLOBALS['eq_user_cache'];
    }
    $GLOBALS['eq_user_cache'] = null;
    if (empty($_SESSION['uid']) || !eq_db_ready()) {
        return null;
    }
    $hasStatusCols = eq_column_exists('joueurs', 'statut');
    $cols = $hasStatusCols
        ? 'id, email, username, role, statut, motif_suspension, doit_changer_mdp, niveau, filiere, xp, coins, password_hash'
        : 'id, email, username, role, niveau, filiere, xp, coins, password_hash';
    $row = eq_query(
        "SELECT {$cols} FROM joueurs WHERE id = ?",
        [(int)$_SESSION['uid']]
    )->fetch();
    if (!$row) {
        unset($_SESSION['uid'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
        return null;
    }
    if ($hasStatusCols && (($row['statut'] ?? 'actif') === 'suspendu')) {
        unset($_SESSION['uid'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
        return null;
    }
    // Révocation des sessions : l'empreinte du hash de mot de passe est mémorisée en session ;
    // si le mot de passe change (par l'utilisateur ou un admin), toutes les autres sessions tombent.
    $fp = substr(hash('sha256', 'eq-pwfp|' . (string)$row['password_hash']), 0, 32);
    unset($row['password_hash']);
    if (!isset($_SESSION['pwfp']) || !is_string($_SESSION['pwfp'])) {
        $_SESSION['pwfp'] = $fp;
    } elseif (!hash_equals($_SESSION['pwfp'], $fp)) {
        unset($_SESSION['uid'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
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
    if (
        strlen($pw) < 8 || strlen($pw) > 128
        || !preg_match('/[A-Za-zÀ-ÿ]/u', $pw)
        || !preg_match('/[0-9]/', $pw)
        || in_array(strtolower($pw), $weak, true)
    ) {
        return 'Mot de passe administrateur trop faible (8 à 128 caractères, au moins une lettre et un chiffre).';
    }
    return null;
}

/** Un administrateur a-t-il activé un code PIN ? */
function eq_admin_pin_enabled(): bool
{
    $sec = eq_get_global_json('admin_security');
    return is_array($sec) && !empty($sec['pinEnabled']) && !empty($sec['pinHash']);
}

/** Délai d'inactivité admin configuré en secondes (1 à 120 min, défaut 15 min). */
function eq_admin_inactivity_seconds(): int
{
    $sec = eq_get_global_json('admin_security');
    $mins = is_array($sec) ? (int)($sec['inactivityMinutes'] ?? 15) : 15;
    $mins = min(120, max(1, $mins));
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
 * Administrateur connecté ET code PIN validé (et non expiré par inactivité côté serveur).
 *
 * SÉCURITÉ :
 * - Le délai d'inactivité s'applique AUSSI sans code PIN : à expiration, la session admin
 *   est fermée (reconnexion obligatoire) au lieu de rester valide indéfiniment.
 * - Le minuteur n'est rafraîchi que par une requête POST dont le jeton CSRF a été vérifié
 *   (une simple navigation ou une requête intersite ne prolonge plus la session admin).
 * - Un changement de PIN invalide les sessions déverrouillées avec l'ancien PIN.
 */
function eq_is_admin(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    if (!$user || $user['role'] !== 'admin') {
        return false;
    }
    $timeout = eq_admin_inactivity_seconds();
    $now = time();
    if (empty($_SESSION['admin_last_active'])) {
        $_SESSION['admin_last_active'] = $now;
    } elseif (($now - (int)$_SESSION['admin_last_active']) > $timeout) {
        unset($_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['admin_last_active']);
        if (!eq_admin_pin_enabled()) {
            // Sans PIN, la seule ré-authentification possible est le mot de passe : on déconnecte.
            unset($_SESSION['uid'], $_SESSION['pwfp']);
            eq_forget_user();
        }
        return false;
    }
    if (eq_admin_pin_enabled()) {
        if (empty($_SESSION['pin_ok'])) {
            return false;
        }
        if (!isset($_SESSION['pin_ver']) || !hash_equals((string)$_SESSION['pin_ver'], eq_admin_pin_version())) {
            unset($_SESSION['pin_ok'], $_SESSION['pin_ver']);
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

/** Personnel pédagogique ou administrateur (admin validé ou enseignant actif). */
function eq_is_staff(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    if (!$user) {
        return false;
    }
    return eq_is_admin($user) || eq_is_teacher($user);
}

/**
 * Contrôle de capacité RBAC côté serveur.
 * - `admin` : accès complet à toutes les capacités.
 * - `enseignant` : accès aux capacités pédagogiques (matières, questions, signalements,
 *   statistiques, classes/groupes, aperçu élève, consultation élèves).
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
        'subjects.manage'  => true,
        'questions.manage' => true,
        'reports.manage'   => true,
        'analytics.view'   => true,
        'classes.manage'   => true,
        'students.view'    => true,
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

/* ---------------------------------------------------------------------------
   Réponses JSON & lecture du corps des requêtes (routes api/*)
   --------------------------------------------------------------------------- */

/**
 * Émet une réponse HTTP JSON encodée en UTF-8 avec en-têtes de sécurité API puis termine le script.
 *
 * @param mixed $data   Charge utile sérialisable en JSON
 * @param int   $status Code de statut HTTP (200 par défaut)
 */
function eq_json($data, int $status = 200): void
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
function eq_fail(string $message, int $status = 400, array $extra = []): void
{
    eq_json(['ok' => false, 'error' => $message] + $extra, $status);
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
        ?? ($_POST['csrf'] ?? (eq_input($maxBytes)['csrf'] ?? ''));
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
        eq_fail('Base de données indisponible ou tables non créées (voir creation_tables.txt).', 503);
    }
    // Dimensionnement sans effet de bord (ne rafraîchit pas le minuteur admin avant le contrôle CSRF) ;
    // le plafond admin n'est accordé qu'à un admin pleinement validé (PIN + inactivité).
    $limit = $maxBytes ?? ((eq_has_admin_role() && eq_is_admin()) ? EQ_MAX_API_BYTES_ADMIN : EQ_MAX_API_BYTES_USER);
    if ($maxBytes !== null && $maxBytes > EQ_MAX_API_BYTES_USER && !(eq_has_admin_role() && eq_is_admin())) {
        $limit = EQ_MAX_API_BYTES_USER; // les routes « grand format » (upload) restent bornées pour les non-admins
    }
    $GLOBALS['eq_api_max_bytes'] = $limit;
    eq_require_csrf($limit);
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
            'dbMode'       => 'fallback',
            'apiBase'      => '',
            'csrf'         => '',
            'user'         => null,
            'state'        => new stdClass(),
            'catalog'      => null,
            'partialState' => ($scope !== 'full'),
            'generatedAt'  => eq_ms(),
            'version'      => EQ_VERSION,
            'hasServerAi'  => false,
            'questions'    => [],
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
        $verJs = json_encode('?v=' . EQ_VERSION, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        echo '<script>window.EDUQUEST_SERVER = ' . $fallbackJson
            . '; window.ensureFallbackQuestionBank = window.ensureFallbackQuestionBank || function(){'
            . 'if(window.QuestionBank)return Promise.resolve(window.QuestionBank);'
            . 'if(window.__eqFallbackBankP)return window.__eqFallbackBankP;'
            . 'var load=function(u){return new Promise(function(ok,ko){var s=document.createElement("script");s.src=u+' . $verJs . ';s.async=false;s.onload=ok;s.onerror=ko;(document.body||document.head).appendChild(s);});};'
            . 'window.__eqFallbackBankP=(typeof window.QuestionExpander==="undefined"?load("js/core/question-expander.js"):Promise.resolve())'
            . '.then(function(){return typeof window.QuestionBank==="undefined"?load("js/question-bank.js"):undefined;})'
            . '.then(function(){return window.QuestionBank||null;})'
            . '.catch(function(){window.__eqFallbackBankP=null;return null;});'
            . 'return window.__eqFallbackBankP;};'
            . " console.warn('[EDUQUEST] Base SQL indisponible : mode secours JS actif (sql/schema.sql).');</script>\n";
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
        'dbMode'       => 'sql',
        'apiBase'      => 'api/',
        'csrf'         => $_SESSION['csrf'],
        'user'         => eq_public_user($user),
        'state'        => eq_build_state($user, $scope),
        'catalog'      => eq_catalog_public_payload($isAdmin, $scope),
        'partialState' => !$isFull,
        'generatedAt'  => eq_ms(),
        'version'      => EQ_VERSION,
        'hasServerAi'  => $isFull ? eq_has_server_ai() : false,
        'gate'         => $isFull ? eq_gate_public_config($isAdmin) : null,
        // Questions publiques de questions_bank (SANS correct / accepted / exp)
        'questions'    => $includeQuestions ? eq_bank_questions_public($onlySubject, $onlyLevel) : [],
    ];
    $json = json_encode(
        $payload,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE
    );
    echo '<script>window.EDUQUEST_SERVER = ' . $json . ";</script>\n";
    echo '    <script src="' . eq_asset('js/server-sync.js') . "\"></script>\n";
}
