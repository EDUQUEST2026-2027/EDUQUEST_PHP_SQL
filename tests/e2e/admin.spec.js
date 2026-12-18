/* =============================================================================
   TESTS/E2E/ADMIN.SPEC.JS — Panneau d'administration dans le navigateur
   -----------------------------------------------------------------------------
   1. Mauvais mot de passe : l'écran de verrouillage reste affiché, avec un message
   2. Déverrouillage, tableau d'accueil, puis CHAQUE rubrique du menu s'ouvre
      sans erreur JavaScript
   3. Rubrique « Membres » : un élève tout juste inscrit y apparaît
   4. « Verrouiller » referme le panneau sans couper la session de jeu
   ============================================================================= */

'use strict';

const {
    test, expect, PASSWORD, ACCOUNTS, allowErrors, login, unlockAdmin,
    registerPupil, newUserPage,
} = require('./helpers');

test.skip(!PASSWORD, 'EQ_TEST_PASSWORD non défini (tests navigateur ignorés)');

async function adminSession(page) {
    return (await page.request.get('/api/session.php')).json();
}

test('Mauvais mot de passe : le panneau admin reste verrouillé', async ({ page }) => {
    await login(page, 'ci-admin2@example.test');
    allowErrors(page, /HTTP 40[13] POST \/api\/auth\.php/);
    await unlockAdmin(page, 'mauvais-Mot-de-passe-9');
    await expect(page.locator('#admLoginErr')).not.toBeEmpty();
    await expect(page.locator('#admLoginPass')).toBeVisible();
    await expect(page.getByText('Bonjour CiAdmin2')).toHaveCount(0);
    await expect(page.locator('.adm-nav-item')).toHaveCount(0);
});

test('Admin : déverrouillage, toutes les rubriques, membres, verrouillage', async ({ page, browser }) => {
    // Un élève s'inscrit dans un autre navigateur, pour le retrouver dans « Membres »
    const pupil = await newUserPage(browser);
    let pupilName;
    try {
        ({ username: pupilName } = await registerPupil(pupil.page));
        expect(pupil.problems, pupil.problems.join('\n')).toEqual([]);
    } finally {
        await pupil.context.close();
    }

    await login(page, ACCOUNTS.admin);
    await unlockAdmin(page);
    await expect(page.getByText('Bonjour CiAdmin')).toBeVisible();
    expect((await adminSession(page)).adminPanelUnlocked).toBe(true);

    // Chaque rubrique du menu latéral s'affiche (les erreurs JS font échouer le test)
    const nav = page.locator('.adm-nav-item');
    const count = await nav.count();
    expect(count).toBeGreaterThan(10);
    const labels = [];
    for (let i = 0; i < count; i++) labels.push((await nav.nth(i).innerText()).trim());
    for (const label of labels) {
        await test.step(`Rubrique « ${label} »`, async () => {
            const item = page.locator('.adm-nav-item', { hasText: label }).first();
            await item.click();
            await expect(item).toHaveClass(/active/);
            await expect(page.locator('#admLoginPass')).toHaveCount(0);
        });
    }

    // L'élève inscrit plus haut apparaît dans « Membres »
    await page.locator('.adm-nav-item', { hasText: 'Membres' }).first().click();
    await expect(page.getByText(pupilName).first()).toBeVisible();

    // Verrouiller : retour à l'écran de mot de passe, la session de jeu reste ouverte
    await page.getByRole('button', { name: /Verrouiller/ }).first().click();
    await expect(page.locator('#admLoginPass')).toBeVisible();
    const session = await adminSession(page);
    expect(session.adminPanelUnlocked).toBe(false);
    expect(session.user && session.user.email).toBe(ACCOUNTS.admin);
});
