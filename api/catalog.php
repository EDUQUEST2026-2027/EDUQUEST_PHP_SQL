<?php
/**
 * API/CATALOG.PHP — EDUQUEST v3.0.0 — Pilotage SQL-First du catalogue & migrations push-safe
 *
 * Accès réservé exclusivement aux administrateurs authentifiés (session + PIN validé + CSRF).
 * Chaque modification écrit dans les tables SQL dédiées avec `modifie_par_admin = 1`
 * (ou `supprime = 1` pour les suppressions) afin qu'aucun `git push` ultérieur n'écrase
 * les réglages effectués dans le panneau d'administration.
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'status' }`
 *   - `{ action: 'get_all' }`
 *   - `{ action: 'save_level', level: { ... } }` / `{ action: 'delete_level', id }`
 *   - `{ action: 'save_filiere', filiere: { ... } }` / `{ action: 'delete_filiere', id }`
 *   - `{ action: 'save_subject', subject: { ... } }` / `{ action: 'delete_subject', id }`
 *   - `{ action: 'save_site_config', config: { ... } }`
 *   - `{ action: 'save_ai_config', config: { ... } }`
 *   - `{ action: 'run_migrations' }`
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init(524288);

$admin = eq_current_user();
if (!$admin || !eq_is_admin($admin)) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}
$adminEmail = (string)$admin['email'];

$in = eq_input(524288);
$action = (string)($in['action'] ?? '');

/**
 * Calcule les compteurs de persistance push-safe (`modifie_par_admin` et `supprime`) par table.
 *
 * @return array<string, array{adminEdited: int, softDeleted: int}>
 */
function eq_catalog_push_safe_stats(): array
{
    $tables = ['niveaux_config', 'filieres_config', 'matieres_config', 'succes_config', 'regles_jeu_config', 'configuration_site', 'configuration_ia'];
    $out = [];
    foreach ($tables as $t) {
        if (!eq_table_exists($t)) {
            $out[$t] = ['adminEdited' => 0, 'softDeleted' => 0];
            continue;
        }
        $edited = 0;
        $deleted = 0;
        try {
            if (eq_column_exists($t, 'modifie_par_admin')) {
                $edited = (int)eq_query("SELECT COUNT(*) FROM `{$t}` WHERE modifie_par_admin = 1")->fetchColumn();
            }
            if (eq_column_exists($t, 'supprime')) {
                $deleted = (int)eq_query("SELECT COUNT(*) FROM `{$t}` WHERE supprime = 1")->fetchColumn();
            }
        } catch (Throwable $e) {
            // Ignore
        }
        $out[$t] = ['adminEdited' => $edited, 'softDeleted' => $deleted];
    }
    return $out;
}

