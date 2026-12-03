<?php
/* =============================================================================
   API/SYNC.PHP — EDUQUEST v2.1.2 — Synchronisation client localStorage → MySQL
   -----------------------------------------------------------------------------
   Requête : POST JSON { csrf, changes: { "<clé eduquest_*>": "<valeur>" | null } }
   Réponse : { ok: true, applied: string[], ignored: string[], serverTime: int }
   Sécurité :
     - Authentification obligatoire + limitation de débit (60 req/min hors admin)
     - Plafond de clés par lot (50 élève / 200 admin)
     - Chaque clé est appliquée dans sa propre transaction PDO via eq_apply_change()
       qui vérifie la portée utilisateur et tous les invariants anti-triche.
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$user = eq_current_user();
if (!$user) {
    eq_fail('Non connecté.', 401, ['loggedOut' => true]);
}

$isAdmin = eq_is_admin($user);
$rlKey = 'eq_sync:' . (int)$user['id'];
if (!$isAdmin && eq_counter_hit($rlKey, 60) > 60) {
    eq_fail('Trop de synchronisations rapprochées. Réessayez dans un instant.', 429);
}

$changes = eq_input($isAdmin ? EQ_MAX_API_BYTES_ADMIN : EQ_MAX_API_BYTES_USER)['changes'] ?? null;
if (!is_array($changes)) {
    eq_fail('Format invalide.');
}

$maxKeys = $isAdmin ? 200 : 50;
if (count($changes) > $maxKeys) {
    eq_fail('Trop de clés dans une même synchronisation.', 413);
}

$applied = [];
$ignored = [];
$pdo = eq_pdo();
$isGuestMigration = !$isAdmin
    && isset($_SESSION['eq_guest_migration_uid'], $_SESSION['eq_guest_migration_until'])
    && (int)$_SESSION['eq_guest_migration_uid'] === (int)$user['id']
    && time() <= (int)$_SESSION['eq_guest_migration_until'];

foreach ($changes as $key => $value) {
    $key = (string)$key;
    if (strlen($key) > 220 || strncmp($key, 'eduquest_', 9) !== 0 || ($value !== null && !is_string($value))) {
        $ignored[] = $key;
        continue;
    }
    try {
        $pdo->beginTransaction();
        $ok = eq_apply_change($user, $key, $value, $isGuestMigration);
        $pdo->commit();
        if ($ok) {
            $applied[] = $key;
        } else {
            $ignored[] = $key;
        }
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('[EDUQUEST sync] ' . $key . ' : ' . $e->getMessage());
        $ignored[] = $key;
    }
}

if ($isGuestMigration && count($applied) > 0) {
    unset($_SESSION['eq_guest_migration_uid'], $_SESSION['eq_guest_migration_until']);
}

eq_json(['ok' => true, 'applied' => $applied, 'ignored' => $ignored, 'serverTime' => eq_ms()]);
