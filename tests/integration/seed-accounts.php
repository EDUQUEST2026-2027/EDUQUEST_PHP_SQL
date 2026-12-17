<?php
/* =============================================================================
   TESTS/INTEGRATION/SEED-ACCOUNTS.PHP — Comptes de test pour la CI
   -----------------------------------------------------------------------------
   Crée (ou réinitialise) un enseignant, un second enseignant et deux admins dans
   une base de TEST, avec le mot de passe passé en argument. Utilisé par
   .github/workflows/ci.yml avant tests/integration/api-smoke.js.

   Usage : php tests/integration/seed-accounts.php <mot-de-passe>
   Ne jamais lancer sur la base de production.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__, 2) . '/includes/db.php';

$password = (string)($argv[1] ?? '');
if (strlen($password) < 8) {
    fwrite(STDERR, "Usage : php tests/integration/seed-accounts.php <mot-de-passe>\n");
    exit(2);
}

$accounts = [
    ['ci-prof1@example.test', 'CiProf1', 'enseignant'],
    ['ci-prof2@example.test', 'CiProf2', 'enseignant'],
    ['ci-admin@example.test', 'CiAdmin', 'admin'],
    ['ci-admin2@example.test', 'CiAdmin2', 'admin'],
    ['ci-admin3@example.test', 'CiAdmin3', 'admin'], // double authentification (TOTP)
    ['ci-admin4@example.test', 'CiAdmin4', 'admin'], // réinitialise la double authentification d'un autre admin
];

$pdo = eq_pdo();
$hash = password_hash($password, PASSWORD_DEFAULT);
$st = $pdo->prepare(
    'INSERT INTO joueurs (email, username, password_hash, role) VALUES (?, ?, ?, ?) '
    . 'ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role)'
);
foreach ($accounts as [$email, $username, $role]) {
    $st->execute([$email, $username, $hash, $role]);
    echo "Compte de test prêt : {$username} ({$role})\n";
}
