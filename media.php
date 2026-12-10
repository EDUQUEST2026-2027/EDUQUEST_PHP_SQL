<?php
/* =============================================================================
   MEDIA.PHP — EDUQUEST v2.1.2 — Service sécurisé d'images depuis la table `medias`
   -----------------------------------------------------------------------------
   Utilisation : <img src="media.php?id=12">
   Sécurité :
     - Validation stricte de l'entier `id` (>= 1)
     - Liste blanche des 4 types MIME image autorisés (PNG, JPEG, GIF, WebP)
     - En-têtes durcis : `nosniff`, `CSP: default-src 'none'; sandbox`,
       `Cross-Origin-Resource-Policy: same-origin` et cache immuable 1 an.
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/includes/db.php';

$cfg = eq_config();
if (empty($cfg['debug'])) {
    @ini_set('display_errors', '0');
}

$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$id) {
    http_response_code(404);
    exit;
}

// Vérifie le portail d'accès privé (si activé, seuls les admins et testeurs déverrouillés accèdent aux médias)
$gateActive = false;
try {
    $gateRaw = eq_query('SELECT valeur FROM configuration_globale WHERE cle = ?', ['site_gate'])->fetchColumn();
    $gateCfg = is_string($gateRaw) ? json_decode($gateRaw, true) : null;
    if (is_array($gateCfg) && !empty($gateCfg['enabled'])) {
        $gateActive = true;
        $allowedVisitor = false;
        if (!empty($_COOKIE['EDUQUESTSID']) && session_status() !== PHP_SESSION_ACTIVE) {
            @ini_set('session.use_strict_mode', '1');
            @ini_set('session.use_only_cookies', '1');
            @ini_set('session.cookie_httponly', '1');
            session_name('EDUQUESTSID');
            // Mêmes paramètres de cookie durcis que includes/bootstrap.php (HTTPS + proxy hébergeur)
            $isHttps = !empty($_SERVER['HTTPS']) && strtolower((string)$_SERVER['HTTPS']) !== 'off';
            if (!$isHttps) {
                $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '');
                $fromProxy = filter_var($remote, FILTER_VALIDATE_IP) !== false
                    && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
                if ($fromProxy) {
                    $isHttps = strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https'
                        || strtolower((string)($_SERVER['HTTP_X_FORWARDED_SSL'] ?? '')) === 'on';
                }
            }
            $secureCookie = $isHttps || (int)($_SERVER['SERVER_PORT'] ?? 0) === 443;
            if ($secureCookie) {
                @ini_set('session.cookie_secure', '1');
            }
            session_set_cookie_params([
                'lifetime' => 0,
                'path'     => '/',
                'secure'   => $secureCookie,
                'httponly' => true,
                'samesite' => 'Lax',
            ]);
            @session_start(['read_and_close' => true]);
        }
        if (!empty($_SESSION['uid']) && !empty($_SESSION['pwfp']) && is_string($_SESSION['pwfp'])) {
            $hasStatusCols = eq_column_exists('joueurs', 'statut');
            $cols = $hasStatusCols ? 'role, statut, password_hash' : 'role, password_hash';
            $uRow = eq_query("SELECT {$cols} FROM joueurs WHERE id = ? LIMIT 1", [(int)$_SESSION['uid']])->fetch();
            if ($uRow && (!$hasStatusCols || ($uRow['statut'] ?? 'actif') !== 'suspendu')) {
                $expectedFp = substr(hash('sha256', 'eq-pwfp|' . (string)$uRow['password_hash']), 0, 32);
                if (hash_equals($expectedFp, (string)$_SESSION['pwfp']) && strtolower(trim((string)$uRow['role'])) === 'admin') {
                    $allowedVisitor = true;
                }
            }
        }
        if (
            !$allowedVisitor
            && ($gateCfg['mode'] ?? 'code_or_admin') !== 'admin_only'
            && !empty($gateCfg['codeHash'])
            && !empty($_SESSION['eq_gate_unlocked'])
            && (int)($_SESSION['eq_gate_version'] ?? 0) === max(1, (int)($gateCfg['version'] ?? 1))
        ) {
            $allowedVisitor = true;
        }
        if (!$allowedVisitor) {
            http_response_code(503);
            header('Cache-Control: no-store, private');
            header('X-Robots-Tag: noindex, nofollow');
            exit;
        }
    }
} catch (Throwable $e) {
    // Échec fermé : si l'état du portail privé ne peut pas être lu, on ne sert pas le média
    http_response_code(503);
    header('Cache-Control: no-store, private');
    exit;
}

try {
    $row = eq_query('SELECT type_mime, donnees FROM medias WHERE id = ?', [$id])->fetch();
} catch (Throwable $e) {
    $row = false;
}

$allowed = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
if (!$row || !in_array($row['type_mime'], $allowed, true)) {
    http_response_code(404);
    exit;
}

$bytes = (string)$row['donnees'];

// Une image n'est jamais modifiée (un nouvel envoi crée un nouvel id) : cache long et en-têtes stricts
header_remove('X-Powered-By');
header('Content-Type: ' . $row['type_mime']);
header('Content-Length: ' . strlen($bytes));
header('Cache-Control: ' . ($gateActive ? 'private, no-store' : 'public, max-age=31536000, immutable'));
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Cross-Origin-Resource-Policy: same-origin');
header("Content-Security-Policy: default-src 'none'; sandbox");
echo $bytes;
