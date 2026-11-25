# Guide de Persistance & Schéma des Données — EDUQUEST (v2.0.0)

EDUQUEST implémente une couche d'accès aux données unifiée (`js/db.js`) capable de fonctionner dans deux modes transparents pour l'application :
1. **Mode Local (par défaut) :** Persistance 100 % hors-ligne dans le `localStorage` du navigateur avec isolation complète par profil d'élève.
2. **Mode serveur PHP / MySQL (v2.0.0) :** pour un joueur connecté, les données sont lues et enregistrées dans MySQL (voir [§ 2](#2-mode-serveur-php--mysql-v200) et [BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md)).

---

## 1. Mode Local (LocalStorage)

Toutes les clés sont préfixées par `eduquest_` pour éviter tout conflit avec d'autres applications. Les clés marquées `<scope>` sont cloisonnées par compte (`guest` pour un invité, ou identifiant normalisé du joueur connecté) :

| Clé | Type | Description |
|---|---|---|
| `eduquest_opts_<scope>` *(et `eduquest_options` invité)* | `Object` | Préférences du joueur (audio, particules, animations, apparence, mode chrono, éco-énergie, XP/pièces/skins/thème/avatar/titre équipés, état replié missions/menu bas mobile) |
| `eduquest_niveau_<scope>` *(et `eduquest_niveau` invité)* | `String` | Niveau scolaire sélectionné par l'élève (`6eme` → `terminale`, `bts1`, `bts2`) |
| `eduquest_filiere_<scope>` *(et `eduquest_filiere` invité)* | `String` | Filière scolaire sélectionnée au lycée/BTS parmi les 18 filières officielles cohérentes avec la classe (`2nde` : 6 voies, `1ere`/`terminale` : 15 voies, `bts1`/`bts2` : 4 voies) |
| `eduquest_prog_<scope>_<matiere>_<niveau>` | `Object` | Progression détaillée par matière et par classe (`{ levels: { "1": { unlocked, stars }, ... } }`) |
| `eduquest_session` | `Object` | Session active (`{ token, username, email, role, adminProof? }`) |
| `eduquest_local_users` | `Array` | Comptes locaux enregistrés (`{ email, username, password, role, created }`) — mots de passe hachés **PBKDF2-SHA256 salé** (`pbkdf2_*`, 100 000 itérations, migration transparente des anciens `sh_*`/`lh_*`) |
| `eduquest_admin_panel_lock` *(sessionStorage)* | `Object` | Verrou de session admin isolé à l'onglet (`{ email, proof, token, openedAt, lastActivityAt }`), détruit automatiquement à la fermeture de l'onglet ou après inactivité |
| `eduquest_admin_lockout` | `Object` | Compteur anti-force brute du panneau admin (blocage progressif 60 s / 5 min / 15 min après 5 échecs) |
| `eduquest_admin_security` | `Object` | Paramètres de sécurité du panneau admin (délai d'inactivité et hash PBKDF2 du Code PIN optionnel — exclu de `AdminStore.exportJson()`) |
| `eduquest_admin_audit` | `Array` | Journal d'audit des 50 derniers événements de sécurité du panneau admin |
| `eduquest_quests_<scope>` *(et `eduquest_daily_quests`)* | `Object` | État des quêtes du jour et coffre bonus quotidien |
| `eduquest_boosters_<scope>` | `Object` | Stock de potions consommables (`boost-xp`, `boost-shield`, `boost-coins`, `boost-time`, `boost-combo`) |
| `eduquest_boosters_history_<scope>` | `Object` | Historique des potions acquises et utilisées (`{ acquired: {}, used: {} }`) pour les succès |
| `eduquest_streak_<scope>` | `Object` | Série de victoires et combo (`{ count, best, combo, maxCombo, lastPlayedDate }`) |
| `eduquest_attempts_<scope>` | `Object` | Suivi anti-triche par niveau (erreurs persistées, bouclier consommé, sel de réinitialisation, signatures ratées) |
| `eduquest_adaptive_<scope>` | `Object` | Historique anti-répétition (jusqu'à 240 signatures FIFO) et palier adaptatif par matière et par classe |
| `eduquest_audio_manual_mute` | `String` | État de coupure audio manuelle (`'true'` / `'false'`) empêchant toute réactivation parasite |
| `eduquest_current_track` / `eduquest_music_time` | `String` | Piste musicale et position temporelle pour la continuité inter-pages |
| `eduquest_admin_data` | `Object` | Configuration globale, niveaux, filières, matières, leçons, boutique, succès, quêtes, pool Multi-IA et crédits (`AdminStore`) |
| `eduquest_cookie_consent` | `Object` | Choix de consentement RGPD/CNIL (durée de validité 12 mois) |

### Structure réelle de `eduquest_admin_data` (`AdminStore`, format `v: 1`) :
```json
{
  "v": 1,
  "levels": null,
  "filieres": null,
  "subjects": {
    "overrides": {
      "maths": {
        "name": "Mathématiques",
        "band": "all",
        "allowedNiveaux": ["6eme", "5eme", "4eme", "3eme", "2nde", "1ere", "terminale", "bts1", "bts2"],
        "allowedFilieres": ["all"],
        "specialtyFilieres": ["sciences_spe"],
        "enabled": true,
        "lessons": []
      }
    },
    "customs": []
  },
  "shop": {
    "overrides": {},
    "customs": []
  },
  "badges": {
    "overrides": {},
    "customs": []
  },
  "quests": null,
  "rewards": {
    "xpBase": 15,
    "coinsBase": 10,
    "chronoBonusMaxXp": 15,
    "dailyChestCoins": 50,
    "firstTryBonusXp": 10,
    "questRewardMultiplier": 1
  },
  "siteConfig": {
    "title": "EDUQUEST",
    "tagline": "Le jeu de révision Collège, Lycée & BTS",
    "announcement": "",
    "defaultNiveau": "6eme",
    "defaultFiliere": "generale",
    "quizTimerSeconds": 45,
    "xpMultiplier": 1.0,
    "coinMultiplier": 1.0,
    "defaultSfxVolume": 60,
    "defaultBgmVolume": 35,
    "soundEnabledByDefault": true,
    "allowRegistration": true,
    "enableShop": true,
    "enableQuests": true,
    "enableBadges": true,
    "enableChrono": true,
    "enableParticlesByDefault": true,
    "enableConfetti": true,
    "maintenanceMode": false,
    "maintenanceMessage": ""
  },
  "aiConfig": {
    "generateWebhookUrl": "",
    "validateWebhookUrl": "",
    "providers": [],
    "adaptiveMode": true,
    "selectionStrategy": "random",
    "fetchTimeoutMs": 8000,
    "fallbackToOffline": true
  },
  "credits": {}
}
```

### Isolation des données par utilisateur
Lorsqu'un joueur se connecte (`DB.login`), `db.js` cloisonne automatiquement toutes ses données via son identifiant de portée (`_userScope()`). Ainsi, plusieurs élèves utilisant la même tablette ou le même poste en salle informatique ne partagent ni leur classe, ni leur filière, ni leur progression, ni leurs pièces, ni leurs boosters, ni leurs succès.

---

## 2. Mode serveur PHP / MySQL (v2.0.0)

Quand le site est servi par PHP (`index.php`, `dashboard.php`, …), les clés ci-dessus restent le format de travail du jeu, mais elles ne sont plus qu'un **cache** : pour un joueur connecté, elles sont remplies depuis MySQL à chaque page et chaque modification est renvoyée au serveur par `js/server-sync.js` → `api/sync.php`.

Changements par rapport au mode local :
- `eduquest_session` vient de la session PHP (`{ token: 'php-session', server: true, username, email, role }`) ;
- `eduquest_local_users` n'est plus utilisé : les comptes sont dans la table `joueurs` (mots de passe bcrypt) ;
- `eduquest_sync_pending` (file des modifications non encore envoyées) et `eduquest_sync_stamp` (horodatage des dernières données serveur) sont ajoutés ;
- l'ancien mode `API_URL` de `js/db.js` reste présent mais n'est pas utilisé.

📘 Tables, correspondance clé ⇄ table, routes d'API, sécurité et déploiement : **[BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md)**.
