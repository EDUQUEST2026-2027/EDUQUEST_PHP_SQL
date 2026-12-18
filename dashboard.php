<?php
/* =============================================================================
   DASHBOARD.PHP — EDUQUEST v3.3.0 (PHP 8 + MySQL SQL-First / secours PWA)
   Tableau de bord élève : sélecteurs classe & 19 filières, Bilan & Compétences
   (radar SVG via skills-summary.js), missions quotidiennes, 47 matières,
   boutique (98 articles), 79 succès et quiz adaptatif avec correction serveur.
   eq_head_bridge(true) injecte aussi les questions publiques de questions_bank.
   ============================================================================= */
require __DIR__ . '/includes/bootstrap.php';
$eqDashUser = eq_current_user();
$eqDashLevel = ($eqDashUser && !empty($eqDashUser['niveau']) && is_string($eqDashUser['niveau']))
    ? trim($eqDashUser['niveau'])
    : null;
?>
<!DOCTYPE html>
<html lang="fr">
<!--
  DASHBOARD.PHP — EDUQUEST v3.3.0 (PHP + MySQL)
  Tableau de bord : sélecteurs classe & 19 filières cohérentes, bilan de niveau & compétences, missions repliables, 47 matières (dont Allemand), boutique (98 articles), 79 succès et quiz adaptatif.
-->
<head>
    <meta charset="UTF-8">
    <?php eq_head_bridge(true, null, $eqDashLevel, 'full'); ?>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Mon tableau de bord — EDUQUEST</title>
    <meta name="description" content="EDUQUEST — Explore les matières, réponds aux quiz et personnalise ton avatar.">
    <meta name="theme-color" content="#0d1330">
    <meta name="robots" content="index, follow">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="EDUQUEST">
    <meta property="og:title" content="Mon tableau de bord — EDUQUEST">
    <meta property="og:description" content="Progression, badges et avatars : tout ton avancement EDUQUEST au même endroit.">
    <meta property="og:image" content="Image/logo.svg">
    <meta name="twitter:card" content="summary_large_image">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="preload" href="fonts/Silkscreen-Regular.woff2" as="font" type="font/woff2" crossorigin>
    <link rel="stylesheet" href="<?= eq_asset('css/fonts.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/global.css') ?>">
    <?php /* Les 5 feuilles de css/pages/ restent TOUTES chargées, dans l'ordre de css/style.css :
             des règles partagées (.modal-overlay dans map.css, .dash-option-btn dans dashboard.css…)
             servent aux modales de connexion/options et aux quiz de toutes les pages de jeu. */ ?>
    <link rel="stylesheet" href="<?= eq_asset('css/pages/home-modals.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/pages/map.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/pages/dashboard.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/pages/game-components.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/pages/responsive-skills.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/quests.css') ?>">
    <link rel="manifest" href="manifest.webmanifest">
</head>

<body>
    <div class="background"></div>
    <div class="stars" id="stars"></div>
    <div class="clouds" id="clouds"></div>

    <!-- Accès direct aux options (modale sur place, sans quitter le tableau de bord) -->
    <button type="button" class="options-wheel floating" id="openOptionsBtn" onclick="window._openOptionsModal && window._openOptionsModal()" title="Options" aria-label="Options"><svg class="eq-icon eq-icon--gold" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="currentColor" fill-opacity="0.22"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>

    <main class="container" id="dashboardPage" style="justify-content: flex-start; padding-top: 30px;">
        <div id="siteAnnouncement" class="site-announcement-banner" hidden></div>
        <div id="dashboard-app" style="width: 100%; max-width: 960px;"></div>
        <a class="dash-back-btn" href="index.php"><svg class="eq-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> RETOUR AU MENU</a>
    </main>

    <footer>
        <div class="footer">Version <?= eq_e(EQ_VERSION) ?></div>
        <div class="legal-links"><a href="credits.php">✨ Crédits</a> · <a href="legal.php">Mentions légales</a> · <a href="legal.php#cookies" onclick="if(window.EduCookies){event.preventDefault();window.dispatchEvent(new Event('eduquest:cookie-reopen'));}">Cookies</a></div>
    </footer>

    <script src="js/core/icons.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="<?= eq_asset('js/db.js') ?>"></script>
    <script src="js/core/curriculum.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="<?= eq_asset('js/admin-store.js') ?>"></script>
    <script src="js/quiz-engine.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/core/audio-manager.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="<?= eq_asset('js/core/quiz-timer.js') ?>"></script>
    <script src="js/core/adaptive-engine.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/ai-provider.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="<?= eq_asset('js/core/game-rules.js') ?>"></script>
    <script src="<?= eq_asset('js/core/quiz-session.js') ?>"></script>
    <script src="js/core/skills-summary.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="<?= eq_asset('js/features/daily-quests.js') ?>"></script>
    <script src="<?= eq_asset('js/features/teacher-hub.js') ?>"></script>
    <script src="<?= eq_asset('js/pages/home-auth-options.js') ?>"></script>
    <script src="<?= eq_asset('js/pages/dashboard-page.js') ?>"></script>
    <script src="<?= eq_asset('js/app.js') ?>"></script>
    <script src="js/cookies.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
</body>
</html>
