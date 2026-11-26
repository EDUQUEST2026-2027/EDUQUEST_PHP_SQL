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
header('Cache-Control: public, max-age=31536000, immutable');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Cross-Origin-Resource-Policy: same-origin');
header("Content-Security-Policy: default-src 'none'; sandbox");
echo $bytes;
