<?php
/* =============================================================================
   BOOTSTRAP.PHP — Chargé en tête de chaque page et de chaque route d'API
   - session PHP sécurisée + jeton CSRF
   - connexion à la base
   - utilisateur connecté, rôles et réponses JSON
   ============================================================================= */

declare(strict_types=1);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/accounts.php';
require_once __DIR__ . '/state.php';
require_once __DIR__ . '/questions.php';

const EQ_VERSION = '2.0.0';

date_default_timezone_set('Europe/Paris');

if (session_status() !== PHP_SESSION_ACTIVE) {
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    session_name('EDUQUESTSID');
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => $secure,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
}

// Les pages contiennent les données du joueur : pas de cache navigateur / proxy
if (!headers_sent()) {
    header('Cache-Control: no-store, private');
    header('X-Frame-Options: SAMEORIGIN');
    header('X-Content-Type-Options: nosniff');
}

if (empty($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

/** Échappement HTML. */
function eq_e($value): string
{
    return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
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
    $row = eq_query(
        'SELECT id, email, username, role, niveau, filiere, xp, coins FROM joueurs WHERE id = ?',
        [(int)$_SESSION['uid']]
    )->fetch();
    if (!$row) {
        unset($_SESSION['uid'], $_SESSION['pin_ok']);
        return null;
    }
    $row['role'] = $row['role'] === 'admin' ? 'admin' : 'eleve';
    $GLOBALS['eq_user_cache'] = $row;
    return $row;
}

/** Oublie l'utilisateur mis en cache (après connexion / déconnexion / modification dans la même requête). */
function eq_forget_user(): void
{
    unset($GLOBALS['eq_user_cache']);
}

function eq_public_user(?array $user): ?array
{
    if (!$user) {
        return null;
    }
    return [
        'id'       => (int)$user['id'],
        'email'    => $user['email'],
        'username' => $user['username'],
        'role'     => $user['role'] === 'admin' ? 'admin' : 'eleve',
    ];
}

/** Un administrateur a-t-il activé un code PIN ? */
function eq_admin_pin_enabled(): bool
{
    $sec = eq_get_global_json('admin_security');
    return is_array($sec) && !empty($sec['pinEnabled']) && !empty($sec['pinHash']);
}

/** Administrateur connecté ET code PIN validé si celui-ci est activé. */
function eq_is_admin(?array $user = null): bool
{
    $user = $user ?? eq_current_user();
    if (!$user || $user['role'] !== 'admin') {
        return false;
    }
    return !eq_admin_pin_enabled() || !empty($_SESSION['pin_ok']);
}

/* ---------------------------------------------------------------------------
   Réponses JSON & lecture du corps des requêtes (routes api/*)
   --------------------------------------------------------------------------- */

function eq_json($data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function eq_fail(string $message, int $status = 400, array $extra = []): void
{
    eq_json(['ok' => false, 'error' => $message] + $extra, $status);
}

/** Corps JSON de la requête (tableau associatif). */
function eq_input(): array
{
    static $input = null;
    if ($input === null) {
        $raw = file_get_contents('php://input') ?: '';
        $decoded = json_decode($raw, true);
        $input = is_array($decoded) ? $decoded : $_POST;
    }
    return $input;
}

/** Vérifie le jeton CSRF (en-tête X-CSRF-Token ou champ "csrf" du corps). */
function eq_require_csrf(): void
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? (eq_input()['csrf'] ?? '');
    if (!is_string($sent) || !hash_equals($_SESSION['csrf'], $sent)) {
        eq_fail('Session expirée : rechargez la page.', 419);
    }
}

/** Prépare une route d'API : méthode POST, base prête, CSRF valide. */
function eq_api_init(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        eq_fail('Méthode non autorisée.', 405);
    }
    if (!eq_db_ready()) {
        eq_fail('Base de données indisponible ou tables non créées (voir creation_tables.txt).', 503);
    }
    eq_require_csrf();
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
 * Expose window.EDUQUEST_SERVER (utilisateur, état de jeu lu en base, jeton CSRF)
 * puis charge js/server-sync.js qui hydrate le localStorage et renvoie
 * chaque modification vers api/sync.php.
 */
function eq_head_bridge(bool $withQuestions = false): void
{
    if (!eq_db_ready()) {
        echo "<script>console.warn('[EDUQUEST] Base de données indisponible : le jeu fonctionne en mode local (tables à créer avec creation_tables.txt).');</script>\n";
        return;
    }
    $user = eq_current_user();
    $payload = [
        'apiBase'     => 'api/',
        'csrf'        => $_SESSION['csrf'],
        'user'        => eq_public_user($user),
        'state'       => eq_build_state($user),
        'generatedAt' => eq_ms(),
        'version'     => EQ_VERSION,
        // Questions de la table questions_bank (pages de jeu uniquement)
        'questions'   => $withQuestions ? eq_bank_questions() : [],
    ];
    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_INVALID_UTF8_SUBSTITUTE);
    echo '<script>window.EDUQUEST_SERVER = ' . $json . ";</script>\n";
    echo "    <script src=\"js/server-sync.js\"></script>\n";
}
