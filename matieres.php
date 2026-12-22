<?php
/* =============================================================================
   MATIERES.PHP — EDUQUEST — Présentation publique des matières (référencement)
   -----------------------------------------------------------------------------
   Entièrement rendue par le serveur, sans JavaScript :
     - matieres.php          : toutes les matières actives du catalogue SQL ;
     - matieres.php?m=maths  : une matière, ses classes et les chapitres présents
                               dans la banque de questions (jamais les réponses).
   ============================================================================= */
require __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/seo.php';

$eqSubjects = eq_seo_subjects();
$eqId = is_string($_GET['m'] ?? null) ? $_GET['m'] : '';
$eqSubject = $eqSubjects[$eqId] ?? null;
$eqNotFound = isset($_GET['m']) && $eqSubject === null;

$eqLevels = [];
if (eq_db_ready()) {
    foreach (eq_catalog_get_levels(false) as $eqLvl) {
        $eqLevels[$eqLvl['id']] = $eqLvl['label'];
    }
}

/** Libellés des classes d'une matière, dans l'ordre scolaire. */
$eqLevelLabels = static fn(array $subject): array => array_intersect_key($eqLevels, array_flip($subject['allowedNiveaux']));

$eqChapters = [];
$eqTotal = 0;
if ($eqSubject !== null) {
    $eqLabels = $eqLevelLabels($eqSubject);
    try {
        $eqRows = eq_query(
            'SELECT level, chapitre, COUNT(*) AS n FROM questions_bank WHERE matiere = ? AND actif = 1 '
                . 'GROUP BY level, chapitre ORDER BY level, chapitre',
            [$eqId]
        )->fetchAll();
        foreach ($eqRows as $eqRow) {
            if (!isset($eqLabels[$eqRow['level']])) {
                continue;
            }
            $eqTotal += (int)$eqRow['n'];
            if (trim((string)$eqRow['chapitre']) !== '') {
                $eqChapters[$eqRow['level']][] = trim((string)$eqRow['chapitre']);
            }
        }
    } catch (Throwable $e) {
        $eqChapters = [];
        $eqTotal = 0;
    }
    $eqDesc = rtrim(trim($eqSubject['desc']), '.');
    $eqTitle = 'Réviser ' . $eqSubject['name'] . ' : quiz gratuits par classe — EDUQUEST';
    $eqMeta = $eqSubject['name'] . ' en quiz gratuits sur EDUQUEST' . ($eqDesc !== '' ? ' : ' . $eqDesc : '')
        . '. Classes : ' . implode(', ', $eqLabels) . '.';
    $eqPath = 'matieres.php?m=' . rawurlencode($eqId);
} elseif ($eqNotFound) {
    http_response_code(404);
    $eqTitle = 'Matière introuvable — EDUQUEST';
    $eqMeta = 'Cette matière n\'existe pas ou n\'est plus proposée sur EDUQUEST.';
    $eqPath = 'matieres.php';
} else {
    $eqTitle = 'Toutes les matières à réviser, de la 6e au BTS — EDUQUEST';
    $eqMeta = 'Maths, français, histoire, langues, sciences et enseignements professionnels : toutes les matières du collège, du lycée et du BTS à réviser en quiz gratuits.';
    $eqPath = 'matieres.php';
}
?>
<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <?php
    eq_seo_head($eqTitle, $eqMeta, $eqPath, !$eqNotFound);
    if ($eqSubject !== null) {
        eq_seo_json_ld([
            '@type' => 'BreadcrumbList',
            'itemListElement' => [
                ['@type' => 'ListItem', 'position' => 1, 'name' => 'Accueil', 'item' => eq_abs_url('')],
                ['@type' => 'ListItem', 'position' => 2, 'name' => 'Matières', 'item' => eq_abs_url('matieres.php')],
                ['@type' => 'ListItem', 'position' => 3, 'name' => $eqSubject['name']],
            ],
        ]);
    }
    ?>
    <meta name="theme-color" content="#0d1330">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="apple-touch-icon" href="Image/icon-180.png">
    <link rel="manifest" href="manifest.webmanifest">
    <link rel="stylesheet" href="<?= eq_asset('css/fonts.css') ?>">
    <link rel="stylesheet" href="<?= eq_asset('css/matieres.css') ?>">
