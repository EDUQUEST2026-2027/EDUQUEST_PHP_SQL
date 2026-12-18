<?php
/**
 * API/TEACHER-MESSAGES.PHP — EDUQUEST v3.4.0 — Annonces de classe & Conseils individuels
 *
 * Sécurité & Cloisonnement strict :
 *   - POST JSON + jeton CSRF obligatoire (`eq_api_init()`).
 *   - Enseignant (`list`, `send`, `toggle_pin`, `delete`) :
 *     accès limité à ses propres classes (`classes_groupes.prof_id = $staff['id']`) et aux
 *     élèves inscrits dans ses classes (`eq_assert_teacher_student_access`).
 *   - Élève (`inbox`, `mark_read`) :
 *     ne reçoit que les annonces des classes actives auxquelles il appartient et les
 *     conseils/encouragements qui lui sont personnellement adressés.
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$user = eq_current_user();
if (!$user) {
    eq_fail('Authentification requise.', 401);
}

$in = eq_input();
$action = (string)($in['action'] ?? '');

$studentActions = ['inbox', 'mark_read'];
$tablesReady = eq_table_exists('messages_prof')
    && eq_table_exists('messages_prof_lus')
    && eq_table_exists('classes_groupes')
    && eq_table_exists('classes_membres');

if (!$tablesReady) {
    if (in_array($action, $studentActions, true)) {
        eq_json(['ok' => true, 'messages' => [], 'unreadCount' => 0, 'migrated' => false]);
    }
    eq_fail('Tables Messagerie Enseignant absentes. Lancez la migration SQL (`php outils/migrate.php` ou Admin → Système & SQL).', 503);
}

/**
 * Vérifie que la classe existe et appartient à l'enseignant connecté (ou admin).
 */
function eq_tmsg_assert_class(array $staff, int $classeId): array
{
    if ($classeId <= 0) {
        eq_fail('Veuillez sélectionner une classe.', 400);
    }
    $cls = eq_query('SELECT * FROM classes_groupes WHERE id = ? LIMIT 1', [$classeId])->fetch();
    if (!$cls) {
        eq_fail('Classe introuvable.', 404);
    }
    if (!eq_is_admin($staff) && (int)($cls['prof_id'] ?? 0) !== (int)$staff['id']) {
        eq_fail('Accès refusé : cette classe appartient à un autre enseignant.', 403);
    }
    return $cls;
}

/* ============================================================================
   VOLET ÉLÈVE : Boîte de réception & Accusés de lecture
   ============================================================================ */
