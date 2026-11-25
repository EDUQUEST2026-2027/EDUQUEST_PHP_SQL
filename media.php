<?php
/* =============================================================================
   MEDIA.PHP — Affiche une image stockée dans la table medias
   Utilisation : <img src="media.php?id=12">
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/includes/db.php';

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

// Une image n'est jamais modifiée (un nouvel envoi crée un nouvel id) : cache long
header('Content-Type: ' . $row['type_mime']);
header('Content-Length: ' . strlen((string)$row['donnees']));
header('Cache-Control: public, max-age=31536000, immutable');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'");
echo $row['donnees'];
