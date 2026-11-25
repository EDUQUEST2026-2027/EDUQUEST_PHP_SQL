<?php
/* =============================================================================
   API/SYNC.PHP — Enregistre en base les données modifiées par le jeu
   Requête : POST JSON { csrf, changes: { "<clé eduquest_*>": "<valeur>" | null } }
   Réponse : { ok, applied: [...], ignored: [...], serverTime }
   Envoyé automatiquement par js/server-sync.js (voir includes/state.php).
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$user = eq_current_user();
if (!$user) {
    eq_fail('Non connecté.', 401, ['loggedOut' => true]);
}

$changes = eq_input()['changes'] ?? null;
if (!is_array($changes)) {
    eq_fail('Format invalide.');
}

$applied = [];
$ignored = [];
$pdo = eq_pdo();

foreach ($changes as $key => $value) {
    $key = (string)$key;
    if (strncmp($key, 'eduquest_', 9) !== 0 || ($value !== null && !is_string($value))) {
        $ignored[] = $key;
        continue;
    }
    try {
        $pdo->beginTransaction();
        $ok = eq_apply_change($user, $key, $value);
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

eq_json(['ok' => true, 'applied' => $applied, 'ignored' => $ignored, 'serverTime' => eq_ms()]);