switch ($action) {

    case 'status': {
        $seedState = eq_get_global_json('sql_seed_state');
        eq_json([
            'ok'           => true,
            'version'      => EQ_VERSION,
            'dbMode'       => eq_db_ready() ? 'sql' : 'fallback',
            'db'           => eq_db_health(),
            'pushSafe'     => eq_catalog_push_safe_stats(),
            'seedState'    => is_array($seedState) ? $seedState : null,
            'aiConfigured' => eq_has_server_ai(),
        ]);
        break;
    }

    case 'get_all': {
        eq_json([
            'ok'          => true,
            'catalog'     => eq_catalog_public_payload(true),
            'levelsAll'   => eq_catalog_get_levels(true),
            'filieresAll' => eq_catalog_get_filieres(true),
            'subjectsAll' => eq_catalog_get_subjects(true),
            'badgesAll'   => eq_catalog_get_badges(true),
            'rulesAll'    => eq_catalog_get_rules(false),
        ]);
        break;
    }

    case 'save_level': {
        $lvl = is_array($in['level'] ?? null) ? $in['level'] : $in;
        if (!eq_catalog_save_level($lvl)) {
            eq_fail('Impossible d\'enregistrer ce niveau scolaire (vérifiez l\'identifiant et le libellé).', 400);
        }
        $id = trim((string)($lvl['id'] ?? ''));
        eq_log_audit_event($adminEmail, 'catalog_save_level', 'Niveau enregistré : ' . $id, 'niveaux_config:' . $id);
        eq_json(['ok' => true, 'levels' => eq_catalog_get_levels(false)]);
        break;
    }

    case 'delete_level': {
        $id = trim((string)($in['id'] ?? ''));
        if ($id === '' || !eq_catalog_delete_level($id)) {
            eq_fail('Niveau scolaire introuvable.', 404);
        }
        eq_log_audit_event($adminEmail, 'catalog_delete_level', 'Niveau masqué (push-safe) : ' . $id, 'niveaux_config:' . $id);
        eq_json(['ok' => true, 'levels' => eq_catalog_get_levels(false)]);
        break;
    }

    case 'save_filiere': {
        $fil = is_array($in['filiere'] ?? null) ? $in['filiere'] : $in;
        if (!eq_catalog_save_filiere($fil)) {
            eq_fail('Impossible d\'enregistrer cette filière.', 400);
        }
        $id = trim((string)($fil['id'] ?? ''));
        eq_log_audit_event($adminEmail, 'catalog_save_filiere', 'Filière enregistrée : ' . $id, 'filieres_config:' . $id);
        eq_json(['ok' => true, 'filieres' => eq_catalog_get_filieres(false)]);
        break;
    }

    case 'delete_filiere': {
        $id = trim((string)($in['id'] ?? ''));
        if ($id === '' || !eq_catalog_delete_filiere($id)) {
            eq_fail('Filière introuvable.', 404);
        }
        eq_log_audit_event($adminEmail, 'catalog_delete_filiere', 'Filière masquée (push-safe) : ' . $id, 'filieres_config:' . $id);
        eq_json(['ok' => true, 'filieres' => eq_catalog_get_filieres(false)]);
        break;
    }

    case 'save_subject': {
        $sub = is_array($in['subject'] ?? null) ? $in['subject'] : $in;
        if (!eq_catalog_save_subject($sub)) {
            eq_fail('Impossible d\'enregistrer cette matière.', 400);
        }
        $id = trim((string)($sub['id'] ?? ''));
        eq_log_audit_event($adminEmail, 'catalog_save_subject', 'Matière enregistrée : ' . $id, 'matieres_config:' . $id);
        eq_json(['ok' => true, 'subjects' => eq_catalog_get_subjects(false)]);
        break;
    }

    case 'delete_subject': {
        $id = trim((string)($in['id'] ?? ''));
        if ($id === '' || !eq_catalog_delete_subject($id)) {
            eq_fail('Matière introuvable.', 404);
        }
        eq_log_audit_event($adminEmail, 'catalog_delete_subject', 'Matière masquée (push-safe) : ' . $id, 'matieres_config:' . $id);
        eq_json(['ok' => true, 'subjects' => eq_catalog_get_subjects(false)]);
        break;
    }

    case 'save_site_config': {
        $cfg = is_array($in['config'] ?? null) ? $in['config'] : [];
        if (!$cfg) {
            eq_fail('Aucun paramètre site fourni.', 400);
        }
        if (!eq_catalog_save_site_config($cfg)) {
            eq_fail('Impossible de sauvegarder la configuration du site.', 500);
        }
        // Maintient la cohérence avec le blob admin_data.siteConfig
        $adminData = eq_get_global_json('admin_data');
        if (is_array($adminData)) {
            $adminData['siteConfig'] = array_merge(
                is_array($adminData['siteConfig'] ?? null) ? $adminData['siteConfig'] : [],
                $cfg
            );
            $encoded = json_encode($adminData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if (is_string($encoded)) {
                eq_set_global('admin_data', $encoded);
            }
        }
        eq_log_audit_event($adminEmail, 'catalog_save_site_config', 'Paramètres site mis à jour (' . count($cfg) . ' clé(s))', 'configuration_site');
        eq_json(['ok' => true, 'siteConfig' => eq_catalog_get_site_config()]);
        break;
    }

    case 'save_ai_config': {
        $cfg = is_array($in['config'] ?? null) ? $in['config'] : [];
        if (!$cfg) {
            eq_fail('Aucun paramètre IA / n8n fourni.', 400);
        }

        // Restaure les secrets réels conservés côté serveur lorsque le client renvoie EQ_SECRET_MASK
        $existingAdmin = eq_get_global_json('admin_data');
        $existingAi = (is_array($existingAdmin) && isset($existingAdmin['aiConfig']) && is_array($existingAdmin['aiConfig']))
            ? $existingAdmin['aiConfig']
            : [];

        // SÉCURITÉ : un secret stocké n'est conservé que si sa destination (URL + en-tête) est inchangée.
        $oldN8nBinding = eq_secret_binding(
            ($existingAi['generateWebhookUrl'] ?? '') . '|' . ($existingAi['validateWebhookUrl'] ?? ''),
            'n8n',
            $existingAi['n8nAuthHeader'] ?? ''
        );
        $newN8nBinding = eq_secret_binding(
            (string)($cfg['generateWebhookUrl'] ?? $existingAi['generateWebhookUrl'] ?? '') . '|' . (string)($cfg['validateWebhookUrl'] ?? $existingAi['validateWebhookUrl'] ?? ''),
            'n8n',
            $cfg['n8nAuthHeader'] ?? $existingAi['n8nAuthHeader'] ?? ''
        );
        $n8nSameDest = hash_equals($oldN8nBinding, $newN8nBinding);
        if (($cfg['n8nAuthToken'] ?? null) === EQ_SECRET_MASK || (!array_key_exists('n8nAuthToken', $cfg) && !$n8nSameDest)) {
            $cfg['n8nAuthToken'] = $n8nSameDest ? (string)($existingAi['n8nAuthToken'] ?? '') : '';
        }
        if (isset($cfg['providers']) && is_array($cfg['providers'])) {
            $oldById = [];
            foreach ((array)($existingAi['providers'] ?? []) as $op) {
                if (is_array($op) && !empty($op['id'])) {
                    $oldById[(string)$op['id']] = $op;
                }
            }
            foreach ($cfg['providers'] as $idx => $p) {
                if (!is_array($p)) {
                    continue;
                }
                if (($p['type'] ?? '') === 'make_webhook') {
                    $cfg['providers'][$idx]['type'] = 'n8n_webhook';
                }
                $pid = (string)($p['id'] ?? '');
                $old = $oldById[$pid] ?? null;
                $sameDest = is_array($old) && hash_equals(
                    eq_secret_binding($old['endpoint'] ?? '', $old['type'] ?? '', $old['authHeader'] ?? '', $old['validateEndpoint'] ?? ''),
                    eq_secret_binding($p['endpoint'] ?? '', $p['type'] ?? '', $p['authHeader'] ?? '', $p['validateEndpoint'] ?? '')
                );
                if (($p['apiKey'] ?? null) === EQ_SECRET_MASK) {
                    $cfg['providers'][$idx]['apiKey'] = $sameDest ? (string)($old['apiKey'] ?? '') : '';
                }
                if (($p['authToken'] ?? null) === EQ_SECRET_MASK) {
                    $cfg['providers'][$idx]['authToken'] = $sameDest ? (string)($old['authToken'] ?? '') : '';
                }
            }
        }

        $mergedAi = array_merge($existingAi, $cfg);
        $nextAdmin = is_array($existingAdmin) ? $existingAdmin : [];
        $nextAdmin['aiConfig'] = $mergedAi;
        $encoded = json_encode($nextAdmin, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (is_string($encoded)) {
            eq_set_global('admin_data', $encoded);
        }
        eq_catalog_save_ai_config($mergedAi);
        eq_log_audit_event($adminEmail, 'catalog_save_ai_config', 'Configuration IA / n8n mise à jour', 'configuration_ia');

        eq_json([
            'ok'       => true,
            'aiConfig' => eq_catalog_get_ai_config(false, true),
        ]);
        break;
    }

    case 'import_subjects_batch': {
        $items = is_array($in['items'] ?? null) ? array_slice($in['items'], 0, 200) : [];
        if (!$items) {
            eq_fail('Aucune matière à importer.', 400);
        }
        $overwriteAdmin = !empty($in['overwriteAdmin']);
        $res = eq_catalog_import_subjects($items, $overwriteAdmin);
        eq_log_audit_event(
            $adminEmail,
            'catalog_import_subjects',
            "Import JS → SQL matières : {$res['inserted']} ajoutée(s), {$res['updated']} mise(s) à jour, {$res['skipped']} protégée(s), {$res['rejected']} ignorée(s)",
            'matieres_config'
        );
        eq_json([
            'ok'       => true,
            'inserted' => $res['inserted'],
            'updated'  => $res['updated'],
            'skipped'  => $res['skipped'],
            'rejected' => $res['rejected'],
            'total'    => count(eq_catalog_get_subjects(false)),
            'db'       => eq_db_health(),
            'pushSafe' => eq_catalog_push_safe_stats(),
        ]);
        break;
    }

    case 'import_badges_batch': {
        $items = is_array($in['items'] ?? null) ? array_slice($in['items'], 0, 500) : [];
        if (!$items) {
            eq_fail('Aucun succès à importer.', 400);
        }
        if (!eq_table_exists('succes_config')) {
            if (!function_exists('eq_run_safe_migrations')) {
                require_once __DIR__ . '/../outils/migrate.php';
            }
            eq_run_safe_migrations(null, false);
        }
        $overwriteAdmin = !empty($in['overwriteAdmin']);
        $res = eq_catalog_import_badges($items, $overwriteAdmin);
        eq_log_audit_event(
            $adminEmail,
            'catalog_import_badges',
            "Import JS → SQL succès : {$res['inserted']} ajouté(s), {$res['updated']} mis à jour, {$res['skipped']} protégé(s), {$res['rejected']} ignoré(s)",
            'succes_config'
        );
        eq_json([
            'ok'       => true,
            'inserted' => $res['inserted'],
            'updated'  => $res['updated'],
            'skipped'  => $res['skipped'],
            'rejected' => $res['rejected'],
            'total'    => count(eq_catalog_get_badges(false)),
            'db'       => eq_db_health(),
            'pushSafe' => eq_catalog_push_safe_stats(),
        ]);
        break;
    }

    case 'import_rules_batch': {
        $items = is_array($in['items'] ?? null) ? array_slice($in['items'], 0, 500) : [];
        if (!$items) {
            eq_fail('Aucune règle de jeu à importer.', 400);
        }
        if (!eq_table_exists('regles_jeu_config')) {
            if (!function_exists('eq_run_safe_migrations')) {
                require_once __DIR__ . '/../outils/migrate.php';
            }
            eq_run_safe_migrations(null, false);
        }
        $overwriteAdmin = !empty($in['overwriteAdmin']);
        $res = eq_catalog_import_rules($items, $overwriteAdmin);
        eq_log_audit_event(
            $adminEmail,
            'catalog_import_rules',
            "Import JS → SQL règles : {$res['inserted']} ajoutée(s), {$res['updated']} mise(s) à jour, {$res['skipped']} protégée(s), {$res['rejected']} ignorée(s)",
            'regles_jeu_config'
        );
        eq_json([
            'ok'       => true,
            'inserted' => $res['inserted'],
            'updated'  => $res['updated'],
            'skipped'  => $res['skipped'],
            'rejected' => $res['rejected'],
            'total'    => count(eq_catalog_get_rules(true)),
            'db'       => eq_db_health(),
            'pushSafe' => eq_catalog_push_safe_stats(),
        ]);
        break;
    }

    case 'save_badge': {
        $badge = is_array($in['badge'] ?? null) ? $in['badge'] : $in;
        if (!eq_catalog_save_badge($badge, true)) {
            eq_fail('Impossible d\'enregistrer ce succès.', 400);
        }
        $id = trim((string)($badge['id'] ?? ''));
        eq_log_audit_event($adminEmail, 'catalog_save_badge', 'Succès enregistré : ' . $id, 'succes_config:' . $id);
        eq_json(['ok' => true, 'badges' => eq_catalog_get_badges(false)]);
        break;
    }

    case 'delete_badge': {
        $id = trim((string)($in['id'] ?? ''));
        if ($id === '' || !eq_catalog_delete_badge($id)) {
            eq_fail('Succès introuvable.', 404);
        }
        eq_log_audit_event($adminEmail, 'catalog_delete_badge', 'Succès masqué (push-safe) : ' . $id, 'succes_config:' . $id);
        eq_json(['ok' => true, 'badges' => eq_catalog_get_badges(false)]);
        break;
    }

    case 'save_rule': {
        $rule = is_array($in['rule'] ?? null) ? $in['rule'] : $in;
        $cle = trim((string)($rule['key'] ?? $rule['cle'] ?? ''));
        if ($cle === '' || (!array_key_exists('value', $rule) && !array_key_exists('valeur', $rule))) {
            eq_fail('Clé et valeur de règle requises.', 400);
        }
        $val = array_key_exists('value', $rule) ? $rule['value'] : $rule['valeur'];
        $cat = (string)($rule['category'] ?? $rule['categorie'] ?? 'gameplay');
        $desc = (string)($rule['description'] ?? '');
        $actif = !array_key_exists('active', $rule) || !empty($rule['active']);
        if (!eq_catalog_save_rule($cle, $val, $cat, $desc, $actif, true)) {
            eq_fail('Impossible d\'enregistrer cette règle.', 400);
        }
        eq_log_audit_event($adminEmail, 'catalog_save_rule', 'Règle enregistrée : ' . $cle, 'regles_jeu_config:' . $cle);
        eq_json(['ok' => true, 'rules' => eq_catalog_get_rules(false)]);
        break;
    }

    case 'run_migrations': {
        if (!function_exists('eq_run_safe_migrations')) {
            require_once __DIR__ . '/../outils/migrate.php';
        }
        $report = eq_run_safe_migrations(null, false);
        eq_catalog_reset_cache();
        eq_log_audit_event(
            $adminEmail,
            'db_migrate',
            'Migration SQL push-safe : ' . count($report['created'] ?? []) . ' créées, '
                . count($report['altered'] ?? []) . ' modifiées, '
                . count($report['errors'] ?? []) . ' erreur(s)',
            'database'
        );
        eq_json([
            'ok'       => !empty($report['ok']),
            'report'   => $report,
            'db'       => eq_db_health(),
            'pushSafe' => eq_catalog_push_safe_stats(),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
