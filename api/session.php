<?php
/**
 * API/SESSION.PHP — EDUQUEST v3.0.0 — Reprise silencieuse de session & rafraîchissement CSRF
 *
 * Permet à un onglet resté ouvert longtemps (ex. mise en veille tablette / purge `/tmp` PHP)
 * de récupérer un jeton CSRF frais et de restaurer silencieusement la session jeu via le
 * cookie HttpOnly `EDUQUEST_REM` (sans jamais déverrouiller le panneau d'administration).
 *
 * SÉCURITÉ :
 * - Lecture seule (GET), aucune mutation serveur hormis la restauration transparente du cookie
 *   persistant déjà authentifié par `EDUQUEST_REM`.
 * - Aucun en-tête CORS : seul le même domaine (Same-Origin Policy) peut lire la réponse JSON.
 * - Cache-Control: no-store + X-Robots-Tag: noindex.
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_send_security_headers(true);

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($method !== 'GET' && $method !== 'POST') {
    eq_fail('Méthode non autorisée.', 405);
}

$user = eq_db_ready() ? eq_current_user() : null;
$allowed = eq_gate_is_allowed($user);
$isAdminUnlocked = (bool)($user && eq_is_admin($user));

eq_json([
    'ok'                 => true,
    'csrf'               => (string)($_SESSION['csrf'] ?? ''),
    'user'               => $allowed ? eq_public_user($user) : null,
    'adminPanelUnlocked' => $allowed && $isAdminUnlocked,
    'gateLocked'         => !$allowed,
    'serverTime'         => eq_ms(),
]);
