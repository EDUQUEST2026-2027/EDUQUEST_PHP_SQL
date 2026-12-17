/* =============================================================================
   TESTS/SKILLS-SUMMARY.TEST.JS — EDUQUEST v3.3.0
   Suite unitaire : moteur de synthèse de niveau & compétences (Bilan / Compétences),
   radar SVG 5 piliers, rapport texte et intégration workspace PHP / Dashboard.

   MODULES & FICHIERS TESTÉS :
   - js/core/skills-summary.js (SkillsSummary)
   - Contrôles croisés : dashboard.php, js/app.js, service-worker.js,
     .vscode/{settings,extensions,tasks,launch}.json, outils/dev-router.php

   CAS COUVERTS :
   1. Profil débutant (0 XP, 0 niveau) : aucun NaN, spécialité priorisée, conseil actionnable.
   2. Profil avancé : calcul rang/niveau, points forts, axes à consolider et paliers adaptatifs.
   3. Extraction d'étoiles `parseProgressLevels()` et repli conservateur.
   4. Rendu radar SVG (`renderRadarSvg`) avec échappement anti-XSS des libellés.
   5. Export texte lisible (`formatPlainTextReport`), config workspace PHP et câblage Dashboard/SW.

   EXÉCUTION : node --test tests/skills-summary.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SkillsSummary = require(path.join(ROOT, 'js/core/skills-summary.js'));

/**
 * Lit un fichier du dépôt en UTF-8 depuis la racine du projet.
 * @param {string} rel - Chemin relatif depuis la racine.
 * @returns {string} Contenu texte du fichier.
 */
function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('SkillsSummary : joueur débutant (0 XP, 0 niveaux) sans NaN et avec conseil actionnable', () => {
    const res = SkillsSummary.compute({
        xp: 0,
        coins: 30,
        totalScore: 0,
        subjects: [
            { id: 'maths', name: 'Mathématiques', totalLevels: 100, completedLevels: 0, starsEarned: 0, threeStarLevels: 0, isSpecialty: true },
            { id: 'francais', name: 'Français', totalLevels: 100, completedLevels: 0, starsEarned: 0, threeStarLevels: 0, isSpecialty: false },
        ],
        streak: { count: 0, best: 0, combo: 0, maxCombo: 0 },
        badges: { unlockedInTrack: 0, totalInTrack: 10, unlockedGlobal: 0, totalGlobal: 79 },
        quests: { claimed: 0, total: 4 },
    });

    assert.equal(res.levelInfo.level, 1);
    assert.equal(res.levelInfo.xpInLevel, 0);
    assert.equal(res.levelInfo.rank.id, 'apprenti');
    assert.equal(res.globalMasteryPct, 0);
    assert.equal(res.totals.overallAccuracyPct, null);
    assert.equal(res.strengths.length, 0);
    assert.equal(res.toConsolidate.length, 2);
    assert.equal(res.toConsolidate[0].id, 'maths'); // spécialité priorisée
    assert.ok(res.nextAction.includes('Mathématiques'));
    res.pillars.forEach(p => {
        assert.equal(Number.isFinite(p.score), true);
        assert.equal(p.score, 0);
    });
});

test('SkillsSummary : identifie correctement points forts, axes à consolider, paliers adaptatifs et rang', () => {
    const res = SkillsSummary.compute({
        xp: 1250,
        coins: 240,
        totalScore: 4800,
        subjects: [
            {
                id: 'maths',
                name: 'Mathématiques',
                totalLevels: 100,
                completedLevels: 18,
                starsEarned: 52,
                threeStarLevels: 16,
                isSpecialty: true,
                adaptive: {
                    tier: 'approfondissement',
                    recentResults: [
                        { ok: true, firstTry: true },
                        { ok: true, firstTry: true },
                        { ok: true, firstTry: true },
                        { ok: true, firstTry: true },
                    ],
                },
            },
            {
                id: 'anglais',
                name: 'Anglais',
                totalLevels: 100,
                completedLevels: 6,
                starsEarned: 8,
                threeStarLevels: 1,
                isSpecialty: false,
                adaptive: {
                    tier: 'remediation',
                    recentResults: [
                        { ok: false, firstTry: false },
                        { ok: false, firstTry: false },
                        { ok: true, firstTry: false },
                        { ok: false, firstTry: false },
                    ],
                },
            },
            {
                id: 'nsi',
                name: 'NSI & Numérique',
                totalLevels: 100,
                completedLevels: 10,
                starsEarned: 28,
                threeStarLevels: 8,
                isSpecialty: true,
                adaptive: {
                    tier: 'standard',
                    recentResults: [
                        { ok: true, firstTry: true },
                        { ok: true, firstTry: true },
                        { ok: true, firstTry: false },
                        { ok: true, firstTry: true },
                    ],
                },
            },
        ],
        streak: { count: 5, best: 10, combo: 4, maxCombo: 8 },
        badges: { unlockedInTrack: 12, totalInTrack: 20, unlockedGlobal: 15, totalGlobal: 79 },
        quests: { claimed: 3, total: 4 },
    });

    assert.equal(res.levelInfo.level, 13);
    assert.equal(res.levelInfo.xpInLevel, 50);
    assert.ok(res.globalMasteryPct >= 65);
    assert.notEqual(res.levelInfo.rank.id, 'apprenti');
    assert.equal(res.totals.totalCompleted, 34);
    assert.equal(res.totals.threeStarCount, 25);
    assert.equal(res.totals.accuracySource, 'adaptive');
    assert.equal(res.totals.overallAccuracyPct, 75); // 9/12

    // Points forts : Maths et NSI en tête
    assert.equal(res.strengths[0].id, 'maths');
    assert.equal(res.strengths[0].status.id, 'expert');
    assert.ok(res.strengths.some(s => s.id === 'nsi'));

    // Axe prioritaire : Anglais (palier remediation)
    assert.equal(res.toConsolidate[0].id, 'anglais');
    assert.equal(res.toConsolidate[0].status.id, 'consolidate');
    assert.match(res.toConsolidate[0].reason, /Consolidation/i);
});

