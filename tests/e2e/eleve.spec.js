/* =============================================================================
   TESTS/E2E/ELEVE.SPEC.JS — Parcours élève dans le navigateur
   -----------------------------------------------------------------------------
   1. Bandeau cookies : refus mémorisé après rechargement
   2. Inscription : case « 15 ans ou accord parental » obligatoire, puis compte créé
   3. Déconnexion, mauvais mot de passe refusé, reconnexion
   4. Quiz : tableau de bord → matière → carte → niveau 1 → réponse corrigée et
      progression envoyée au serveur (api/sync.php)
   5. Pages réservées : un élève n'ouvre ni l'espace prof ni le panneau admin
   ============================================================================= */

'use strict';

const {
    test, expect, PASSWORD, allowErrors,
    openAccountModal, registerPupil, loginUI, login,
} = require('./helpers');

test.skip(!PASSWORD, 'EQ_TEST_PASSWORD non défini (tests navigateur ignorés)');

test.describe('Bandeau cookies', () => {
    test.use({ presetCookies: false });

    test('« Continuer sans accepter » est mémorisé', async ({ page }) => {
        await page.goto('/index.php');
        await expect(page.locator('.eqck-root')).toBeVisible();
        await page.locator('#eqckRefuse').click();
        await expect(page.locator('.eqck-root')).toHaveCount(0);
        await page.reload();
        await expect(page.locator('#openLoginBtn')).toBeVisible();
        await expect(page.locator('.eqck-root')).toHaveCount(0);
    });
});

test('Inscription élève : accord obligatoire, puis compte créé et connecté', async ({ page }) => {
    await page.goto('/index.php');
    await openAccountModal(page);
    await page.locator('#tabRegister').click();
    const username = `E2eAge${Date.now().toString(36)}`;
    await page.locator('#regUsername').fill(username);
    await page.locator('#regEmail').fill(`${username.toLowerCase()}@example.test`);
    await page.locator('#regPassword').fill(PASSWORD);
    await page.locator('#regConfirm').fill(PASSWORD);

    // Sans la case « 15 ans ou accord parental » : refus, la modale reste ouverte
    await page.locator('#registerBtn').click();
    await expect(page.locator('#panelRegister')).toBeVisible();
    let session = await (await page.request.get('/api/session.php')).json();
    expect(session.user).toBeNull();

    await page.locator('#regAgeOk').check();
    await page.locator('#registerBtn').click();
    await expect(page.locator('#modalLogin')).toBeHidden();
    session = await (await page.request.get('/api/session.php')).json();
    expect(session.user).toMatchObject({ username, role: 'eleve' });

    // La modale « Mon compte » affiche maintenant le profil
    await openAccountModal(page);
    await expect(page.locator('#userInfo')).toBeVisible();
    await expect(page.locator('#userNameDisplay')).toContainText(username);
});

test('Déconnexion, mauvais mot de passe refusé puis reconnexion', async ({ page }) => {
    const { email } = await registerPupil(page);

    await openAccountModal(page);
    await page.locator('#logoutBtn').click();
    await expect.poll(async () => (await (await page.request.get('/api/session.php')).json()).user).toBeNull();

    allowErrors(page, /HTTP 401 POST \/api\/auth\.php/);
    await loginUI(page, email, 'mauvais-Mot-de-passe-9');
    await expect(page.locator('.notification.error')).toBeVisible();
    await expect(page.locator('#panelLogin')).toBeVisible();
    expect((await (await page.request.get('/api/session.php')).json()).user).toBeNull();

    await login(page, email);
    await page.locator('#mainPage').getByText('JOUER').click();
    await expect(page).toHaveURL(/dashboard\.php/);
});

test('Quiz : une matière, le niveau 1, une réponse corrigée et synchronisée', async ({ page }) => {
    const { username } = await registerPupil(page);

    await page.locator('#mainPage').getByText('JOUER').click();
    await expect(page).toHaveURL(/dashboard\.php/);
    await expect(page.getByText(`Salut, ${username}`)).toBeVisible();

    const subjects = page.locator('.dash-subject-card');
    await expect(subjects.first()).toBeVisible();
    expect(await subjects.count()).toBeGreaterThan(3);
    await subjects.first().click();

    await expect(page).toHaveURL(/map\.php\?matiere=/);
    const level1 = page.locator('.level-dot.active').first();
    await expect(level1).toBeVisible();
    await expect(page.locator('.level-dot.locked').first()).toBeVisible();
    await level1.click();

    const modal = page.locator('#level-modal');
    await expect(modal).toBeVisible();
    await expect(page.locator('#modal-quiz-question')).not.toBeEmpty();
    const options = page.locator('#modal-quiz-body .dash-option-btn');
    await expect(options.first()).toBeVisible();
    expect(await options.count()).toBeGreaterThanOrEqual(2);

    // La progression part vers le serveur après la réponse
    const synced = page.waitForResponse((r) => r.url().includes('/api/sync.php') && r.request().method() === 'POST');
    await options.first().click();

    await expect(page.locator('#modal-quiz-feedback')).not.toBeEmpty();
    await expect(page.locator('#modal-quiz-body .dash-option-btn.correct')).toHaveCount(1);
    const res = await synced;
    expect(res.status()).toBe(200);
    expect((await res.json()).ok).toBe(true);

    // Après une réponse, on peut toujours quitter la question
    await expect(page.locator('#modal-quiz-quit, #modal-quiz-continue, #modal-quiz-next').first()).toBeVisible();
});

test('Un élève n\'ouvre ni l\'espace prof ni le panneau admin', async ({ page }) => {
    const { email } = await registerPupil(page);

    await page.goto('/prof.php');
    await expect(page).toHaveURL(/index\.php/);

    await page.goto('/admin.php');
    await expect(page.locator('#admLoginPass')).toBeVisible();
    await expect(page.getByText('Espace administrateur', { exact: false })).toHaveCount(0);

    // Même en tapant son propre mot de passe, un élève ne déverrouille pas le panneau
    allowErrors(page, /HTTP 40[13] POST \/api\/auth\.php/);
    await page.locator('#admLoginEmail').fill(email);
    await page.locator('#admLoginPass').fill(PASSWORD);
    await page.getByRole('button', { name: 'Déverrouiller le panneau' }).click();
    await expect(page.locator('#admLoginPass')).toBeVisible();
    const session = await (await page.request.get('/api/session.php')).json();
    expect(session.adminPanelUnlocked).toBe(false);
});
