/* =============================================================================
   TESTS/E2E/PLAYWRIGHT.CONFIG.JS — Tests de bout en bout dans un vrai navigateur
   -----------------------------------------------------------------------------
   Pilote Chromium (Playwright) sur un serveur PHP LOCAL relié à une base de
   TEST : jamais contre la production. Playwright n'est qu'une dépendance de
   développement (devDependencies) : rien n'est ajouté au site déployé.

   Prérequis (voir .github/workflows/ci.yml, job « e2e ») :
     - base de test migrée : php outils/migrate.php
     - comptes de test     : php tests/integration/seed-accounts.php "$EQ_TEST_PASSWORD"
     - EQ_TEST_PASSWORD défini (même mot de passe que pour seed-accounts.php)
   Usage : npm run test:e2e        (démarre php -S s'il ne tourne pas déjà)
           EQ_BASE_URL=http://127.0.0.1:8099 npm run test:e2e
   ============================================================================= */

'use strict';

const path = require('node:path');
const { defineConfig, devices } = require('@playwright/test');

const BASE = process.env.EQ_BASE_URL || 'http://127.0.0.1:8099';
const ROOT = path.resolve(__dirname, '..', '..');
const port = new URL(BASE).port || '80';

module.exports = defineConfig({
    testDir: __dirname,
    testMatch: '*.spec.js',
    outputDir: path.join(ROOT, 'test-results', 'e2e'),
    // Les parcours partagent la même base : exécution séquentielle, plus lisible et sans course
    fullyParallel: false,
    workers: 1,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    timeout: 60_000,
    expect: { timeout: 10_000 },
    reporter: process.env.CI
        ? [['list'], ['html', { outputFolder: path.join(ROOT, 'playwright-report'), open: 'never' }], ['github']]
        : [['list']],
    use: {
        baseURL: BASE,
        locale: 'fr-FR',
        timezoneId: 'Europe/Paris',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        // Les sons du jeu ne doivent pas gêner l'exécution sans tête
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] },
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ],
    // Réutilise le serveur déjà lancé (CI) ou en démarre un pour un lancement local
    webServer: {
        command: `php -S 127.0.0.1:${port} outils/dev-router.php`,
        cwd: ROOT,
        url: `${BASE}/api/session.php`,
        reuseExistingServer: true,
        timeout: 20_000,
        env: { PHP_CLI_SERVER_WORKERS: '4' },
    },
});