test('SkillsSummary.parseProgressLevels extrait les étoiles et applique le repli conservateur', () => {
    const detailed = SkillsSummary.parseProgressLevels({
        levels: {
            1: { unlocked: true, stars: 3 },
            2: { unlocked: true, stars: 2 },
            3: { unlocked: true, stars: 1 },
            4: { unlocked: true, stars: 0 },
        },
    }, 0);
    assert.deepEqual(detailed, {
        completedLevels: 3,
        starsEarned: 6,
        threeStarLevels: 1,
        twoStarLevels: 1,
        oneStarLevels: 1,
    });

    const fallback = SkillsSummary.parseProgressLevels(null, 4);
    assert.equal(fallback.completedLevels, 4);
    assert.equal(fallback.starsEarned, 8);
});

test('SkillsSummary.renderRadarSvg produit un SVG valide et échappe les libellés', () => {
    const svg = SkillsSummary.renderRadarSvg([
        { id: 'a', label: '<script>alert(1)</script>', score: 80, color: '#ffd166' },
        { id: 'b', label: 'Précision', score: 65, color: '#6bca82' },
        { id: 'c', label: 'Régularité', score: 50, color: '#ff9f43' },
        { id: 'd', label: 'Polyvalence', score: 90, color: '#c084fc' },
        { id: 'e', label: 'Maîtrise', score: 70, color: '#5fd4e6' },
    ]);
    assert.match(svg, /^<svg\b/);
    assert.doesNotMatch(svg, /<script>/);
    assert.match(svg, /&lt;script&gt;/);
    assert.match(svg, /80%/);
});

test('SkillsSummary.formatPlainTextReport génère un bilan texte lisible', () => {
    const summary = SkillsSummary.compute({
        xp: 350,
        subjects: [
            { id: 'maths', name: 'Mathématiques', totalLevels: 100, completedLevels: 8, starsEarned: 22, threeStarLevels: 6 },
        ],
        streak: { count: 3, best: 5, combo: 2, maxCombo: 4 },
    });
    const txt = SkillsSummary.formatPlainTextReport(summary, { username: 'Alice', trackLabel: 'Terminale · Générale' });
    assert.match(txt, /EDUQUEST — Bilan de niveau & compétences/);
    assert.match(txt, /Alice/);
    assert.match(txt, /Niveau 4/);
    assert.match(txt, /Mathématiques/);
});

test('Configuration espace de travail PHP (.vscode + dev-router) valide et complète', () => {
    const settings = JSON.parse(read('.vscode/settings.json'));
    const extensions = JSON.parse(read('.vscode/extensions.json'));
    const tasks = JSON.parse(read('.vscode/tasks.json'));
    const launch = JSON.parse(read('.vscode/launch.json'));
    const router = read('outils/dev-router.php');

    assert.ok(settings['php.validate.executablePath']);
    assert.ok(settings['php.executablePath']);
    assert.equal(settings['phpserver.router'], 'outils/dev-router.php');
    assert.ok(Array.isArray(extensions.recommendations) && extensions.recommendations.includes('bmewburn.vscode-intelephense-client'));
    assert.ok(Array.isArray(tasks.tasks) && tasks.tasks.some(t => t.command && t.command.includes('php.exe')));
    assert.ok(Array.isArray(launch.configurations) && launch.configurations.some(c => c.url && c.url.includes('127.0.0.1:8000')));
    assert.match(router, /PHP_SAPI !== 'cli-server'/);
    assert.match(router, /includes\|outils\|sql\|storage\|tests\|docs\|node_modules/);
});

test('Intégration dashboard.php, app.js et service-worker.js pour la vue Bilan & Compétences', () => {
    const dashPhp = read('dashboard.php');
    const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    const swJs = read('service-worker.js');

    assert.match(dashPhp, /js\/core\/skills-summary\.js/);
    assert.match(swJs, /isAppCodeRequest/);
    assert.match(swJs, /\\\.\(php\|html\|js\|css\|webmanifest\)\$/i);
    assert.match(swJs, /CACHE_NAME/);
    assert.match(appJs, /function renderSkills\(/);
    assert.match(appJs, /window\._dashGoSkills\s*=/);
});
