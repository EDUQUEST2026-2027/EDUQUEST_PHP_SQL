/* =============================================================================
   TESTS/E2E/PROF.SPEC.JS — Parcours enseignant ↔ élève dans le navigateur
   -----------------------------------------------------------------------------
   1. Un enseignant crée une classe depuis prof.php et obtient un code
   2. Un élève (autre navigateur) rejoint la classe avec ce code depuis son
      tableau de bord
   3. L'enseignant voit l'élève dans sa classe (compteur + fiche de classe)
   4. Cloisonnement : un autre enseignant ne voit pas cette classe
   ============================================================================= */

'use strict';

const {
    test, expect, PASSWORD, ACCOUNTS, uniqueId, login, registerPupil, newUserPage,
} = require('./helpers');

test.skip(!PASSWORD, 'EQ_TEST_PASSWORD non défini (tests navigateur ignorés)');

test('Classe créée par le prof, rejointe par un élève, visible du seul prof', async ({ page, browser }) => {
    const className = uniqueId('Classe E2E ');

    // 1. L'enseignant crée la classe
    await login(page, ACCOUNTS.prof);
    await page.goto('/prof.php');
    await expect(page.getByText('Espace Enseignant')).toBeVisible();
    await page.getByRole('button', { name: '+ Nouvelle classe' }).first().click();
    await page.locator('#prfClsNom').fill(className);
    await page.getByRole('button', { name: /Créer la classe et générer le code/ }).click();

    const card = page.locator('.prf-class-card', { hasText: className });
    await expect(card).toBeVisible();
    await expect(card.locator('.prf-pill')).toHaveText(/0 élève/);
    const code = (await card.locator('.prf-code-box').innerText()).trim();
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // 2. Un élève rejoint la classe avec le code (fenêtre de saisie du tableau de bord)
    const pupil = await newUserPage(browser);
    try {
        const { username } = await registerPupil(pupil.page);
        await pupil.page.goto('/dashboard.php');
        pupil.page.once('dialog', (dialog) => dialog.accept(code));
        const joined = pupil.page.waitForResponse((r) => r.url().includes('/api/classes.php') && r.request().method() === 'POST');
        await pupil.page.locator('#dashJoinClassBtn').click();
        const res = await joined;
        expect(res.status(), await res.text()).toBe(200);
        await expect(pupil.page.locator('.notification').filter({ hasText: 'Classe rejointe' })).toBeVisible();

        // 3. L'enseignant voit l'élève
        await page.reload();
        await page.getByRole('button', { name: /Mes classes/ }).first().click();
        const refreshed = page.locator('.prf-class-card', { hasText: className });
        await expect(refreshed.locator('.prf-pill')).toHaveText(/1 élève/);
        await refreshed.getByRole('button', { name: /Gérer la classe/ }).click();
        await expect(page.getByText(username).first()).toBeVisible();

        expect(pupil.problems, pupil.problems.join('\n')).toEqual([]);
    } finally {
        await pupil.context.close();
    }

    // 4. Un autre enseignant ne voit pas la classe
    const other = await newUserPage(browser);
    try {
        await login(other.page, ACCOUNTS.prof2);
        await other.page.goto('/prof.php');
        await other.page.getByRole('button', { name: /Mes classes/ }).first().click();
        await expect(other.page.getByRole('button', { name: '+ Nouvelle classe' }).first()).toBeVisible();
        await expect(other.page.getByText(className)).toHaveCount(0);
        await expect(other.page.getByText(code)).toHaveCount(0);
        expect(other.problems, other.problems.join('\n')).toEqual([]);
    } finally {
        await other.context.close();
    }
});