if (in_array($action, $studentActions, true)) {
    $uid = (int)$user['id'];
    $hasArchiveCol = eq_column_exists('classes_groupes', 'archivee');
    $archiveFilter = $hasArchiveCol ? ' AND cg.archivee = 0' : '';

    if ($action === 'inbox') {
        $rows = eq_query(
            "SELECT mp.*, cg.nom AS classe_nom, j.username AS prof_nom, mpl.lu_le
             FROM messages_prof mp
             JOIN classes_membres cm ON cm.classe_id = mp.classe_id AND cm.joueur_id = ?
             JOIN classes_groupes cg ON cg.id = mp.classe_id
             LEFT JOIN joueurs j ON j.id = mp.prof_id
             LEFT JOIN messages_prof_lus mpl ON mpl.message_id = mp.id AND mpl.joueur_id = ?
             WHERE cg.actif = 1{$archiveFilter}
               AND (mp.joueur_id IS NULL OR mp.joueur_id = ?)
             ORDER BY mp.epingle DESC, (mpl.lu_le IS NULL) DESC, mp.cree_le DESC
             LIMIT 40",
            [$uid, $uid, $uid]
        )->fetchAll();

        $unreadCount = 0;
        $messages = [];
        foreach ($rows as $r) {
            $isRead = !empty($r['lu_le']);
            if (!$isRead) {
                $unreadCount++;
            }
            $messages[] = [
                'id'           => (int)$r['id'],
                'classeId'     => (int)$r['classe_id'],
                'classeNom'    => (string)($r['classe_nom'] ?? ''),
                'profNom'      => (string)($r['prof_nom'] ?? 'Enseignant'),
                'isIndividual' => $r['joueur_id'] !== null,
                'categorie'    => (string)$r['categorie'],
                'titre'        => (string)$r['titre'],
                'contenu'      => (string)$r['contenu'],
                'epingle'      => !empty($r['epingle']),
                'isRead'       => $isRead,
                'readAt'       => $r['lu_le'] ?? null,
                'createdAt'    => (string)$r['cree_le'],
            ];
        }

        eq_json([
            'ok'          => true,
            'messages'    => $messages,
            'unreadCount' => $unreadCount,
            'migrated'    => true,
        ]);
    }

    // mark_read
    $now = eq_now();
    if (!empty($in['markAll'])) {
        $ids = eq_query(
            "SELECT mp.id
             FROM messages_prof mp
             JOIN classes_membres cm ON cm.classe_id = mp.classe_id AND cm.joueur_id = ?
             JOIN classes_groupes cg ON cg.id = mp.classe_id
             LEFT JOIN messages_prof_lus mpl ON mpl.message_id = mp.id AND mpl.joueur_id = ?
             WHERE cg.actif = 1{$archiveFilter}
               AND (mp.joueur_id IS NULL OR mp.joueur_id = ?)
               AND mpl.lu_le IS NULL",
            [$uid, $uid, $uid]
        )->fetchAll(PDO::FETCH_COLUMN);
        // Une seule insertion groupée (au lieu d'une requête par message non lu)
        if ($ids) {
            $values = [];
            $vParams = [];
            foreach ($ids as $mid) {
                $values[] = '(?, ?, ?)';
                array_push($vParams, (int)$mid, $uid, $now);
            }
            eq_query(
                'INSERT IGNORE INTO messages_prof_lus (message_id, joueur_id, lu_le) VALUES ' . implode(', ', $values),
                $vParams
            );
        }
        eq_json(['ok' => true, 'marked' => count($ids)]);
    }

    $messageId = (int)($in['messageId'] ?? 0);
    if ($messageId <= 0) {
        eq_fail('Identifiant de message invalide.', 400);
    }
    $visible = eq_query(
        "SELECT mp.id
         FROM messages_prof mp
         JOIN classes_membres cm ON cm.classe_id = mp.classe_id AND cm.joueur_id = ?
         JOIN classes_groupes cg ON cg.id = mp.classe_id
         WHERE mp.id = ? AND cg.actif = 1{$archiveFilter}
           AND (mp.joueur_id IS NULL OR mp.joueur_id = ?)
         LIMIT 1",
        [$uid, $messageId, $uid]
    )->fetchColumn();
    if ($visible === false) {
        eq_fail('Message introuvable.', 404);
    }
    eq_query(
        'INSERT IGNORE INTO messages_prof_lus (message_id, joueur_id, lu_le) VALUES (?, ?, ?)',
        [$messageId, $uid, $now]
    );
    eq_json(['ok' => true, 'marked' => 1]);
}

/* ============================================================================
   VOLET ENSEIGNANT / ADMIN : Envoi, Épinglage & Historique de lecture
   ============================================================================ */
$staff = eq_require_capability('teacher.panel');
$staffId = (int)$staff['id'];
$staffEmail = (string)$staff['email'];
$isAdmin = eq_is_admin($staff);
$allowedCats = ['annonce', 'conseil', 'encouragement'];

