<?php
/* =============================================================================
   PROF.PHP — EDUQUEST v3.2.0 — Espace Enseignant dédié (PHP 8 + MySQL prioritaire)
   -----------------------------------------------------------------------------
   Interface 100 % métier dédiée aux professeurs (et accessible aux admins) :
     - Gestion complète de ses classes (création, édition, archivage, code,
       lien d'invitation direct, projection plein écran & QR Code SVG local)
     - Tableau de bord de classe, matrice Élèves × Matières & erreurs fréquentes
     - Alertes automatiques (élèves en difficulté ou inactifs)
     - Fiche Élève détaillée + Coups de pouce pédagogiques + Carnet privé +
       Mot de passe temporaire (cloisonnement strict aux classes de l'enseignant)
     - Missions & Devoirs (api/assignments.php), Annonces & Messages
       (api/teacher-messages.php) et Questions & Signalements (api/questions.php)
   Documentation complète : docs/ESPACE_ENSEIGNANT.md
   ============================================================================= */
require __DIR__ . '/includes/bootstrap.php';

// Page réservée au personnel : un visiteur ou un élève est renvoyé vers l'accueil
// (les routes api/teacher*.php refusent déjà tout accès non autorisé côté serveur).
if (eq_db_ready()) {
    $eqProfUser = eq_current_user();
    if (!$eqProfUser || (!eq_is_teacher($eqProfUser) && !eq_has_admin_role($eqProfUser))) {
        header('Location: index.php', true, 302);
        exit;
    }
}
?>
<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <?php eq_head_bridge(false, null, null, 'menu'); ?>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>EDUQUEST — Espace Enseignant</title>
    <meta name="description" content="EDUQUEST — Espace Enseignant : gérez vos classes, suivez la progression de vos élèves et accompagnez-les au quotidien.">
    <meta name="robots" content="noindex, nofollow">
    <meta name="theme-color" content="#0d1330">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700;900&family=Rajdhani:wght@400;600;700&display=swap">
    <link rel="stylesheet" href="<?= eq_asset('css/prof.css') ?>">
    <link rel="manifest" href="manifest.webmanifest">
</head>
<body>
    <header class="prf-top">
        <div class="prf-brand">
            <button type="button" class="prf-burger" id="prfBurgerBtn" aria-label="Ouvrir le menu" hidden>☰</button>
            <span class="prf-logo" aria-hidden="true">
                <svg class="eq-icon eq-icon--cyan" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M22 10L12 5 2 10l10 5 10-5z" fill="currentColor" fill-opacity="0.2"/>
                    <path d="M6 12.5V17c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5"/>
                    <path d="M22 10v6"/>
                </svg>
            </span>
            <div>
                <h1>EDUQUEST</h1>
                <p>Espace Enseignant</p>
            </div>
        </div>
        <div class="prf-top-right">
            <span class="prf-mode-pill" id="prfModePill"></span>
            <a class="prf-btn prf-btn-ghost" href="dashboard.php" title="Tester le parcours élève">🎮 Vue élève</a>
            <a class="prf-btn prf-btn-ghost" href="index.php" title="Revenir à l'accueil">← Accueil</a>
        </div>
    </header>

    <main id="prfApp" class="prf-root">
        <div class="prf-loading-shell">Chargement de l'Espace Enseignant…</div>
    </main>

    <div id="prfDrawerHost"></div>
    <div id="prfModalHost"></div>
    <div id="prfToast" class="prf-toast" aria-live="polite"></div>

    <script src="<?= eq_asset('js/core/icons.js') ?>"></script>
    <script src="<?= eq_asset('js/db.js') ?>"></script>
    <script src="<?= eq_asset('js/core/curriculum.js') ?>"></script>
    <script src="<?= eq_asset('js/admin-store.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/prof-api.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/qr-svg.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/classes-view.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/class-detail-view.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/assignments-view.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/messages-view.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/questions-view.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/student-drawer.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/prof-app.js') ?>"></script>
    <script src="<?= eq_asset('js/cookies.js') ?>"></script>
</body>
</html>
