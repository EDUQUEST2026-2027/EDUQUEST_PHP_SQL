<?php
/* =============================================================================
   TESTS/INTEGRATION/TEMP-PASSWORD-EXPIRY.PHP — Aide de test (lot 4, V-19)
   -----------------------------------------------------------------------------
   Lit ou avance dans le passé l'expiration du mot de passe temporaire d'un
   compte de la base de TEST (aucun endpoint HTTP ne permet de le faire, et on
   ne veut pas attendre 72 h). Appelé par tests/integration/api-smoke.js avec
   les mêmes variables d'environnement EDUQUEST_DB_* que seed-accounts.php.

   Usage : php tests/integration/temp-password-expiry.php show   <email>
           php tests/integration/temp-password-expiry.php expire <email>
   Sortie : JSON {"expiresAt": "...", "secondsLeft": n} (null si pas d'expiration)
   Ne jamais lancer sur la base de production.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__, 2) . '/includes/db.php';
date_default_timezone_set('Europe/Paris'); // même fuseau que includes/bootstrap.php (dates écrites par l'API)

$mode = (string)($argv[1] ?? '');
$email = strtolower(trim((string)($argv[2] ?? '')));
if (!in_array($mode, ['show', 'expire'], true) || $email === '' || !str_ends_with($email, '@example.test')) {
    fwrite(STDERR, "Usage : php tests/integration/temp-password-expiry.php show|expire <email@example.test>\n");
    exit(2);
}

$pdo = eq_pdo();
if ($mode === 'expire') {
    $st = $pdo->prepare('UPDATE joueurs SET mdp_temp_expire_le = ? WHERE email = ? AND doit_changer_mdp = 1');
    $st->execute([date('Y-m-d H:i:s', time() - 60), $email]);
}
$st = $pdo->prepare('SELECT mdp_temp_expire_le FROM joueurs WHERE email = ?');
$st->execute([$email]);
$val = $st->fetchColumn();
$expiresAt = is_string($val) && $val !== '' ? $val : null;
echo json_encode([
    'expiresAt'   => $expiresAt,
    'secondsLeft' => $expiresAt !== null ? strtotime($expiresAt) - time() : null,
]), "\n";
