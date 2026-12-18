/* =============================================================================
   TESTS/E2E/HELPERS.JS — Outils communs aux parcours navigateur (Playwright)
   -----------------------------------------------------------------------------
   - Comptes de test créés par tests/integration/seed-accounts.php
   - Surveillance des erreurs JavaScript de la page (toute exception = échec)
   - Gestes répétés : bandeau cookies, inscription, connexion, déverrouillage admin
   ============================================================================= */

'use strict';

const { test: base, expect } = require('@playwright/test');

const PASSWORD = process.env.EQ_TEST_PASSWORD || '';

const ACCOUNTS = {
    prof: 'ci-prof1@example.test',
    prof2: 'ci-prof2@example.test',
    admin: 'ci-admin@example.test',
};

/** Identifiant unique par exécution (évite les collisions entre relances sur la même base). */
function uniqueId(prefix) {
    return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

/**
 * Fixture `test` : chaque page est surveillée. Une exception JS non rattrapée,
 * un console.error ou une réponse HTTP ≥ 400 fait échouer le test, avec la liste.
 * Les erreurs attendues (ex. 401 d'un mauvais mot de passe) se déclarent
 * avec `allowErrors(page, /motif/)`.
 */
/**
 * Enregistre d'avance le refus des cookies optionnels : le bandeau (qui s'ouvre
 * 600 ms après le chargement) ne recouvre plus les boutons pendant les parcours.
 */
/**
 * Relève toute violation de la politique CSP (script-src 'self', sans 'unsafe-inline') :
 * un gestionnaire inline ou un eval oublié serait bloqué dans le navigateur de l'élève.
 */
async function watchCsp(context) {
    await context.exposeBinding('__eqCspViolation', ({ page }, detail) => {
        if (page && page._eqCsp) page._eqCsp.push(detail);
    });
    await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
            window.__eqCspViolation(`${e.violatedDirective} bloque ${e.blockedURI || 'inline'} (${e.sourceFile || location.pathname}:${e.lineNumber})`);
        });
    });
}

async function presetCookieChoice(context) {
    await context.addInitScript(() => {
        try {
            if (!localStorage.getItem('eduquest_cookie_consent')) {
                localStorage.setItem('eduquest_cookie_consent', JSON.stringify({
                    v: 1, choice: 'refused', analytics: false, marketing: false, ts: new Date().toISOString(),
                }));
            }
        } catch (_) { /* stockage indisponible */ }
    });
}

/**
 * Réponses toujours tolérées : les rapports CSP (mode « Report-Only ») sont
 * limités en débit par le serveur ; un 429 sur cet envoi n'affecte pas l'élève.
 */
const ALWAYS_ALLOWED = [/^HTTP 429 POST \/api\/csp-report\.php$/];

/** Surveille les erreurs JS et réponses HTTP ≥ 400 d'une page ; renvoie la liste à vérifier en fin de test. */
function watchErrors(page) {
    const problems = [];
    page._eqCsp = problems;
    page._eqAllowed = page._eqAllowed || [...ALWAYS_ALLOWED];
    page.on('pageerror', (err) => problems.push(`Exception JS : ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const text = msg.text();
        // Les ressources en échec sont relevées avec leur adresse par l'écouteur « response »
        if (text.startsWith('Failed to load resource')) return;
        if (page._eqAllowed.some((re) => re.test(text))) return;
        problems.push(`console.error : ${text}`);
    });
    page.on('response', (res) => {
        if (res.status() < 400) return;
        const line = `HTTP ${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`;
        if (page._eqAllowed.some((re) => re.test(line))) return;
        problems.push(line);
    });
    return problems;
}

/** Ouvre un second navigateur indépendant (autre utilisateur), surveillé comme `page`. */
async function newUserPage(browser) {
    const context = await browser.newContext();
    await watchCsp(context);
    await presetCookieChoice(context);
    const page = await context.newPage();
    const problems = watchErrors(page);
    return { context, page, problems };
}

const test = base.extend({
    // Mettre à false (test.use) pour voir le vrai bandeau cookies
    presetCookies: [true, { option: true }],
    page: async ({ page, presetCookies }, use) => {
        await watchCsp(page.context());
        if (presetCookies) await presetCookieChoice(page.context());
        const problems = watchErrors(page);
        await page.goto('about:blank');
        await use(page);
        expect(problems, `Erreurs relevées dans la page :\n${problems.join('\n')}`).toEqual([]);
    },
});

function allowErrors(page, regex) {
    (page._eqAllowed = page._eqAllowed || [...ALWAYS_ALLOWED]).push(regex);
}


/** Ouvre la modale « Mon compte » de l'accueil. */
async function openAccountModal(page) {
    await page.locator('#openLoginBtn').click();
    await expect(page.locator('#modalLogin')).toBeVisible();
}

/** Inscrit un nouvel élève depuis l'accueil (formulaire réel). Retourne ses identifiants. */
async function registerPupil(page) {
    const username = uniqueId('E2e');
    const email = `${username.toLowerCase()}@example.test`;
    await page.goto('/index.php');
    await openAccountModal(page);
    await page.locator('#tabRegister').click();
    await page.locator('#regUsername').fill(username);
    await page.locator('#regEmail').fill(email);
    await page.locator('#regPassword').fill(PASSWORD);
    await page.locator('#regConfirm').fill(PASSWORD);
    await page.locator('#regAgeOk').check();
    await page.locator('#registerBtn').click();
    await expect(page.locator('#modalLogin')).toBeHidden();
    return { username, email };
}

/** Connexion par le formulaire de l'accueil. */
async function loginUI(page, email, password = PASSWORD) {
    await page.goto('/index.php');
    await openAccountModal(page);
    await page.locator('#loginEmail').fill(email);
    await page.locator('#loginPassword').fill(password);
    await page.locator('#classicLogin').click();
}

/** Connexion réussie : la modale se ferme et la session serveur est ouverte. */
async function login(page, email) {
    await loginUI(page, email);
    await expect(page.locator('#modalLogin')).toBeHidden();
    await expect.poll(async () => {
        const res = await page.request.get('/api/session.php');
        const json = await res.json();
        return json.user && json.user.email;
    }).toBe(email);
}

/** Ouvre admin.php et déverrouille le panneau avec le mot de passe. */
async function unlockAdmin(page, password = PASSWORD) {
    await page.goto('/admin.php');
    await expect(page.locator('#admLoginPass')).toBeVisible();
    await page.locator('#admLoginPass').fill(password);
    await page.getByRole('button', { name: 'Déverrouiller le panneau' }).click();
}

module.exports = {
    test,
    expect,
    PASSWORD,
    ACCOUNTS,
    uniqueId,
    allowErrors,
    presetCookieChoice,
    newUserPage,
    openAccountModal,
    registerPupil,
    loginUI,
    login,
    unlockAdmin,
};
