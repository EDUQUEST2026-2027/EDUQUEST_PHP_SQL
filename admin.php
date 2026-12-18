<?php
/* =============================================================================
   ADMIN.PHP — EDUQUEST v3.4.0 (PHP 8 + MySQL prioritaire / mode secours JS)
   Console d'administration sécurisée : authentification admin + PIN optionnel +
   verrouillage d'inactivité + journaux connexions/brute-force & audit ; gestion
   des membres, 9 niveaux, 19 filières, 47 matières, banque SQL & générateur n8n,
   boutique (98), 79 succès, quêtes, Multi-IA/n8n, médias et diagnostic SQL.
   ============================================================================= */
require __DIR__ . '/includes/bootstrap.php';
?>
<!DOCTYPE html>
<html lang="fr">
<!--
  ADMIN.PHP — EDUQUEST v3.4.0 (PHP + MySQL prioritaire)
  Panneau d'administration : membres, niveaux, filières, matières, banque de questions SQL & n8n, logs anti-brute-force, diagnostic SQL, boutique, succès, quêtes et crédits.
-->
<head>
    <meta charset="UTF-8">
    <?php eq_head_bridge(); ?>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>EDUQUEST — Administration</title>
    <meta name="description" content="EDUQUEST — Panneau d'administration : membres, niveaux, matières et contenus.">
    <meta name="robots" content="noindex, nofollow">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="stylesheet" href="<?= eq_asset('css/fonts.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/admin.css') ?>">
    <link rel="manifest" href="manifest.webmanifest">
</head>
<body>
    <header class="adm-top">
        <div class="adm-brand">
            <span class="adm-logo"><svg class="eq-icon eq-icon--gold" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" fill="currentColor" fill-opacity="0.2"/><path d="M9.5 12l1.8 1.8 3.5-3.8"/></svg></span>
            <div>
                <h1>EDUQUEST</h1>
                <p>Panneau d'administration</p>
            </div>
        </div>
        <div class="adm-top-right">
            <span class="adm-mode" id="admMode"></span>
            <a class="adm-btn" href="prof.php" title="Ouvrir l'interface Enseignant complète (classes, suivi, missions, annonces)">🎓 Interface Prof</a>
            <a class="adm-btn adm-btn-ghost" href="index.php" title="Revenir au jeu"><svg class="eq-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Retour au jeu</a>
        </div>
    </header>

    <main id="admApp" class="adm-main"></main>
    <div id="admToast" class="adm-toast" aria-live="polite"></div>

    <script src="<?= eq_asset('js/core/icons.js') ?>"></script>
    <script src="<?= eq_asset('js/db.js') ?>"></script>
    <script src="<?= eq_asset('js/core/curriculum.js') ?>"></script>
    <script src="<?= eq_asset('js/core/game-rules.js') ?>"></script>
    <script src="<?= eq_asset('js/admin-store.js') ?>"></script>
    <script src="<?= eq_asset('js/quiz-engine.js') ?>"></script>
    <script src="<?= eq_asset('js/core/audio-manager.js') ?>"></script>
    <script src="<?= eq_asset('js/core/adaptive-engine.js') ?>"></script>
    <script src="<?= eq_asset('js/ai-provider.js') ?>"></script>
    <script src="<?= eq_asset('js/features/daily-quests.js') ?>"></script>
    <script src="<?= eq_asset('js/app.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/js-sql-importer.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/system-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/system-tools-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/prof/qr-svg.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/totp-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/bank-health-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/chapters-recalc.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/questions-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/csp-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/logs-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/analytics-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/students-classes-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/classes-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/events-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/teacher-policy-panel.js') ?>"></script>
    <script src="<?= eq_asset('js/admin/member-data-modal.js') ?>"></script>
    <script src="<?= eq_asset('js/admin.js') ?>"></script>
    <script src="<?= eq_asset('js/cookies.js') ?>"></script>
</body>
</html>