switch ($action) {

    case 'list': {
        $filterClasseId = (int)($in['classeId'] ?? 0);
        if ($filterClasseId > 0) {
            eq_tmsg_assert_class($staff, $filterClasseId);
        }
        $filterJoueurId = (int)($in['joueurId'] ?? 0);
        if ($filterJoueurId > 0) {
            eq_assert_teacher_student_access($staff, $filterJoueurId);
        }

        $conds = [];
        $params = [];
        if (!$isAdmin) {
            $conds[] = 'cg.prof_id = ?';
            $params[] = $staffId;
        }
        if ($filterClasseId > 0) {
            $conds[] = 'mp.classe_id = ?';
            $params[] = $filterClasseId;
        }
        if ($filterJoueurId > 0) {
            $conds[] = 'mp.joueur_id = ?';
            $params[] = $filterJoueurId;
        }
        $whereSql = $conds ? ('WHERE ' . implode(' AND ', $conds)) : '';

        $rows = eq_query(
            "SELECT mp.*, cg.nom AS classe_nom, j.username AS eleve_nom, p.username AS prof_nom,
                    (SELECT COUNT(*) FROM classes_membres cm
                     JOIN joueurs je ON je.id = cm.joueur_id
                     WHERE cm.classe_id = mp.classe_id AND je.role = 'eleve') AS nb_eleves_classe,
                    (SELECT COUNT(*) FROM messages_prof_lus mpl
                     JOIN classes_membres cm2 ON cm2.classe_id = mp.classe_id AND cm2.joueur_id = mpl.joueur_id
                     WHERE mpl.message_id = mp.id
                       AND (mp.joueur_id IS NULL OR mpl.joueur_id = mp.joueur_id)) AS nb_lus
             FROM messages_prof mp
             JOIN classes_groupes cg ON cg.id = mp.classe_id
             LEFT JOIN joueurs j ON j.id = mp.joueur_id
             LEFT JOIN joueurs p ON p.id = mp.prof_id
             {$whereSql}
             ORDER BY mp.epingle DESC, mp.cree_le DESC
             LIMIT 120",
            $params
        )->fetchAll();

        $out = [];
        foreach ($rows as $r) {
            $isIndiv = $r['joueur_id'] !== null;
            $targets = $isIndiv ? 1 : (int)($r['nb_eleves_classe'] ?? 0);
            $out[] = [
                'id'           => (int)$r['id'],
                'classeId'     => (int)$r['classe_id'],
                'classeNom'    => (string)$r['classe_nom'],
                'joueurId'     => $isIndiv ? (int)$r['joueur_id'] : null,
                'eleveNom'     => $r['eleve_nom'] ?? null,
                'profNom'      => $r['prof_nom'] ?? null,
                'categorie'    => (string)$r['categorie'],
                'titre'        => (string)$r['titre'],
                'contenu'      => (string)$r['contenu'],
                'epingle'      => !empty($r['epingle']),
                'readCount'    => min($targets, (int)($r['nb_lus'] ?? 0)),
                'targetCount'  => $targets,
                'createdAt'    => (string)$r['cree_le'],
            ];
        }

        eq_json(['ok' => true, 'messages' => $out]);
        break;
    }

    case 'send': {
        eq_teacher_policy_require($staff, 'canSendMessages');
        if (!$isAdmin && eq_counter_hit("eq_tch_msg:{$staffId}", 3600) > 50) {
            eq_fail('Limite d\'envoi atteinte (50 messages / heure). Réessayez plus tard.', 429);
        }

        $joueurId = isset($in['joueurId']) && (int)$in['joueurId'] > 0 ? (int)$in['joueurId'] : null;
        $classeId = (int)($in['classeId'] ?? 0);

        if ($joueurId !== null) {
            eq_assert_teacher_student_access($staff, $joueurId);
            // Si envoyé depuis la Fiche Élève sans classe pré-sélectionnée, résout automatiquement la classe commune
            if ($classeId <= 0) {
                if ($isAdmin) {
                    $resolved = eq_query(
                        'SELECT classe_id FROM classes_membres WHERE joueur_id = ? ORDER BY rejoint_le DESC LIMIT 1',
                        [$joueurId]
                    )->fetchColumn();
                } else {
                    $resolved = eq_query(
                        'SELECT cm.classe_id
                         FROM classes_membres cm
                         JOIN classes_groupes cg ON cg.id = cm.classe_id
                         WHERE cm.joueur_id = ? AND cg.prof_id = ?
                         ORDER BY cg.archivee ASC, cm.rejoint_le DESC
                         LIMIT 1',
                        [$joueurId, $staffId]
                    )->fetchColumn();
                }
                $classeId = $resolved !== false ? (int)$resolved : 0;
            }
        }

        $cls = eq_tmsg_assert_class($staff, $classeId);
        if ($joueurId !== null) {
            $inClass = eq_query(
                'SELECT 1 FROM classes_membres WHERE classe_id = ? AND joueur_id = ? LIMIT 1',
                [$classeId, $joueurId]
            )->fetchColumn();
            if ($inClass === false) {
                eq_fail('Cet élève n\'appartient pas à la classe sélectionnée.', 400);
            }
        }

        $defaultCat = $joueurId !== null ? 'conseil' : 'annonce';
        $categorie = strtolower(trim((string)($in['categorie'] ?? $defaultCat)));
        if (!in_array($categorie, $allowedCats, true)) {
            $categorie = $defaultCat;
        }
        $titre = eq_str_sub(trim((string)($in['titre'] ?? '')), 0, 140);
        $contenu = eq_str_sub(trim((string)($in['contenu'] ?? '')), 0, 2000);
        if (mb_strlen($titre, 'UTF-8') < 2) {
            eq_fail('Le titre du message doit contenir au moins 2 caractères.', 400);
        }
        if (mb_strlen($contenu, 'UTF-8') < 2) {
            eq_fail('Le contenu du message ne peut pas être vide.', 400);
        }
        $epingle = !empty($in['epingle']) ? 1 : 0;
        $now = eq_now();

        eq_query(
            'INSERT INTO messages_prof (prof_id, classe_id, joueur_id, categorie, titre, contenu, epingle, cree_le)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [(int)($cls['prof_id'] ?: $staffId), $classeId, $joueurId, $categorie, $titre, $contenu, $epingle, $now]
        );
        $msgId = (int)eq_pdo()->lastInsertId();
        $scopeTxt = $joueurId !== null ? "élève #{$joueurId}" : "classe #{$classeId}";
        eq_log_audit_event($staffEmail, 'teacher_message_send', "Message #{$msgId} ({$categorie}) envoyé → {$scopeTxt}", 'classes_groupes:' . $classeId);

        eq_json(['ok' => true, 'messageId' => $msgId]);
        break;
    }

    case 'toggle_pin': {
        $messageId = (int)($in['messageId'] ?? 0);
        if ($messageId <= 0) {
            eq_fail('Identifiant de message invalide.', 400);
        }
        $msg = eq_query('SELECT * FROM messages_prof WHERE id = ? LIMIT 1', [$messageId])->fetch();
        if (!$msg) {
            eq_fail('Message introuvable.', 404);
        }
        eq_tmsg_assert_class($staff, (int)$msg['classe_id']);
        $nextPin = !empty($msg['epingle']) ? 0 : 1;
        eq_query('UPDATE messages_prof SET epingle = ? WHERE id = ?', [$nextPin, $messageId]);
        eq_json(['ok' => true, 'epingle' => (bool)$nextPin]);
        break;
    }

    case 'delete': {
        $messageId = (int)($in['messageId'] ?? 0);
        if ($messageId <= 0) {
            eq_fail('Identifiant de message invalide.', 400);
        }
        $msg = eq_query('SELECT * FROM messages_prof WHERE id = ? LIMIT 1', [$messageId])->fetch();
        if (!$msg) {
            eq_fail('Message introuvable.', 404);
        }
        eq_tmsg_assert_class($staff, (int)$msg['classe_id']);
        eq_query('DELETE FROM messages_prof WHERE id = ?', [$messageId]);
        eq_log_audit_event($staffEmail, 'teacher_message_delete', "Message #{$messageId} supprimé ({$msg['titre']})", 'classes_groupes:' . (int)$msg['classe_id']);
        eq_json(['ok' => true]);
        break;
    }

    default:
        eq_fail('Action teacher-messages inconnue.', 400);
}
