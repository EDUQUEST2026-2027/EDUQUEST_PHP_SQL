/* =============================================================================
   DAILY-QUESTS.JS — EDUQUEST v2.1.2
   Système de quêtes journalières déterministes & coffre bonus quotidien.

   RÔLE ARCHITECTURAL :
   - Génère chaque jour 1 quête de connexion + 3 quêtes de types distincts tirées
     de manière déterministe à partir de la date LOCALE (hash FNV-1a + PRNG
     Mulberry32 + mélange de Fisher-Yates), assurant que tous les élèves ont
     les mêmes objectifs le même jour quel que soit leur navigateur.
   - Persiste la progression par compte via `DB.getDailyQuests` / `saveDailyQuests`
     et applique les multiplicateurs / montants configurés dans `AdminStore`.
   - Gère le rafraîchissement automatique à minuit local (`scheduleMidnightRefresh`)
     et expose une horloge injectable (`_setClock`) pour les tests Node.

   DÉPENDANCES : DB (stockage & XP/pièces), AdminStore (optionnel : pool & barème),
                 Celebrate / showNotification (optionnels : feedback UI)
   EXPORTS UMD : window.DailyQuests, globalThis.DailyQuests, module.exports

   SOMMAIRE :
   1. Constantes, pool par défaut & résolution du pool actif
   2. Horloge, clé de date locale & tirage déterministe (FNV-1a / Mulberry32)
   3. Génération, persistance & suivi de progression (`track`)
   4. Réclamation des récompenses, coffre bonus & minuit local
   ============================================================================= */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DailyQuests = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    /* ================= 1. CONSTANTES & POOL DE QUÊTES ================= */

    /** Version du schéma stocké : incrémenter pour forcer une régénération propre. */
    const VERSION = 2;
    const BONUS_COINS = 50; // Coffre bonus quand toutes les quêtes sont réclamées
    const DEFAULT_COINS = 30; // Solde initial d'un nouveau joueur (cohérent avec app.js)

    /** Pool par défaut utilisé si aucun pool personnalisé n'est actif dans AdminStore. */
    const QUEST_POOL = [
        { type: 'xp', icon: '⚡', title: 'Gagne 30 XP', target: 30, xp: 20, coins: 10, color: '#ffb547' },
        { type: 'xp', icon: '🔥', title: 'Gagne 60 XP', target: 60, xp: 35, coins: 15, color: '#ff6b6b' },
        { type: 'xp', icon: '🌟', title: 'Gagne 90 XP dans la journée', target: 90, xp: 45, coins: 25, color: '#f59e0b' },
        { type: 'levels', icon: '🏝️', title: 'Réussis 2 niveaux', target: 2, xp: 20, coins: 10, color: '#4cc9f0' },
        { type: 'levels', icon: '🗺️', title: 'Réussis 4 niveaux', target: 4, xp: 35, coins: 20, color: '#3ddc97' },
        { type: 'levels', icon: '🧭', title: 'Explore et réussis 6 niveaux', target: 6, xp: 50, coins: 30, color: '#38bdf8' },
        { type: 'perfect', icon: '⭐', title: 'Décroche 3 étoiles sur un niveau', target: 1, xp: 25, coins: 15, color: '#ffd166' },
        { type: 'perfect', icon: '🏅', title: 'Décroche 3 étoiles sur 2 niveaux', target: 2, xp: 40, coins: 25, color: '#eab308' },
        { type: 'firstTry', icon: '🎯', title: 'Réponds juste du 1er coup 3 fois', target: 3, xp: 30, coins: 15, color: '#b388ff' },
    ];

    /**
     * Retourne le pool de quêtes actif (quêtes activées dans AdminStore, sinon `QUEST_POOL`).
     *
     * @returns {Array<object>} Liste non vide de modèles de quêtes.
     */
    function getEffectivePool() {
        const A = root.AdminStore;
        if (A && typeof A.getQuestPool === 'function') {
            const custom = A.getQuestPool().filter(q => q && q.enabled !== false);
            if (custom.length > 0) return custom;
        }
        return QUEST_POOL;
    }

    /* ================= 2. HORLOGE & TIRAGE DÉTERMINISTE (MULBERRY32) ================= */

    /** Horloge injectable (permet de simuler le passage à minuit dans les tests). */
    let nowFn = () => new Date();

    /**
     * Remplace temporairement l'horloge interne (usage exclusif : tests unitaires).
     *
     * @param {Function|null} fn - Fonction retournant une instance `Date`.
     */
    function _setClock(fn) { nowFn = typeof fn === 'function' ? fn : () => new Date(); }

    /** Résout `DB` à l'appel (évite de capturer une référence avant son chargement ou son mock). */
    const db = () => root.DB;

    /**
     * Formate une date en clé locale `YYYY-MM-DD` (non UTC afin que les quêtes
     * se renouvellent exactement à minuit heure locale de l'élève).
     *
     * @param {Date} [date] - Date cible (par défaut l'horloge courante).
     * @returns {string} Clé calendaire au format `AAAA-MM-JJ`.
     */
    function todayKey(date) {
        const d = date || nowFn();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    /**
     * Initialise un générateur pseudo-aléatoire Mulberry32 amorcé par un hash
     * FNV-1a 32 bits sur la chaîne fournie. Reproductible à l'identique entre
     * tous les moteurs JS (Chrome, Firefox, Safari, Node).
     *
     * @param {string} str - Graine textuelle (ex. `'eduquest-quests:2026-11-26'`).
     * @returns {function(): number} Fonction retournant un flottant uniforme dans `[0, 1[`.
     */
    function rngFromString(str) {
        // Hash FNV-1a 32 bits (offset basis 2166136261, prime 16777619)
        let h = 2166136261 >>> 0;
        for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
        let a = h >>> 0;
        // Étape Mulberry32 sur entier non signé 32 bits
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /**
     * Tire de façon déterministe 3 quêtes pour une date donnée en utilisant
     * Fisher-Yates (non biaisé) et en privilégiant 3 types distincts.
     *
     * @param {string} dateStr - Clé de date (`YYYY-MM-DD`).
     * @returns {Array<object>} Sélection de 3 modèles de quêtes (ou moins si pool < 3).
     */
    function seededPick(dateStr) {
        const rand = rngFromString('eduquest-quests:' + dateStr);
        const pool = getEffectivePool().slice();
        const cfgCount = parseInt(getRewardsConfig().dailyQuestsCount, 10);
        const count = (Number.isFinite(cfgCount) && cfgCount >= 1 && cfgCount <= 6) ? cfgCount : 3;
        for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        const picked = [], usedTypes = new Set();
        for (const q of pool) {
            if (usedTypes.has(q.type)) continue;
            usedTypes.add(q.type);
            picked.push(q);
            if (picked.length === count) break;
        }
        // Si le pool personnalisé contient moins de types distincts que count, complète jusqu'à count quêtes
        if (picked.length < count) {
            for (const q of pool) {
                if (picked.includes(q)) continue;
                picked.push(q);
                if (picked.length === count) break;
            }
        }
        return picked;
    }

    /* ================= 3. GÉNÉRATION, PERSISTANCE & SUIVI ================= */

    /**
     * Régénère immédiatement les quêtes du jour (utile depuis le panneau admin
     * après modification du pool).
     *
     * @returns {{v:number, date:string, quests:Array<object>, bonusClaimed:boolean}} Nouvel état sauvegardé.
     */
    function resetToday() {
        const fresh = generate(todayKey());
        save(fresh);
        return fresh;
    }

    /**
     * Construit l'état quotidien complet pour une date : 1 quête de connexion
     * déjà accomplie + 3 quêtes tirées via `seededPick(date)`.
     *
     * @param {string} date - Clé calendaire `YYYY-MM-DD`.
     * @returns {{v:number, date:string, quests:Array<object>, bonusClaimed:boolean}}
     */
    function generate(date) {
        const rw = getRewardsConfig();
        const loginXp = (rw.loginQuestXp !== undefined && Number.isFinite(Number(rw.loginQuestXp)) && Number(rw.loginQuestXp) >= 0) ? Math.round(Number(rw.loginQuestXp)) : 10;
        const loginCoins = (rw.loginQuestCoins !== undefined && Number.isFinite(Number(rw.loginQuestCoins)) && Number(rw.loginQuestCoins) >= 0) ? Math.round(Number(rw.loginQuestCoins)) : 5;
        const quests = [
            { id: 'q_login', type: 'login', icon: '🌅', title: 'Connecte-toi aujourd\'hui', target: 1, progress: 1, xp: loginXp, coins: loginCoins, color: '#6bca82', claimed: false },
            ...seededPick(date).map((q, i) => ({ id: 'q_' + q.type + '_' + i, ...q, progress: 0, claimed: false })),
        ];
        return { v: VERSION, date, quests, bonusClaimed: false };
    }

    /**
     * Enregistre l'état des quêtes du jour dans la couche de stockage (`DB`).
     *
     * @param {object} data - État quotidien des quêtes.
     */
    function save(data) {
        const d = db();
        if (d && d.saveDailyQuests) d.saveDailyQuests(data);
    }

    /**
     * Retourne les quêtes du jour courant pour le joueur actif.
     * Régénère et persiste automatiquement l'état si la date a changé ou si le
     * schéma stocké est obsolète/corrompu.
     *
     * @returns {{v:number, date:string, quests:Array<object>, bonusClaimed:boolean}}
     */
    function get() {
        const today = todayKey();
        const d = db();
        let data = (d && d.getDailyQuests) ? d.getDailyQuests() : null;
        if (!data || data.v !== VERSION || data.date !== today || !Array.isArray(data.quests)) {
            data = generate(today);
            save(data);
        }
        return data;
    }

    /** Indique si l'objectif d'une quête est atteint (`progress >= target`). */
    const isComplete = q => q.progress >= q.target;

    /**
     * Lit la configuration des récompenses définie par l'administrateur.
     *
     * @returns {object} Barème issu d'AdminStore ou objet vide.
     */
    function getRewardsConfig() {
        const A = root.AdminStore;
        return (A && typeof A.getRewardsConfig === 'function') ? (A.getRewardsConfig() || {}) : {};
    }

    /**
     * Incrémente la progression des quêtes actives après un niveau réussi et
     * déclenche confettis + notification pour chaque quête nouvellement achevée.
     *
     * @param {{levels?:number, perfect?:number, firstTry?:number, xp?:number}} delta - Incréments à appliquer.
     * @returns {Array<object>} Quêtes venant d'atteindre leur cible lors de cet appel.
     */
    function track(delta) {
        const data = get();
        const newlyDone = [];
        const inc = delta || {};
        data.quests.forEach(q => {
            const n = Math.max(0, Number(inc[q.type]) || 0);
            if (!n || isComplete(q)) return;
            q.progress = Math.min(q.target, q.progress + n);
            if (isComplete(q)) newlyDone.push(q);
        });
        save(data);
        if (newlyDone.length && typeof setTimeout === 'function') {
            const t = setTimeout(() => {
                if (root.Celebrate && root.Celebrate.confetti) root.Celebrate.confetti();
                if (typeof root.showNotification === 'function') {
                    newlyDone.forEach(q => root.showNotification(`Quête accomplie : ${q.title} — récompense à réclamer !`));
                }
            }, 450);
            // En environnement Node (tests), évite que ce timer n'empêche la fin du processus
            if (t && typeof t.unref === 'function') t.unref();
        }
        return newlyDone;
    }

    /* ================= 4. RÉCOMPENSES, COFFRE BONUS & MINUIT ================= */

    /**
     * Crédite l'XP et les pièces du joueur dans les options persistées par `DB`.
     *
     * @param {number} xp - Points d'expérience à ajouter.
     * @param {number} coins - Pièces d'or à ajouter.
     */
    function addRewards(xp, coins) {
        const d = db();
        if (!d) return;
        const rw = getRewardsConfig();
        const initCoins = (rw.startingCoins !== undefined && Number.isFinite(Number(rw.startingCoins)) && Number(rw.startingCoins) >= 0)
            ? Math.round(Number(rw.startingCoins))
            : DEFAULT_COINS;
        d.saveOption('dash_xp', String((parseInt(d.getOption('dash_xp') || '0', 10) || 0) + xp));
        d.saveOption('dash_coins', String((parseInt(d.getOption('dash_coins') || String(initCoins), 10) || 0) + coins));
    }

    /**
     * Réclame la récompense d'une quête accomplie en appliquant le multiplicateur
     * admin (`questRewardMultiplier`). Marque la quête réclamée AVANT le crédit
     * pour prévenir tout double-crédit.
     *
     * @param {string} id - Identifiant de la quête à réclamer.
     * @returns {object|null} Copie de la quête avec les gains effectifs, ou null si non réclamable.
     */
    function claim(id) {
        const data = get();
        const q = data.quests.find(x => x.id === id);
        if (!q || q.claimed || !isComplete(q)) return null;
        q.claimed = true;
        save(data); // on marque AVANT de créditer : pas de double crédit si crash entre les deux
        const rawMult = Number(getRewardsConfig().questRewardMultiplier);
        const mult = Number.isFinite(rawMult) && rawMult > 0 ? rawMult : 1;
        const finalXp = Math.round(q.xp * mult);
        const finalCoins = Math.round(q.coins * mult);
        addRewards(finalXp, finalCoins);
        return { ...q, xp: finalXp, coins: finalCoins };
    }

    /**
     * Retourne le montant de pièces offert par le coffre bonus quotidien
     * (configurable via `AdminStore.getRewardsConfig().dailyChestCoins`).
     *
     * @returns {number} Nombre entier de pièces (>= 0).
     */
    function getBonusCoins() {
        const rawVal = getRewardsConfig().dailyChestCoins;
        if (rawVal === null || rawVal === undefined || rawVal === '') return BONUS_COINS;
        const raw = Number(rawVal);
        return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : BONUS_COINS;
    }

    /**
     * Ouvre le coffre bonus quotidien lorsque toutes les quêtes du jour ont été réclamées.
     *
     * @returns {number} Pièces créditées (0 si le coffre est déjà ouvert ou incomplet).
     */
    function claimBonus() {
        const data = get();
        if (data.bonusClaimed || !data.quests.every(q => q.claimed)) return 0;
        const chestCoins = getBonusCoins();
        data.bonusClaimed = true;
        save(data);
        addRewards(0, chestCoins);
        return chestCoins;
    }

    /**
     * Calcule le nombre de millisecondes restantes avant le prochain minuit local.
     *
     * @returns {number} Délai en millisecondes (>= 0).
     */
    function msUntilMidnight() {
        const now = nowFn();
        const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        return Math.max(0, midnight - now);
    }

    /**
     * Formate le temps restant avant le renouvellement des quêtes (ex. `"3h 12min"` ou `"45 min"`).
     *
     * @returns {string} Libellé lisible pour l'interface du tableau de bord.
     */
    function timeLeftLabel() {
        const mins = Math.max(0, Math.ceil(msUntilMidnight() / 60000));
        const h = Math.floor(mins / 60), m = mins % 60;
        return h > 0 ? `${h}h ${String(m).padStart(2, '0')}min` : `${m} min`;
    }

    /**
     * Planifie l'appel de `cb(freshQuests)` 1 seconde après chaque passage à minuit
     * local, puis se réarme automatiquement pour le jour suivant.
     *
     * @param {function(object): void} cb - Callback appelé avec les nouvelles quêtes du jour.
     * @returns {function(): void} Fonction d'annulation du timer actif.
     */
    function scheduleMidnightRefresh(cb) {
        let timer = null;
        const arm = () => {
            timer = setTimeout(() => { try { cb(get()); } finally { arm(); } }, msUntilMidnight() + 1000);
        };
        arm();
        return () => clearTimeout(timer);
    }

    return {
        get, track, claim, claimBonus, getBonusCoins, isComplete, timeLeftLabel, todayKey,
        msUntilMidnight, scheduleMidnightRefresh, resetToday, getEffectivePool, BONUS_COINS,
        // Internes exposés pour les tests
        _seededPick: seededPick, _generate: generate, _setClock, QUEST_POOL,
    };
});
