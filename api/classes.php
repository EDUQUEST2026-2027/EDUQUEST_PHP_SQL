<?php
/**
 * API/CLASSES.PHP — EDUQUEST v3.4.0 — Gestion des classes / groupes réels & codes d'invitation
 *
 * Requêtes : POST JSON + CSRF
 *   - Élève connecté :
 *       `{ action: 'my_classes' }`                      (classes actives + invitations en attente)
 *       `{ action: 'join', code: 'K7PM-Q2XD' }`          (rôle élève uniquement, V-32)
 *       `{ action: 'leave', classeId }`
 *       `{ action: 'accept_invitation', invitationId }`  (V-04 : l'élève accepte l'ajout par e-mail)
 *       `{ action: 'decline_invitation', invitationId }`
 *   - Personnel (`admin` ou `enseignant`, capacité `classes.manage`) :
 *       `{ action: 'list', includeArchived? }`
 *       `{ action: 'teachers' }`                                   (admin : liste des enseignants)
 *       `{ action: 'create', nom, niveauDefaut?, filiereDefaut?, matierePrincipale?,
 *                            description?, anneeScolaire?, profId? }`  (profId : admin uniquement)
 *       `{ action: 'update', id, nom, niveauDefaut?, filiereDefaut?, matierePrincipale?,
 *                            description?, anneeScolaire?, actif?, archivee?, profId? }`
 *       `{ action: 'archive', id, archivee }`
 *       `{ action: 'add_member', classeId, email, alignLevel? }`
 *       `{ action: 'add_members_batch', classeId, emails, alignLevel? }`
 *       `{ action: 'duplicate', id, nom, copyMembers? }`
 *       `{ action: 'transfer_member', fromClasseId, toClasseId, mode: 'move'|'copy', joueurIds|joueurId }`
 *       `{ action: 'regen_code', id }`
 *       `{ action: 'delete', id }`
 *       `{ action: 'members', classeId }`
 *       `{ action: 'remove_member', classeId, joueurId }`
 *   - Administrateur uniquement :
 *       `{ action: 'set_teacher', id, profId }`                      (profId 0 = aucun responsable)
 *       `{ action: 'reassign_all', fromProfId, toProfId, includeArchived? }`
 *       `{ action: 'admin_students', q?, filter?: 'all'|'none'|'class', classeId?, niveau?, limit?, offset? }`
 *       `{ action: 'admin_students_apply', op: 'add'|'move'|'remove', joueurIds, toClasseId?, fromClasseId?, alignLevel? }`
 *   Un enseignant n'agit que sur les classes dont il est `prof_id` ; un admin agit sur toutes.
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$user = eq_current_user();
if (!$user) {
    eq_fail('Connexion requise.', 401);
}
if (!eq_table_exists('classes_groupes') || !eq_table_exists('classes_membres')) {
    eq_fail('Tables de classes absentes. Exécutez la migration SQL dans Système & SQL.', 503);
}

$in = eq_input();
$action = (string)($in['action'] ?? '');

/**
 * Génère un code d'invitation unique de 8 caractères ALÉATOIRES (40 bits, audit V-24), groupés par 4
 * pour la lecture (ex. « K7PM-Q2XD »). Alphabet sans caractères ambigus (ni 0/O, ni 1/I/L).
 * Le nom de la classe n'entre plus dans le code (il n'apportait aucune entropie).
 * Les codes déjà distribués (ancien format « BTSC-4K9M ») restent valides.
 */
function eq_generate_class_code(string $nom = ''): string
{
    $chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    $max = strlen($chars) - 1;
    for ($attempt = 0; $attempt < 10; $attempt++) {
        $raw = '';
        for ($i = 0; $i < 8; $i++) {
            $raw .= $chars[random_int(0, $max)];
        }
        $code = substr($raw, 0, 4) . '-' . substr($raw, 4, 4);
        $exists = eq_query('SELECT 1 FROM classes_groupes WHERE code_invitation = ?', [$code])->fetchColumn();
        if (!$exists) {
            return $code;
        }
    }
    // Repli quasi impossible (collisions répétées) : code plus long, toujours aléatoire
    $raw = '';
    for ($i = 0; $i < 12; $i++) {
        $raw .= $chars[random_int(0, $max)];
    }
    return substr($raw, 0, 4) . '-' . substr($raw, 4, 4) . '-' . substr($raw, 8, 4);
}

/** Aligne le niveau / la filière de l'élève sur les valeurs par défaut de la classe. */
function eq_class_align_student(array $cls, int $studentId, string $now): void
{
    if (!empty($cls['niveau_defaut'])) {
        $nivDef = (string)$cls['niveau_defaut'];
        eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$nivDef, $studentId]);
        eq_upsert('parametres', [
            'joueur_id'   => $studentId,
            'cle'         => 'niveau_actuel',
            'valeur'      => $nivDef,
            'type_valeur' => 'string',
            'modifie_le'  => $now,
        ], ['joueur_id', 'cle']);
    }
    if (!empty($cls['filiere_defaut'])) {
        $filDef = (string)$cls['filiere_defaut'];
        eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$filDef, $studentId]);
        eq_upsert('parametres', [
            'joueur_id'   => $studentId,
            'cle'         => 'filiere_actuelle',
            'valeur'      => $filDef,
            'type_valeur' => 'string',
            'modifie_le'  => $now,
        ], ['joueur_id', 'cle']);
    }
}

/** Vérifie qu'un membre du personnel a le droit d'administrer la classe donnée. */
function eq_assert_class_access(array $staff, int $classeId): array
{
    $row = eq_query('SELECT * FROM classes_groupes WHERE id = ?', [$classeId])->fetch();
    if (!$row) {
        eq_fail('Classe introuvable.', 404);
    }
    if (!eq_is_admin($staff) && (int)($row['prof_id'] ?? 0) !== (int)$staff['id']) {
        eq_fail('Accès refusé : cette classe appartient à un autre enseignant.', 403);
    }
    return $row;
}

/**
 * Réglages admin (Réglages → Espace Enseignant) : droit de créer une classe et nombre maximal de
 * classes actives par enseignant (0 = illimité). Sans effet pour un administrateur.
 */
function eq_assert_can_create_class(array $staff): void
{
    eq_teacher_policy_require($staff, 'canCreateClasses');
    if (eq_is_admin($staff)) {
        return;
    }
    $maxClasses = eq_teacher_policy_cap($staff, 'maxClasses', 200);
    if ($maxClasses <= 0) {
        return;
    }
    $archCond = eq_column_exists('classes_groupes', 'archivee') ? ' AND archivee = 0' : '';
    $owned = (int)eq_query('SELECT COUNT(*) FROM classes_groupes WHERE prof_id = ?' . $archCond, [(int)$staff['id']])->fetchColumn();
    if ($owned >= $maxClasses) {
        eq_fail("Limite atteinte : {$maxClasses} classe(s) active(s) maximum par enseignant (réglage administrateur). Archivez une classe pour en créer une autre.", 403);
    }
}

