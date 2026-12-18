# Tests navigateur (Playwright)

Parcours réels dans Chromium, contre un serveur PHP **local** et une base de **test** (jamais la production).

| Fichier | Parcours |
|---|---|
| `eleve.spec.js` | bandeau cookies, inscription (case « 15 ans ou accord parental »), déconnexion / mauvais mot de passe / reconnexion, quiz (matière → carte → niveau 1 → réponse corrigée et synchronisée), accès refusé à prof.php et admin.php |
| `prof.spec.js` | l'enseignant crée une classe, un élève la rejoint avec le code, l'enseignant le voit ; un autre enseignant ne voit pas la classe |
| `admin.spec.js` | mauvais mot de passe refusé, déverrouillage, ouverture de chaque rubrique du menu, élève visible dans « Membres », verrouillage |

Chaque test échoue aussi en cas d'exception JavaScript, de `console.error`, de réponse HTTP ≥ 400 non prévue
ou de violation de la CSP (`securitypolicyviolation`).

## Lancer en local

```bash
npm ci && npx playwright install chromium
# base de test vide + variables EDUQUEST_DB_* (voir docs) :
php outils/migrate.php
EQ_TEST_PASSWORD='Mot-de-passe-de-test-1' php tests/integration/seed-accounts.php 'Mot-de-passe-de-test-1'
EQ_TEST_PASSWORD='Mot-de-passe-de-test-1' npm run test:e2e   # démarre php -S 127.0.0.1:8099 si besoin
```

Chaque exécution inscrit 6 à 8 élèves ; le serveur limite à 30 inscriptions par adresse IP et par heure.
Pour relancer souvent en local : `DELETE FROM kv_counters;` dans la base de test.

En CI : job `e2e` de `.github/workflows/ci.yml` (PHP 8.4, MariaDB 11.8). Rapport et traces téléchargeables
dans l'onglet *Artifacts* du run en cas d'échec.
