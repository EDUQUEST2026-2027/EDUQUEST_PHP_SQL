<?php
/**
 * API/CATALOG.PHP — EDUQUEST v3.4.0 — Pilotage SQL-First du catalogue & migrations push-safe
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
        // Maintient la cohérence avec le blob admin_data.siteConfig (préserve stdClass `{}`)
        $adminData = eq_get_global_object('admin_data');
        if ($adminData instanceof stdClass) {
            $adminData = eq_normalize_admin_data_objects($adminData);
            $curSite = (isset($adminData->siteConfig) && $adminData->siteConfig instanceof stdClass)
                ? get_object_vars($adminData->siteConfig)
                : [];
            $adminData->siteConfig = (object)eq_teacher_policy_strip(array_merge($curSite, $cfg));
            $encoded = json_encode($adminData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if (is_string($encoded)) {
                eq_set_global('admin_data', $encoded);
            }
        }
        eq_log_audit_event($adminEmail, 'catalog_save_site_config', 'Paramètres site mis à jour (' . count($cfg) . ' clé(s))', 'configuration_site');
        eq_json(['ok' => true, 'siteConfig' => eq_catalog_get_site_config()]);
        break;
    }

    case 'get_teacher_policy': {
        eq_json(['ok' => true, 'settings' => eq_teacher_policy_admin_payload()]);
        break;
    }

    case 'save_teacher_policy': {
        $values = is_array($in['policy'] ?? null) ? $in['policy'] : [];
        if (!$values) {
            eq_fail('Aucun réglage de l\'Espace Enseignant fourni.', 400);
        }
        $saved = eq_teacher_policy_save($values);
        if (!$saved) {
            eq_fail('Aucun réglage reconnu.', 400);
        }
        $summary = [];
        foreach ($saved as $k => $v) {
            $summary[] = $k . '=' . (is_bool($v) ? ($v ? 'oui' : 'non') : (string)$v);
        }
        eq_log_audit_event($adminEmail, 'teacher_policy_save', 'Espace Enseignant : ' . implode(', ', $summary), 'configuration_site');
        eq_json(['ok' => true, 'settings' => eq_teacher_policy_admin_payload()]);
        break;
    }

    case 'save_ai_config': {
        $cfg = is_array($in['config'] ?? null) ? $in['config'] : [];
        if (!$cfg) {
            eq_fail('Aucun paramètre IA / n8n fourni.', 400);
        }

        // Restaure les secrets réels conservés côté serveur lorsque le client renvoie EQ_SECRET_MASK
        $existingAdminObj = eq_get_global_object('admin_data');
        $existingAi = [];
        if ($existingAdminObj instanceof stdClass && isset($existingAdminObj->aiConfig) && $existingAdminObj->aiConfig instanceof stdClass) {
            $decodedAi = json_decode((string)json_encode($existingAdminObj->aiConfig), true);
            if (is_array($decodedAi)) {
                $existingAi = $decodedAi;
            }
        }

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
        $nextAdminObj = ($existingAdminObj instanceof stdClass) ? $existingAdminObj : new stdClass();
        $nextAdminObj->aiConfig = (object)$mergedAi;
        $nextAdminObj = eq_normalize_admin_data_objects($nextAdminObj);
        $encoded = json_encode($nextAdminObj, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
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

    case 'list_trash': {
        $items = [];
        $sources = [
            'level'   => ['table' => 'niveaux_config',  'labelCol' => 'label'],
            'filiere' => ['table' => 'filieres_config', 'labelCol' => 'label'],
            'subject' => ['table' => 'matieres_config', 'labelCol' => 'nom'],
            'badge'   => ['table' => 'succes_config',   'labelCol' => 'nom'],
        ];
        foreach ($sources as $type => $cfg) {
            $tbl = $cfg['table'];
            if (!eq_table_exists($tbl) || !eq_column_exists($tbl, 'supprime')) {
                continue;
            }
            $lbl = $cfg['labelCol'];
            $hasMod = eq_column_exists($tbl, 'modifie_le');
            $sql = "SELECT id, `{$lbl}` AS label" . ($hasMod ? ', modifie_le' : '') . " FROM `{$tbl}` WHERE supprime = 1 ORDER BY " . ($hasMod ? 'modifie_le DESC, ' : '') . 'id ASC';
            try {
                foreach (eq_query($sql)->fetchAll() as $row) {
                    $items[] = [
                        'type'      => $type,
                        'id'        => (string)$row['id'],
                        'label'     => (string)($row['label'] ?? $row['id']),
                        'updatedAt' => $hasMod ? ($row['modifie_le'] ?? null) : null,
                    ];
                }
            } catch (Throwable $e) {
                // Ignore table non migrée
            }
        }
        eq_json(['ok' => true, 'items' => $items, 'total' => count($items)]);
        break;
    }

    case 'restore_item': {
        $type = trim((string)($in['type'] ?? ''));
        $id = trim((string)($in['id'] ?? ''));
        $map = [
            'level'   => ['table' => 'niveaux_config',  'activeCol' => 'actif'],
            'filiere' => ['table' => 'filieres_config', 'activeCol' => 'actif'],
            'subject' => ['table' => 'matieres_config', 'activeCol' => 'active'],
            'badge'   => ['table' => 'succes_config',   'activeCol' => 'actif'],
        ];
        if (!isset($map[$type]) || !preg_match('/^[a-zA-Z0-9_-]{1,80}$/', $id)) {
            eq_fail('Paramètres de restauration invalides.', 400);
        }
        $tbl = $map[$type]['table'];
        $actCol = $map[$type]['activeCol'];
        if (!eq_table_exists($tbl) || !eq_column_exists($tbl, 'supprime')) {
            eq_fail('Table non compatible avec la corbeille.', 400);
        }
        $sets = ['supprime = 0', "`{$actCol}` = 1"];
        $params = [];
        if (eq_column_exists($tbl, 'modifie_par_admin')) {
            $sets[] = 'modifie_par_admin = 1';
        }
        if (eq_column_exists($tbl, 'modifie_le')) {
            $sets[] = 'modifie_le = ?';
            $params[] = eq_now();
        }
        $params[] = $id;
        eq_query("UPDATE `{$tbl}` SET " . implode(', ', $sets) . ' WHERE id = ?', $params);
        eq_catalog_reset_cache();
        eq_log_audit_event($adminEmail, 'trash_restore', "Élément restauré ({$type}) : {$id}", "{$tbl}:{$id}");
        eq_json(['ok' => true, 'type' => $type, 'id' => $id, 'pushSafe' => eq_catalog_push_safe_stats()]);
        break;
    }

    case 'purge_item': {
        $type = trim((string)($in['type'] ?? ''));
        $id = trim((string)($in['id'] ?? ''));
        $tables = [
            'level'   => 'niveaux_config',
            'filiere' => 'filieres_config',
            'subject' => 'matieres_config',
            'badge'   => 'succes_config',
        ];
        if (!isset($tables[$type]) || !preg_match('/^[a-zA-Z0-9_-]{1,80}$/', $id)) {
            eq_fail('Paramètres de purge invalides.', 400);
        }
        $tbl = $tables[$type];
        if (!eq_table_exists($tbl) || !eq_column_exists($tbl, 'supprime')) {
            eq_fail('Table non compatible avec la corbeille.', 400);
        }
        $st = eq_query("DELETE FROM `{$tbl}` WHERE id = ? AND supprime = 1", [$id]);
        if ($st->rowCount() === 0) {
            eq_fail('Élément absent de la corbeille.', 404);
        }
        eq_catalog_reset_cache();
        eq_log_audit_event($adminEmail, 'trash_purge', "Purge définitive ({$type}) : {$id}", "{$tbl}:{$id}");
        eq_json(['ok' => true, 'type' => $type, 'id' => $id, 'pushSafe' => eq_catalog_push_safe_stats()]);
        break;
    }

    case 'export_snapshot': {
        $snapshot = [
            'schemaVersion' => '3.1',
            'appVersion'    => EQ_VERSION,
            'exportedAt'    => eq_now(),
            'exportedBy'    => $adminEmail,
            'levels'        => eq_catalog_get_levels(false),
            'filieres'      => eq_catalog_get_filieres(false),
            'subjects'      => eq_catalog_get_subjects(false),
            'badges'        => eq_catalog_get_badges(false),
            'rules'         => eq_catalog_get_rules(false),
            'siteConfig'    => eq_catalog_get_site_config(),
        ];
        eq_log_audit_event($adminEmail, 'snapshot_export', 'Export instantané JSON de la configuration (sans secrets)', 'catalog');
        eq_json(['ok' => true, 'snapshot' => $snapshot]);
        break;
    }

    case 'import_snapshot': {
        $snap = is_array($in['snapshot'] ?? null) ? $in['snapshot'] : null;
        if (!$snap || !is_array($snap)) {
            eq_fail('Fichier snapshot JSON invalide.', 400);
        }
        $counts = ['levels' => 0, 'filieres' => 0, 'subjects' => 0, 'badges' => 0, 'rules' => 0, 'siteConfig' => 0];
        if (!empty($snap['levels']) && is_array($snap['levels'])) {
            foreach ($snap['levels'] as $lvl) {
                if (is_array($lvl) && eq_catalog_save_level($lvl)) {
                    $counts['levels']++;
                }
            }
        }
        if (!empty($snap['filieres']) && is_array($snap['filieres'])) {
            foreach ($snap['filieres'] as $fil) {
                if (is_array($fil) && eq_catalog_save_filiere($fil)) {
                    $counts['filieres']++;
                }
            }
        }
        if (!empty($snap['subjects']) && is_array($snap['subjects'])) {
            foreach ($snap['subjects'] as $sub) {
                if (is_array($sub) && eq_catalog_save_subject($sub)) {
                    $counts['subjects']++;
                }
            }
        }
        if (!empty($snap['badges']) && is_array($snap['badges'])) {
            foreach ($snap['badges'] as $b) {
                if (is_array($b) && eq_catalog_save_badge($b, true)) {
                    $counts['badges']++;
                }
            }
        }
        if (!empty($snap['rules']) && is_array($snap['rules'])) {
            foreach ($snap['rules'] as $r) {
                if (!is_array($r)) {
                    continue;
                }
                $k = trim((string)($r['key'] ?? $r['cle'] ?? ''));
                if ($k !== '' && (array_key_exists('value', $r) || array_key_exists('valeur', $r))) {
                    $v = array_key_exists('value', $r) ? $r['value'] : $r['valeur'];
                    if (eq_catalog_save_rule($k, $v, (string)($r['category'] ?? 'gameplay'), (string)($r['description'] ?? ''), !array_key_exists('active', $r) || !empty($r['active']), true)) {
                        $counts['rules']++;
                    }
                }
            }
        }
        if (!empty($snap['siteConfig']) && is_array($snap['siteConfig'])) {
            // Exclut toute clé sensible éventuelle
            $safeSite = array_diff_key($snap['siteConfig'], array_flip(['pinHash', 'n8nAuthToken', 'apiKey', 'password']));
            if ($safeSite && eq_catalog_save_site_config($safeSite)) {
                $counts['siteConfig'] = count($safeSite);
            }
        }
        eq_catalog_reset_cache();
        eq_log_audit_event(
            $adminEmail,
            'snapshot_import',
            "Restauration snapshot : {$counts['levels']} niv., {$counts['filieres']} fil., {$counts['subjects']} mat., {$counts['badges']} succès, {$counts['rules']} règles",
            'catalog'
        );
        eq_json(['ok' => true, 'counts' => $counts, 'pushSafe' => eq_catalog_push_safe_stats()]);
        break;
    }

    case 'list_events': {
        if (!eq_table_exists('evenements_config')) {
            eq_json(['ok' => true, 'items' => [], 'needsMigration' => true]);
        }
        $rows = eq_query('SELECT * FROM evenements_config ORDER BY date_debut DESC, id DESC LIMIT 100')->fetchAll();
        $items = array_map(static function (array $r): array {
            $fils = !empty($r['filieres_json']) ? json_decode((string)$r['filieres_json'], true) : [];
            return [
                'id'          => (int)$r['id'],
                'titre'       => (string)$r['titre'],
                'description' => (string)($r['description'] ?? ''),
                'dateDebut'   => (string)$r['date_debut'],
                'dateFin'     => (string)$r['date_fin'],
                'xpMult'      => (float)$r['xp_mult'],
                'coinsMult'   => (float)$r['coins_mult'],
                'matiereId'   => $r['matiere_id'] !== null ? (string)$r['matiere_id'] : '',
                'filieres'    => is_array($fils) ? array_values($fils) : [],
                'actif'       => !empty($r['actif']),
            ];
        }, $rows);
        eq_json(['ok' => true, 'items' => $items]);
        break;
    }

    case 'save_event': {
        if (!eq_table_exists('evenements_config')) {
            eq_fail('Table evenements_config manquante. Lancez la migration SQL dans Système & SQL.', 400);
        }
        $ev = is_array($in['event'] ?? null) ? $in['event'] : $in;
        $id = (int)($ev['id'] ?? 0);
        $titre = eq_str_sub(trim((string)($ev['titre'] ?? '')), 0, 120);
        $desc = eq_str_sub(trim((string)($ev['description'] ?? '')), 0, 255);
        $debut = str_replace('T', ' ', trim((string)($ev['dateDebut'] ?? $ev['date_debut'] ?? '')));
        $fin = str_replace('T', ' ', trim((string)($ev['dateFin'] ?? $ev['date_fin'] ?? '')));
        if (strlen($debut) === 16) {
            $debut .= ':00';
        }
        if (strlen($fin) === 16) {
            $fin .= ':00';
        }
        if ($titre === '' || !preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $debut) || !preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $fin)) {
            eq_fail('Titre et dates de début/fin valides requis.', 400);
        }
        if (strtotime($fin) <= strtotime($debut)) {
            eq_fail('La date de fin doit être postérieure à la date de début.', 400);
        }
        $xpMult = max(1.0, min(3.0, round((float)($ev['xpMult'] ?? $ev['xp_mult'] ?? 1.0), 2)));
        $coinsMult = max(1.0, min(3.0, round((float)($ev['coinsMult'] ?? $ev['coins_mult'] ?? 1.0), 2)));
        $matId = trim((string)($ev['matiereId'] ?? $ev['matiere_id'] ?? ''));
        if ($matId !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matId)) {
            $matId = '';
        }
        $fils = is_array($ev['filieres'] ?? null) ? array_values(array_filter(array_map('strval', $ev['filieres']))) : [];
        $actif = !array_key_exists('actif', $ev) || !empty($ev['actif']);
        $now = eq_now();
        if ($id > 0) {
            eq_query(
                'UPDATE evenements_config SET titre = ?, description = ?, date_debut = ?, date_fin = ?, xp_mult = ?, coins_mult = ?, matiere_id = ?, filieres_json = ?, actif = ?, modifie_par_admin = 1, modifie_le = ? WHERE id = ?',
                [$titre, $desc ?: null, $debut, $fin, $xpMult, $coinsMult, $matId !== '' ? $matId : null, json_encode($fils, JSON_UNESCAPED_UNICODE), $actif ? 1 : 0, $now, $id]
            );
        } else {
            eq_query(
                'INSERT INTO evenements_config (titre, description, date_debut, date_fin, xp_mult, coins_mult, matiere_id, filieres_json, actif, modifie_par_admin, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
                [$titre, $desc ?: null, $debut, $fin, $xpMult, $coinsMult, $matId !== '' ? $matId : null, json_encode($fils, JSON_UNESCAPED_UNICODE), $actif ? 1 : 0, $now, $now]
            );
            $id = (int)eq_pdo()->lastInsertId();
        }
        eq_catalog_reset_cache();
        eq_log_audit_event($adminEmail, 'event_saved', "Événement planifié : {$titre} (XP ×{$xpMult}, Pièces ×{$coinsMult})", 'evenements_config:' . $id);
        eq_json(['ok' => true, 'id' => $id]);
        break;
    }

    case 'delete_event': {
        if (!eq_table_exists('evenements_config')) {
            eq_fail('Table evenements_config absente.', 404);
        }
        $id = (int)($in['id'] ?? 0);
        if ($id <= 0) {
            eq_fail('Identifiant événement invalide.', 400);
        }
        eq_query('DELETE FROM evenements_config WHERE id = ?', [$id]);
        eq_catalog_reset_cache();
        eq_log_audit_event($adminEmail, 'event_deleted', 'Suppression événement #' . $id, 'evenements_config:' . $id);
        eq_json(['ok' => true, 'id' => $id]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