/** Administrateur uniquement (panneau déverrouillé) : pilotage global des classes. */
function eq_tools_require_admin_staff(): array
{
    $staff = eq_require_capability('classes.manage');
    if (!eq_is_admin($staff)) {
        eq_fail('Réservé aux administrateurs.', 403);
    }
    return $staff;
}

switch ($action) {

    case 'my_classes': {
        $hasArchiveCol = eq_column_exists('classes_groupes', 'archivee');
        $archCond = $hasArchiveCol ? ' AND cg.archivee = 0' : '';
        $rows = eq_query(
            "SELECT cg.id, cg.nom, cg.code_invitation, cg.niveau_defaut, cg.filiere_defaut, cm.rejoint_le
             FROM classes_membres cm
             JOIN classes_groupes cg ON cg.id = cm.classe_id
             WHERE cm.joueur_id = ? AND cg.actif = 1{$archCond}
             ORDER BY cg.nom ASC",
            [(int)$user['id']]
        )->fetchAll();
        // Invitations en attente (V-04) : l'élève choisit de les accepter ou de les refuser
        $invitations = [];
        if (eq_table_exists('classes_invitations')) {
            $invitations = eq_query(
                "SELECT ci.id, ci.cree_le, cg.id AS classe_id, cg.nom, cg.niveau_defaut, p.username AS prof_nom
                 FROM classes_invitations ci
                 JOIN classes_groupes cg ON cg.id = ci.classe_id
                 LEFT JOIN joueurs p ON p.id = cg.prof_id
                 WHERE ci.joueur_id = ? AND cg.actif = 1{$archCond}
                 ORDER BY ci.cree_le DESC, ci.id DESC
                 LIMIT 50",
                [(int)$user['id']]
            )->fetchAll();
        }
        eq_json(['ok' => true, 'classes' => $rows, 'invitations' => $invitations]);
        break;
    }

    case 'accept_invitation':
    case 'decline_invitation': {
        $invId = (int)($in['invitationId'] ?? 0);
        if ($invId <= 0) {
            eq_fail('Invitation invalide.', 400);
        }
        if (!eq_table_exists('classes_invitations')) {
            eq_fail('Invitation introuvable.', 404);
        }
        // Une invitation ne peut être traitée que par l'élève invité lui-même
        $inv = eq_query(
            'SELECT ci.id, ci.classe_id, ci.aligner_niveau, cg.nom, cg.niveau_defaut, cg.filiere_defaut, cg.actif'
            . (eq_column_exists('classes_groupes', 'archivee') ? ', cg.archivee' : '')
            . ' FROM classes_invitations ci JOIN classes_groupes cg ON cg.id = ci.classe_id
             WHERE ci.id = ? AND ci.joueur_id = ? LIMIT 1',
            [$invId, (int)$user['id']]
        )->fetch();
        if (!$inv) {
            eq_fail('Invitation introuvable ou déjà traitée.', 404);
        }
        $classeIdInv = (int)$inv['classe_id'];
        if ($action === 'decline_invitation') {
            eq_class_invitation_forget($classeIdInv, (int)$user['id']);
            eq_log_audit_event((string)$user['email'], 'class_invitation_declined', 'Invitation refusée pour la classe « ' . $inv['nom'] . ' »', 'classes_groupes:' . $classeIdInv);
            eq_json(['ok' => true, 'declined' => true]);
        }
        if (empty($inv['actif']) || !empty($inv['archivee'])) {
            eq_fail('Cette classe n\'est plus active.', 409);
        }
        $nowAcc = eq_now();
        // Accord explicite de l'élève : même valeur qu'un élève qui rejoint avec le code
        eq_class_member_add($classeIdInv, (int)$user['id'], false, $nowAcc);
        if (!empty($inv['aligner_niveau'])) {
            eq_class_align_student($inv, (int)$user['id'], $nowAcc);
            eq_sync_profil((int)$user['id']);
        }
        eq_log_audit_event((string)$user['email'], 'class_invitation_accepted', 'Invitation acceptée pour la classe « ' . $inv['nom'] . ' »', 'classes_groupes:' . $classeIdInv);
        eq_json([
            'ok'      => true,
            'aligned' => !empty($inv['aligner_niveau']) && (!empty($inv['niveau_defaut']) || !empty($inv['filiere_defaut'])),
            'classe'  => [
                'id'      => $classeIdInv,
                'nom'     => (string)$inv['nom'],
                'niveau'  => $inv['niveau_defaut'],
                'filiere' => $inv['filiere_defaut'],
            ],
        ]);
        break;
    }

    case 'join': {
        if (eq_site_config('allowClassJoin', true) === false) {
            eq_fail('L\'inscription dans une classe par code est temporairement désactivée par l\'administrateur.', 403);
        }
        // V-32 : seul un élève rejoint une classe par code (un enseignant ou un admin ne s'inscrit
        // pas dans la classe d'un autre pour lire ses annonces et ses missions).
        if (eq_normalize_role($user['role'] ?? '') !== 'eleve') {
            eq_fail('Seuls les comptes élèves peuvent rejoindre une classe avec un code.', 403);
        }
        $code = strtoupper(trim((string)($in['code'] ?? '')));
        if ($code === '' || strlen($code) > 24) {
            eq_fail('Code d\'invitation invalide.', 400);
        }
        if (eq_counter_hit('eq_cls_join:' . (int)$user['id'], 900) > 15) {
            eq_fail('Trop de tentatives. Réessayez dans quelques minutes.', 429);
        }
        // V-24 : limite par IP des codes ERRONÉS (les essais réussis ne comptent pas : une classe
        // entière derrière la même IP d'établissement peut rejoindre sans être bloquée).
        $joinIpKey = 'eq_cls_join_ip:' . eq_counter_hash(eq_client_ip_bucket());
        if (eq_counter_get($joinIpKey) >= 40) {
            eq_fail('Trop de codes erronés depuis ce réseau. Réessayez dans quelques minutes.', 429);
        }
        $cls = eq_query('SELECT * FROM classes_groupes WHERE code_invitation = ? AND actif = 1', [$code])->fetch();
        if (!$cls && preg_match('/^[A-Z0-9]{8}$/', $code)) {
            // Code de 8 caractères saisi sans le tiret de lecture (« K7PMQ2XD »)
            $cls = eq_query('SELECT * FROM classes_groupes WHERE code_invitation = ? AND actif = 1', [substr($code, 0, 4) . '-' . substr($code, 4)])->fetch();
        }
        if (!$cls || !empty($cls['archivee'])) {
            eq_counter_hit($joinIpKey, 900);
            eq_fail('Aucune classe active ne correspond à ce code.', 404);
        }
        eq_class_member_add((int)$cls['id'], (int)$user['id'], false);
        // Aligne optionnellement la classe/filière de l'élève si la classe a des valeurs par défaut
        $nowJoin = eq_now();
        if (!empty($cls['niveau_defaut'])) {
            $nivDef = (string)$cls['niveau_defaut'];
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$nivDef, (int)$user['id']]);
            eq_upsert('parametres', [
                'joueur_id'   => (int)$user['id'],
                'cle'         => 'niveau_actuel',
                'valeur'      => $nivDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowJoin,
            ], ['joueur_id', 'cle']);
        }
        if (!empty($cls['filiere_defaut'])) {
            $filDef = (string)$cls['filiere_defaut'];
            eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$filDef, (int)$user['id']]);
            eq_upsert('parametres', [
                'joueur_id'   => (int)$user['id'],
                'cle'         => 'filiere_actuelle',
                'valeur'      => $filDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowJoin,
            ], ['joueur_id', 'cle']);
        }
        eq_sync_profil((int)$user['id']);
        eq_json([
            'ok'     => true,
            'classe' => [
                'id'      => (int)$cls['id'],
                'nom'     => (string)$cls['nom'],
                'niveau'  => $cls['niveau_defaut'],
                'filiere' => $cls['filiere_defaut'],
            ],
        ]);
        break;
    }

    case 'leave': {
        $classeId = (int)($in['classeId'] ?? 0);
        if ($classeId <= 0) {
            eq_fail('Classe invalide.', 400);
        }
        eq_query('DELETE FROM classes_membres WHERE classe_id = ? AND joueur_id = ?', [$classeId, (int)$user['id']]);
        eq_json(['ok' => true]);
        break;
    }

    case 'list': {
        $staff = eq_require_capability('classes.manage');
        $includeArchived = !empty($in['includeArchived']);
        $conds = [];
        $params = [];
        if (!eq_is_admin($staff)) {
            $conds[] = 'cg.prof_id = ?';
            $params[] = (int)$staff['id'];
        }
        if (!$includeArchived && eq_column_exists('classes_groupes', 'archivee')) {
            // Par défaut, renvoie toutes les classes (actives + archivées si demandé, ou toutes avec indicateur archivee)
        }
        $where = $conds ? ('WHERE ' . implode(' AND ', $conds)) : '';
        $rows = eq_query(
            "SELECT cg.*, j.username AS prof_nom, j.email AS prof_email,
                    (SELECT COUNT(*) FROM classes_membres cm WHERE cm.classe_id = cg.id) AS nb_eleves
             FROM classes_groupes cg
             LEFT JOIN joueurs j ON j.id = cg.prof_id
             {$where}
             ORDER BY cg.nom ASC",
            $params
        )->fetchAll();
        eq_json(['ok' => true, 'items' => $rows]);
        break;
    }

    case 'teachers': {
        $staff = eq_require_capability('classes.manage');
        if (!eq_is_admin($staff)) {
            eq_json([
                'ok'    => true,
                'items' => [[
                    'id'       => (int)$staff['id'],
                    'username' => (string)$staff['username'],
                    'email'    => (string)$staff['email'],
                    'role'     => (string)$staff['role'],
                ]],
            ]);
        }
        $rows = eq_query(
            "SELECT id, username, email, role
             FROM joueurs
             WHERE role IN ('enseignant', 'admin')
             ORDER BY (role = 'enseignant') DESC, username ASC"
        )->fetchAll();
        eq_json(['ok' => true, 'items' => $rows]);
        break;
    }

    case 'create': {
        $staff = eq_require_capability('classes.manage');
        eq_assert_can_create_class($staff);
        $nom = eq_str_sub(trim((string)($in['nom'] ?? '')), 0, 100);
        if ($nom === '') {
            eq_fail('Nom de classe requis.', 400);
        }
        $niv = trim((string)($in['niveauDefaut'] ?? ''));
        if ($niv !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
            $niv = '';
        }
        $fil = strtolower(trim((string)($in['filiereDefaut'] ?? '')));
        if ($fil !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fil)) {
            $fil = '';
        }
        $mat = strtolower(trim((string)($in['matierePrincipale'] ?? '')));
        if ($mat !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $mat)) {
            $mat = '';
        }
        $desc = eq_str_sub(trim((string)($in['description'] ?? '')), 0, 255);
        $annee = eq_str_sub(trim((string)($in['anneeScolaire'] ?? '')), 0, 20);
        if ($annee !== '' && !preg_match('/^[0-9A-Za-z\/ -]{1,20}$/', $annee)) {
            $annee = '';
        }
        $ownerId = (int)$staff['id'];
        if (eq_is_admin($staff) && !empty($in['profId'])) {
            $candId = (int)$in['profId'];
            $cand = eq_query("SELECT id FROM joueurs WHERE id = ? AND role IN ('enseignant', 'admin') LIMIT 1", [$candId])->fetchColumn();
            if ($cand !== false) {
                $ownerId = $candId;
            }
        }
        $code = eq_generate_class_code($nom);
        $now = eq_now();
        if (eq_column_exists('classes_groupes', 'archivee')) {
            eq_query(
                'INSERT INTO classes_groupes (nom, code_invitation, niveau_defaut, filiere_defaut, matiere_principale, description, annee_scolaire, prof_id, actif, archivee, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)',
                [$nom, $code, $niv ?: null, $fil ?: null, $mat ?: null, $desc !== '' ? $desc : null, $annee !== '' ? $annee : null, $ownerId, $now, $now]
            );
        } else {
            eq_query(
                'INSERT INTO classes_groupes (nom, code_invitation, niveau_defaut, filiere_defaut, prof_id, actif, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
                [$nom, $code, $niv ?: null, $fil ?: null, $ownerId, $now, $now]
            );
        }
        $id = (int)eq_pdo()->lastInsertId();
        eq_log_audit_event((string)$staff['email'], 'class_created', "Création classe « {$nom} » (code {$code})", 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'id' => $id, 'code' => $code]);
        break;
    }

    case 'update': {
        $staff = eq_require_capability('classes.manage');
        $id = (int)($in['id'] ?? 0);
        $existing = eq_assert_class_access($staff, $id);
        $nom = eq_str_sub(trim((string)($in['nom'] ?? '')), 0, 100);
        if ($nom === '') {
            eq_fail('Nom de classe requis.', 400);
        }
        $niv = trim((string)($in['niveauDefaut'] ?? ''));
        if ($niv !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
            $niv = '';
        }
        $fil = strtolower(trim((string)($in['filiereDefaut'] ?? '')));
        if ($fil !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fil)) {
            $fil = '';
        }
        $actif = !array_key_exists('actif', $in) || !empty($in['actif']);
        $ownerId = (int)($existing['prof_id'] ?? $staff['id']);
        if (eq_is_admin($staff) && array_key_exists('profId', $in) && (int)$in['profId'] > 0) {
            $candId = (int)$in['profId'];
            $cand = eq_query("SELECT id FROM joueurs WHERE id = ? AND role IN ('enseignant', 'admin') LIMIT 1", [$candId])->fetchColumn();
            if ($cand !== false) {
                $ownerId = $candId;
            }
        }
        if (eq_column_exists('classes_groupes', 'archivee')) {
            $mat = array_key_exists('matierePrincipale', $in)
                ? strtolower(trim((string)($in['matierePrincipale'] ?? '')))
                : (string)($existing['matiere_principale'] ?? '');
            if ($mat !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $mat)) {
                $mat = '';
            }
            $desc = array_key_exists('description', $in)
                ? eq_str_sub(trim((string)($in['description'] ?? '')), 0, 255)
                : (string)($existing['description'] ?? '');
            $annee = array_key_exists('anneeScolaire', $in)
                ? eq_str_sub(trim((string)($in['anneeScolaire'] ?? '')), 0, 20)
                : (string)($existing['annee_scolaire'] ?? '');
            if ($annee !== '' && !preg_match('/^[0-9A-Za-z\/ -]{1,20}$/', $annee)) {
                $annee = '';
            }
            $archivee = array_key_exists('archivee', $in) ? (!empty($in['archivee']) ? 1 : 0) : (int)($existing['archivee'] ?? 0);
            eq_query(
                'UPDATE classes_groupes SET nom = ?, niveau_defaut = ?, filiere_defaut = ?, matiere_principale = ?, description = ?, annee_scolaire = ?, prof_id = ?, actif = ?, archivee = ?, modifie_le = ? WHERE id = ?',
                [$nom, $niv ?: null, $fil ?: null, $mat ?: null, $desc !== '' ? $desc : null, $annee !== '' ? $annee : null, $ownerId, $actif ? 1 : 0, $archivee, eq_now(), $id]
            );
        } else {
            eq_query(
                'UPDATE classes_groupes SET nom = ?, niveau_defaut = ?, filiere_defaut = ?, prof_id = ?, actif = ?, modifie_le = ? WHERE id = ?',
                [$nom, $niv ?: null, $fil ?: null, $ownerId, $actif ? 1 : 0, eq_now(), $id]
            );
        }
        eq_log_audit_event((string)$staff['email'], 'class_updated', "Mise à jour classe #{$id} ({$nom})", 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'id' => $id]);
        break;
    }

    case 'archive': {
        $staff = eq_require_capability('classes.manage');
        $id = (int)($in['id'] ?? 0);
        $cls = eq_assert_class_access($staff, $id);
        if (!eq_column_exists('classes_groupes', 'archivee')) {
            eq_fail('Colonne archivee absente. Exécutez la migration SQL.', 503);
        }
        $archivee = !empty($in['archivee']) ? 1 : 0;
        eq_query(
            'UPDATE classes_groupes SET archivee = ?, actif = ?, modifie_le = ? WHERE id = ?',
            [$archivee, $archivee ? 0 : 1, eq_now(), $id]
        );
        eq_log_audit_event((string)$staff['email'], $archivee ? 'class_archived' : 'class_unarchived', ($archivee ? 'Archivage' : 'Réactivation') . ' classe « ' . $cls['nom'] . ' »', 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'id' => $id, 'archivee' => (bool)$archivee]);
        break;
    }

    case 'add_member': {
        $staff = eq_require_capability('classes.manage');
        eq_teacher_policy_require($staff, 'canAddStudentsByEmail');
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_assert_class_access($staff, $classeId);
        if (eq_counter_hit('eq_cls_add:' . (int)$staff['id'], 600) > 30) {
            eq_fail('Trop d\'ajouts rapprochés. Patientez quelques minutes.', 429);
        }
        $email = eq_normalize_email((string)($in['email'] ?? ''));
        if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            eq_fail('Saisissez l\'adresse e-mail exacte du compte élève.', 400);
        }
        eq_teacher_consume_email_lookups($staff, 1);
        $target = eq_query('SELECT id, username, email, role, niveau, filiere FROM joueurs WHERE email = ? LIMIT 1', [$email])->fetch();
        if (!$target || eq_normalize_role($target['role'] ?? '') !== 'eleve') {
            eq_fail('Aucun compte élève trouvé avec cette adresse e-mail.', 404);
        }
        $studentId = (int)$target['id'];
        $nowAdd = eq_now();
        if (!eq_is_admin($staff) && eq_class_invitations_required()) {
            // V-04 : invitation en attente ; aucune donnée ni action tant que l'élève n'a pas accepté
            $invState = eq_class_invitation_create($classeId, $studentId, (int)$staff['id'], !empty($in['alignLevel']), $nowAdd);
            if ($invState !== 'member') {
                eq_log_audit_event((string)$staff['email'], 'class_member_invited', 'Invitation de ' . $target['email'] . ' dans classe « ' . $cls['nom'] . ' »', 'classes_groupes:' . $classeId);
                eq_json([
                    'ok'         => true,
                    'invited'    => true,
                    'already'    => $invState === 'pending',
                    'invitation' => [
                        'username' => (string)$target['username'],
                        'email'    => (string)$target['email'],
                        'statut'   => 'en_attente',
                    ],
                ]);
            }
            eq_json([
                'ok'      => true,
                'already' => true,
                'member'  => ['id' => $studentId, 'username' => (string)$target['username'], 'email' => (string)$target['email']],
            ]);
        }
        eq_class_member_add($classeId, $studentId, true, $nowAdd); // ajout par le personnel (admin compris) : pas d'accord de l'élève, donc pas de réinitialisation de mot de passe par l'enseignant
        if (!empty($in['alignLevel']) && !empty($cls['niveau_defaut'])) {
            $nivDef = (string)$cls['niveau_defaut'];
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$nivDef, $studentId]);
            eq_upsert('parametres', [
                'joueur_id'   => $studentId,
                'cle'         => 'niveau_actuel',
                'valeur'      => $nivDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowAdd,
            ], ['joueur_id', 'cle']);
        }
        if (!empty($in['alignLevel']) && !empty($cls['filiere_defaut'])) {
            $filDef = (string)$cls['filiere_defaut'];
            eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$filDef, $studentId]);
            eq_upsert('parametres', [
                'joueur_id'   => $studentId,
                'cle'         => 'filiere_actuelle',
                'valeur'      => $filDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowAdd,
            ], ['joueur_id', 'cle']);
        }
        eq_log_audit_event((string)$staff['email'], 'class_member_added', 'Ajout élève ' . $target['email'] . ' dans classe « ' . $cls['nom'] . ' »', 'classes_groupes:' . $classeId);
        eq_json([
            'ok'     => true,
            'member' => [
                'id'       => $studentId,
                'username' => (string)$target['username'],
                'email'    => (string)$target['email'],
            ],
        ]);
        break;
    }

    case 'add_members_batch': {
        $staff = eq_require_capability('classes.manage');
        eq_teacher_policy_require($staff, 'canAddStudentsByEmail');
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_assert_class_access($staff, $classeId);
        if (!eq_is_admin($staff) && eq_counter_hit('eq_cls_batch:' . (int)$staff['id'], 600) > 10) {
            eq_fail('Trop d\'imports par lot rapprochés. Patientez quelques minutes.', 429);
        }
        $rawList = $in['emails'] ?? '';
        if (is_array($rawList)) {
            $tokens = $rawList;
        } else {
            $tokens = preg_split('/[\r\n,;\s]+/', (string)$rawList) ?: [];
        }
        $emails = [];
        foreach ($tokens as $tok) {
            $em = eq_normalize_email((string)$tok);
            if ($em !== '' && filter_var($em, FILTER_VALIDATE_EMAIL)) {
                $emails[$em] = true;
            }
            if (count($emails) >= 60) {
                break;
            }
        }
        if (!$emails) {
            eq_fail('Aucune adresse e-mail valide détectée (max 60 par import).', 400);
        }
        $emailList = array_keys($emails);
        eq_teacher_consume_email_lookups($staff, count($emailList));
        $ph = implode(', ', array_fill(0, count($emailList), '?'));
        $foundRows = eq_query(
            "SELECT id, username, email, role FROM joueurs WHERE email IN ({$ph})",
            $emailList
        )->fetchAll();
        $foundMap = [];
        foreach ($foundRows as $fr) {
            if (eq_normalize_role($fr['role'] ?? '') === 'eleve') {
                $foundMap[eq_normalize_email((string)$fr['email'])] = $fr;
            }
        }
        $existingIds = [];
        foreach (eq_query('SELECT joueur_id FROM classes_membres WHERE classe_id = ?', [$classeId])->fetchAll(PDO::FETCH_COLUMN) as $eid) {
            $existingIds[(int)$eid] = true;
        }
        $alignLevel = !empty($in['alignLevel']);
        $nowBatch = eq_now();
        $added = [];
        $already = [];
        $notFound = [];
        $invited = [];
        $useInvitations = !eq_is_admin($staff) && eq_class_invitations_required();

        foreach ($emailList as $em) {
            if (!isset($foundMap[$em])) {
                $notFound[] = $em;
                continue;
            }
            $stu = $foundMap[$em];
            $sid = (int)$stu['id'];
            if (isset($existingIds[$sid])) {
                $already[] = $em;
                continue;
            }
            if ($useInvitations) {
                // V-04 : invitation en attente (rien n'est modifié sur le compte avant l'accord de l'élève)
                $invState = eq_class_invitation_create($classeId, $sid, (int)$staff['id'], $alignLevel, $nowBatch);
                if ($invState === 'member') {
                    $already[] = $em;
                } else {
                    $invited[] = ['username' => (string)$stu['username'], 'email' => (string)$stu['email'], 'statut' => 'en_attente'];
                }
                continue;
            }
            eq_class_member_add($classeId, $sid, true, $nowBatch);
            $existingIds[$sid] = true;
            if ($alignLevel && !empty($cls['niveau_defaut'])) {
                $nivDef = (string)$cls['niveau_defaut'];
                eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$nivDef, $sid]);
                eq_upsert('parametres', [
                    'joueur_id'   => $sid,
                    'cle'         => 'niveau_actuel',
                    'valeur'      => $nivDef,
                    'type_valeur' => 'string',
                    'modifie_le'  => $nowBatch,
                ], ['joueur_id', 'cle']);
            }
            if ($alignLevel && !empty($cls['filiere_defaut'])) {
                $filDef = (string)$cls['filiere_defaut'];
                eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$filDef, $sid]);
                eq_upsert('parametres', [
                    'joueur_id'   => $sid,
                    'cle'         => 'filiere_actuelle',
                    'valeur'      => $filDef,
                    'type_valeur' => 'string',
                    'modifie_le'  => $nowBatch,
                ], ['joueur_id', 'cle']);
            }
            $added[] = ['id' => $sid, 'username' => (string)$stu['username'], 'email' => (string)$stu['email']];
        }
        eq_log_audit_event(
            (string)$staff['email'],
            'class_members_batch',
            'Import lot classe « ' . $cls['nom'] . ' » : ' . count($added) . ' ajouté(s), ' . count($invited) . ' invité(s), ' . count($already) . ' déjà inscrit(s), ' . count($notFound) . ' introuvable(s)',
            'classes_groupes:' . $classeId
        );
        eq_json([
            'ok'        => true,
            'added'     => $added,
            'addedCount'=> count($added),
            'invited'   => $invited,
            'invitedCount' => count($invited),
            'already'   => $already,
            'notFound'  => $notFound,
        ]);
        break;
    }

    case 'duplicate': {
        $staff = eq_require_capability('classes.manage');
        eq_assert_can_create_class($staff);
        $sourceId = (int)($in['id'] ?? 0);
        $src = eq_assert_class_access($staff, $sourceId);
        $newNom = eq_str_sub(trim((string)($in['nom'] ?? '')), 0, 100);
        if ($newNom === '') {
            $newNom = eq_str_sub((string)$src['nom'] . ' (copie)', 0, 100);
        }
        $copyMembers = !empty($in['copyMembers']);
        $code = eq_generate_class_code($newNom);
        $now = eq_now();
        $ownerId = (int)($src['prof_id'] ?: $staff['id']);
        if (eq_column_exists('classes_groupes', 'archivee')) {
            eq_query(
                'INSERT INTO classes_groupes (nom, code_invitation, niveau_defaut, filiere_defaut, matiere_principale, description, annee_scolaire, prof_id, actif, archivee, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)',
                [
                    $newNom,
                    $code,
                    $src['niveau_defaut'] ?? null,
                    $src['filiere_defaut'] ?? null,
                    $src['matiere_principale'] ?? null,
                    $src['description'] ?? null,
                    $src['annee_scolaire'] ?? null,
                    $ownerId,
                    $now,
                    $now,
                ]
            );
        } else {
            eq_query(
                'INSERT INTO classes_groupes (nom, code_invitation, niveau_defaut, filiere_defaut, prof_id, actif, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
                [$newNom, $code, $src['niveau_defaut'] ?? null, $src['filiere_defaut'] ?? null, $ownerId, $now, $now]
            );
        }
        $newId = (int)eq_pdo()->lastInsertId();
        $copiedCount = 0;
        if ($copyMembers && $newId > 0) {
            $mIds = eq_query(
                "SELECT cm.joueur_id FROM classes_membres cm JOIN joueurs j ON j.id = cm.joueur_id WHERE cm.classe_id = ? AND j.role = 'eleve'",
                [$sourceId]
            )->fetchAll(PDO::FETCH_COLUMN);
            foreach ($mIds as $mid) {
                eq_class_member_copy($sourceId, $newId, (int)$mid, $now);
                $copiedCount++;
            }
        }
        eq_log_audit_event(
            (string)$staff['email'],
            'class_duplicated',
            "Duplication classe « {$src['nom']} » → « {$newNom} » (code {$code}, {$copiedCount} élève(s) copié(s))",
            'classes_groupes:' . $newId
        );
        eq_json(['ok' => true, 'id' => $newId, 'code' => $code, 'copiedMembers' => $copiedCount]);
        break;
    }

    case 'transfer_member': {
        $staff = eq_require_capability('classes.manage');
        $fromClasseId = (int)($in['fromClasseId'] ?? 0);
        $toClasseId = (int)($in['toClasseId'] ?? 0);
        $mode = ((string)($in['mode'] ?? 'move')) === 'copy' ? 'copy' : 'move';
        if ($fromClasseId <= 0 || $toClasseId <= 0 || $fromClasseId === $toClasseId) {
            eq_fail('Choisissez une classe de destination différente.', 400);
        }
        $fromCls = eq_assert_class_access($staff, $fromClasseId);
        $toCls = eq_assert_class_access($staff, $toClasseId);

        $rawIds = is_array($in['joueurIds'] ?? null) ? $in['joueurIds'] : [(int)($in['joueurId'] ?? 0)];
        $studentIds = [];
        foreach ($rawIds as $rid) {
            $sid = (int)$rid;
            if ($sid > 0) {
                $studentIds[$sid] = true;
            }
            if (count($studentIds) >= 80) {
                break;
            }
        }
        if (!$studentIds) {
            eq_fail('Aucun élève sélectionné.', 400);
        }
        $nowTr = eq_now();
        $processed = 0;
        foreach (array_keys($studentIds) as $sid) {
            $inSrc = eq_query(
                'SELECT 1 FROM classes_membres WHERE classe_id = ? AND joueur_id = ? LIMIT 1',
                [$fromClasseId, $sid]
            )->fetchColumn();
            if ($inSrc === false) {
                continue;
            }
            eq_class_member_copy($fromClasseId, $toClasseId, $sid, $nowTr);
            if ($mode === 'move') {
                eq_query(
                    'DELETE FROM classes_membres WHERE classe_id = ? AND joueur_id = ?',
                    [$fromClasseId, $sid]
                );
            }
            $processed++;
        }
        eq_log_audit_event(
            (string)$staff['email'],
            'class_member_transfer',
            ($mode === 'move' ? 'Déplacement' : 'Copie') . " de {$processed} élève(s) : « {$fromCls['nom']} » → « {$toCls['nom']} »",
            'classes_groupes:' . $toClasseId
        );
        eq_json(['ok' => true, 'processed' => $processed, 'mode' => $mode]);
        break;
    }

    case 'regen_code': {
        $staff = eq_require_capability('classes.manage');
        $id = (int)($in['id'] ?? 0);
        $cls = eq_assert_class_access($staff, $id);
        $code = eq_generate_class_code((string)$cls['nom']);
        eq_query('UPDATE classes_groupes SET code_invitation = ?, modifie_le = ? WHERE id = ?', [$code, eq_now(), $id]);
        eq_log_audit_event((string)$staff['email'], 'class_regen_code', "Nouveau code pour classe #{$id} : {$code}", 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'code' => $code]);
        break;
    }

    case 'delete': {
        $staff = eq_require_capability('classes.manage');
        $id = (int)($in['id'] ?? 0);
        $cls = eq_assert_class_access($staff, $id);
        eq_query('DELETE FROM classes_groupes WHERE id = ?', [$id]);
        eq_log_audit_event((string)$staff['email'], 'class_deleted', 'Suppression classe « ' . $cls['nom'] . ' »', 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'id' => $id]);
        break;
    }

    case 'members': {
        $staff = eq_require_capability('classes.manage');
        $classeId = (int)($in['classeId'] ?? 0);
        eq_assert_class_access($staff, $classeId);
        $rows = eq_query(
            'SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.derniere_cnx, cm.rejoint_le
             FROM classes_membres cm
             JOIN joueurs j ON j.id = cm.joueur_id
             WHERE cm.classe_id = ?
             ORDER BY j.username ASC',
            [$classeId]
        )->fetchAll();
        // Invitations en attente (V-04) : pseudo et statut seulement
        eq_json(['ok' => true, 'members' => $rows, 'invitations' => eq_class_pending_invitations($classeId)]);
        break;
    }

    case 'cancel_invitation': {
        $staff = eq_require_capability('classes.manage');
        $classeId = (int)($in['classeId'] ?? 0);
        $invId = (int)($in['invitationId'] ?? 0);
        eq_assert_class_access($staff, $classeId);
        if ($invId <= 0) {
            eq_fail('Invitation invalide.', 400);
        }
        if (eq_table_exists('classes_invitations')) {
            eq_query('DELETE FROM classes_invitations WHERE id = ? AND classe_id = ?', [$invId, $classeId]);
        }
        eq_json(['ok' => true]);
        break;
    }

    case 'remove_member': {
        $staff = eq_require_capability('classes.manage');
        $classeId = (int)($in['classeId'] ?? 0);
        $joueurId = (int)($in['joueurId'] ?? 0);
        eq_assert_class_access($staff, $classeId);
        eq_query('DELETE FROM classes_membres WHERE classe_id = ? AND joueur_id = ?', [$classeId, $joueurId]);
        eq_json(['ok' => true]);
        break;
    }

    /* ------------------------------------------------------------------
       PILOTAGE ADMINISTRATEUR : attribution des classes et élèves
       ------------------------------------------------------------------ */

    case 'set_teacher': {
        // Attribue une classe à un enseignant (ou à personne avec profId = 0), sans rouvrir tout le formulaire
        $staff = eq_tools_require_admin_staff();
        $id = (int)($in['id'] ?? 0);
        $cls = eq_assert_class_access($staff, $id);
        $profId = (int)($in['profId'] ?? 0);
        $profName = '—';
        if ($profId > 0) {
            $prof = eq_query("SELECT id, username FROM joueurs WHERE id = ? AND role IN ('enseignant', 'admin') LIMIT 1", [$profId])->fetch();
            if (!$prof) {
                eq_fail('Enseignant introuvable.', 404);
            }
            $profName = (string)$prof['username'];
        }
        eq_query('UPDATE classes_groupes SET prof_id = ?, modifie_le = ? WHERE id = ?', [$profId > 0 ? $profId : null, eq_now(), $id]);
        eq_log_audit_event((string)$staff['email'], 'class_teacher_set', "Classe « {$cls['nom']} » attribuée à {$profName}", 'classes_groupes:' . $id);
        eq_json(['ok' => true, 'id' => $id, 'profId' => $profId]);
        break;
    }

    case 'reassign_all': {
        // Départ ou remplacement d'un enseignant : toutes ses classes passent à un autre
        $staff = eq_tools_require_admin_staff();
        $from = (int)($in['fromProfId'] ?? 0);
        $to = (int)($in['toProfId'] ?? 0);
        if ($from <= 0 || $to <= 0 || $from === $to) {
            eq_fail('Choisissez deux enseignants différents.', 400);
        }
        $names = [];
        foreach ([$from, $to] as $pid) {
            $row = eq_query("SELECT username FROM joueurs WHERE id = ? AND role IN ('enseignant', 'admin') LIMIT 1", [$pid])->fetch();
            if (!$row) {
                eq_fail('Enseignant introuvable.', 404);
            }
            $names[] = (string)$row['username'];
        }
        $archCond = (empty($in['includeArchived']) && eq_column_exists('classes_groupes', 'archivee')) ? ' AND archivee = 0' : '';
        $n = eq_query('UPDATE classes_groupes SET prof_id = ?, modifie_le = ? WHERE prof_id = ?' . $archCond, [$to, eq_now(), $from])->rowCount();
        eq_log_audit_event((string)$staff['email'], 'class_teacher_reassign', "{$n} classe(s) de {$names[0]} transférée(s) à {$names[1]}", 'classes_groupes');
        eq_json(['ok' => true, 'updated' => $n]);
        break;
    }

    case 'admin_students': {
        // Élèves avec leurs classes, pour les déplacer à la main (recherche, sans classe, par classe, par niveau)
        $staff = eq_tools_require_admin_staff();
        $where = ["j.role = 'eleve'"];
        $params = [];
        $q = trim((string)($in['q'] ?? ''));
        if ($q !== '') {
            $where[] = '(j.username LIKE ? OR j.email LIKE ?)';
            $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], eq_str_sub($q, 0, 80)) . '%';
            $params[] = $like;
            $params[] = $like;
        }
        $niv = trim((string)($in['niveau'] ?? ''));
        if ($niv !== '' && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
            $where[] = 'j.niveau = ?';
            $params[] = $niv;
        }
        $filter = (string)($in['filter'] ?? 'all');
        if ($filter === 'none') {
            $where[] = 'NOT EXISTS (SELECT 1 FROM classes_membres cm0 WHERE cm0.joueur_id = j.id)';
        } elseif ($filter === 'class' && (int)($in['classeId'] ?? 0) > 0) {
            $where[] = 'EXISTS (SELECT 1 FROM classes_membres cm1 WHERE cm1.joueur_id = j.id AND cm1.classe_id = ?)';
            $params[] = (int)$in['classeId'];
        }
        $limit = max(1, min(300, (int)($in['limit'] ?? 150)));
        $offset = max(0, (int)($in['offset'] ?? 0));
        $whereSql = implode(' AND ', $where);
        $total = (int)eq_query("SELECT COUNT(*) FROM joueurs j WHERE {$whereSql}", $params)->fetchColumn();
        $rows = eq_query(
            "SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.derniere_cnx FROM joueurs j WHERE {$whereSql} ORDER BY j.username ASC LIMIT {$limit} OFFSET {$offset}",
            $params
        )->fetchAll();
        $ids = array_map(static fn($r) => (int)$r['id'], $rows);
        $byStudent = [];
        if ($ids) {
            $place = implode(',', array_fill(0, count($ids), '?'));
            $flagCol = eq_column_exists('classes_membres', 'ajoute_par_prof') ? 'cm.ajoute_par_prof' : '0';
            $mem = eq_query(
                "SELECT cm.joueur_id, cg.id, cg.nom, {$flagCol} AS par_prof FROM classes_membres cm JOIN classes_groupes cg ON cg.id = cm.classe_id WHERE cm.joueur_id IN ({$place}) ORDER BY cg.nom",
                $ids
            )->fetchAll();
            foreach ($mem as $m) {
                $byStudent[(int)$m['joueur_id']][] = ['id' => (int)$m['id'], 'nom' => (string)$m['nom'], 'parProf' => (int)$m['par_prof'] === 1];
            }
        }
        foreach ($rows as &$r) {
            $r['classes'] = $byStudent[(int)$r['id']] ?? [];
        }
        unset($r);
        eq_json(['ok' => true, 'items' => $rows, 'total' => $total]);
        break;
    }

    case 'admin_students_apply': {
        // Ajout / déplacement / retrait manuel d'élèves.
        // CONSENTEMENT : un déplacement garde l'origine de l'inscription (code d'invitation = consentie,
        // ajout par e-mail ou par l'admin = non consentie) seulement entre classes du MÊME enseignant ;
        // vers la classe d'un autre enseignant il devient non consenti ; un nouvel ajout par l'admin est non consenti
        // (l'enseignant ne peut pas réinitialiser le mot de passe de cet élève, l'admin le peut).
        $staff = eq_tools_require_admin_staff();
        $op = (string)($in['op'] ?? '');
        if (!in_array($op, ['add', 'move', 'remove'], true)) {
            eq_fail('Opération invalide.', 400);
        }
        $ids = [];
        foreach ((array)($in['joueurIds'] ?? []) as $raw) {
            $i = (int)$raw;
            if ($i > 0) {
                $ids[$i] = $i;
            }
        }
        $ids = array_slice(array_values($ids), 0, 300);
        if (!$ids) {
            eq_fail('Aucun élève sélectionné.', 400);
        }
        $toId = (int)($in['toClasseId'] ?? 0);
        $fromId = (int)($in['fromClasseId'] ?? 0); // 0 = toutes ses classes (déplacer / retirer)
        if ($op === 'remove') {
            $toId = 0; // ignoré : un retrait n'a pas de classe d'arrivée (journal d'audit cohérent)
        }
        if ($op === 'add') {
            $fromId = 0;
        }
        $toCls = null;
        if ($op !== 'remove') {
            $toCls = eq_assert_class_access($staff, $toId);
            // Comme `join` : pas de nouvelle inscription dans une classe archivée
            if (!empty($toCls['archivee'])) {
                eq_fail('La classe d\'arrivée est archivée : réactivez-la d\'abord.', 400);
            }
        }
        $fromCls = null;
        if ($fromId > 0) {
            $fromCls = eq_assert_class_access($staff, $fromId);
            if ($op === 'move' && $fromId === $toId) {
                eq_fail('Choisissez une classe d\'arrivée différente de la classe de départ.', 400);
            }
        }
        $hasFlag = eq_column_exists('classes_membres', 'ajoute_par_prof');
        $now = eq_now();
        $done = 0;
        $doneIds = [];
        // Requêtes groupées (au plus 300 élèves) plutôt qu'une série de requêtes par élève
        $place = implode(',', array_fill(0, count($ids), '?'));
        $eleveIds = array_map('intval', eq_query(
            "SELECT id FROM joueurs WHERE id IN ({$place}) AND role = 'eleve'",
            $ids
        )->fetchAll(PDO::FETCH_COLUMN));
        $pdo = eq_pdo();
        $pdo->beginTransaction();
        try {
            $memberships = []; // joueur_id => [classe_id => ajoute_par_prof]
            if ($eleveIds) {
                $placeE = implode(',', array_fill(0, count($eleveIds), '?'));
                $rows = eq_query(
                    'SELECT joueur_id, classe_id' . ($hasFlag ? ', ajoute_par_prof' : ', 0 AS ajoute_par_prof')
                    . " FROM classes_membres WHERE joueur_id IN ({$placeE})",
                    $eleveIds
                )->fetchAll();
                foreach ($rows as $m) {
                    $memberships[(int)$m['joueur_id']][(int)$m['classe_id']] = (int)$m['ajoute_par_prof'];
                }
            }
            // Enseignant responsable de chaque classe de départ (1 requête) pour le contrôle du consentement
            $classProf = [];
            $toProf = $toCls ? (int)($toCls['prof_id'] ?? 0) : 0;
            if ($op === 'move' && $memberships) {
                $clsIds = array_values(array_unique(array_merge(...array_map('array_keys', array_values($memberships)))));
                if ($clsIds) {
                    $placeC = implode(',', array_fill(0, count($clsIds), '?'));
                    foreach (eq_query("SELECT id, prof_id FROM classes_groupes WHERE id IN ({$placeC})", $clsIds)->fetchAll() as $c) {
                        $classProf[(int)$c['id']] = (int)($c['prof_id'] ?? 0);
                    }
                }
            }
            foreach ($eleveIds as $sid) {
                $mine = $memberships[$sid] ?? [];
                if ($op === 'add') {
                    if (!isset($mine[$toId])) {
                        eq_class_member_add($toId, $sid, true, $now);
                        $done++;
                        $doneIds[] = $sid;
                    }
                    continue;
                }
                $sources = $fromId > 0
                    ? (isset($mine[$fromId]) ? [$fromId => $mine[$fromId]] : [])
                    : $mine;
                if ($op === 'remove') {
                    if ($sources) {
                        $ph = implode(',', array_fill(0, count($sources), '?'));
                        eq_query(
                            "DELETE FROM classes_membres WHERE joueur_id = ? AND classe_id IN ({$ph})",
                            array_merge([$sid], array_keys($sources))
                        );
                        $done++;
                        $doneIds[] = $sid;
                    }
                    continue;
                }
                // move : l'inscription d'arrivée n'est « consentie » que si toutes celles de départ l'étaient
                // ET appartiennent au même enseignant que la classe d'arrivée (le consentement donné à un
                // enseignant ne se transmet pas à un autre).
                $consented = (bool)$sources && !in_array(1, $sources, true);
                if ($consented) {
                    foreach (array_keys($sources) as $srcId) {
                        if ((int)($classProf[$srcId] ?? 0) <= 0 || (int)($classProf[$srcId] ?? 0) !== $toProf) {
                            $consented = false;
                            break;
                        }
                    }
                }
                if (!isset($mine[$toId])) {
                    eq_class_member_add($toId, $sid, !$consented, $now);
                }
                unset($sources[$toId]);
                if ($sources) {
                    $ph = implode(',', array_fill(0, count($sources), '?'));
                    eq_query(
                        "DELETE FROM classes_membres WHERE joueur_id = ? AND classe_id IN ({$ph})",
                        array_merge([$sid], array_keys($sources))
                    );
                }
                $done++;
                $doneIds[] = $sid;
            }
            // Alignement niveau / filière : uniquement les comptes ÉLÈVES sélectionnés (jamais un enseignant
            // ou un admin glissé dans la liste), niveau et filière indépendamment, comme les autres actions.
            if ($op !== 'remove' && !empty($in['alignLevel']) && $toCls) {
                foreach ($eleveIds as $sid) {
                    eq_class_align_student($toCls, $sid, $now);
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        $label = ['add' => 'Ajout', 'move' => 'Déplacement', 'remove' => 'Retrait'][$op];
        $idsTxt = $doneIds ? ' — ids : ' . implode(', ', array_slice($doneIds, 0, 40)) . (count($doneIds) > 40 ? '…' : '') : '';
        eq_log_audit_event(
            (string)$staff['email'],
            'class_students_' . $op,
            "{$label} de {$done} élève(s)"
                . ($toCls ? ' vers « ' . $toCls['nom'] . ' »' : '')
                . ($fromCls ? ' depuis « ' . $fromCls['nom'] . ' »' : ($op === 'add' ? '' : ' depuis toutes leurs classes'))
                . $idsTxt,
            ($toId ?: $fromId) > 0 ? 'classes_groupes:' . ($toId ?: $fromId) : 'classes_membres'
        );
        eq_json(['ok' => true, 'processed' => $done]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