</head>

<body>
    <header class="mat-top">
        <a class="mat-brand" href="index.php"><img src="Image/logo.svg" alt="" width="40" height="40"> EDUQUEST</a>
        <a class="mat-btn" href="dashboard.php">Jouer</a>
    </header>

    <main class="mat-main">
        <?php if ($eqSubject !== null): ?>
            <nav class="mat-crumbs" aria-label="Fil d'Ariane"><a href="index.php">Accueil</a> › <a href="matieres.php">Matières</a> › <span aria-current="page"><?= eq_e($eqSubject['name']) ?></span></nav>
            <h1>Réviser <?= eq_e($eqSubject['name']) ?></h1>
            <?php if ($eqDesc !== ''): ?><p class="mat-lead"><?= eq_e($eqDesc) ?>.</p><?php endif; ?>
            <p>Cette matière se révise en jouant pour les classes suivantes : <?= eq_e(implode(', ', $eqLabels)) ?>.
                <?php if ($eqTotal >= 10): ?>La banque compte <?= eq_e(number_format($eqTotal, 0, ',', ' ')) ?> questions, corrigées et classées par chapitre.<?php endif; ?></p>
            <p><a class="mat-btn" href="dashboard.php">Commencer à réviser</a></p>
            <?php if ($eqChapters !== []): ?>
                <h2>Chapitres par classe</h2>
                <?php foreach ($eqLabels as $eqLevelId => $eqLabel): if (empty($eqChapters[$eqLevelId])) { continue; } ?>
                    <section class="mat-card">
                        <h3><?= eq_e($eqLabel) ?></h3>
                        <ul>
                            <?php foreach ($eqChapters[$eqLevelId] as $eqChapter): ?><li><?= eq_e($eqChapter) ?></li><?php endforeach; ?>
                        </ul>
                    </section>
                <?php endforeach; ?>
            <?php endif; ?>
            <p><a href="matieres.php">Voir toutes les matières</a></p>
        <?php elseif ($eqNotFound): ?>
            <h1>Matière introuvable</h1>
            <p>Cette matière n'existe pas ou n'est plus proposée. <a href="matieres.php">Voir toutes les matières</a></p>
        <?php else: ?>
            <h1>Toutes les matières à réviser</h1>
            <p class="mat-lead">EDUQUEST est un jeu de révision gratuit et sans publicité pour les élèves du collège, du lycée et du BTS. Choisis ta matière, réponds aux quiz et gagne de l'expérience à chaque niveau.</p>
            <ul class="mat-grid">
                <?php foreach ($eqSubjects as $eqItemId => $eqItem): $eqItemLevels = array_values($eqLevelLabels($eqItem)); ?>
                    <li class="mat-card">
                        <h2><a href="matieres.php?m=<?= eq_e(rawurlencode((string)$eqItemId)) ?>"><?= eq_e($eqItem['name']) ?></a></h2>
                        <?php if ($eqItem['desc'] !== ''): ?><p><?= eq_e($eqItem['desc']) ?></p><?php endif; ?>
                        <?php if ($eqItemLevels !== []): ?><p class="mat-levels"><?= eq_e(implode(', ', $eqItemLevels)) ?></p><?php endif; ?>
                    </li>
                <?php endforeach; ?>
            </ul>
        <?php endif; ?>
    </main>

    <footer class="mat-footer"><a href="index.php">Accueil</a> · <a href="credits.php">Crédits</a> · <a href="legal.php">Mentions légales</a></footer>
</body>
</html>
