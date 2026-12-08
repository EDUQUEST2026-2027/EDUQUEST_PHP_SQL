/* =============================================================================
   GAME-RULES.JS — EDUQUEST v2.1.2
   Règles de jeu PURES (aucun DOM, aucun stockage) partagées par la carte
   (map.php) et le tableau de bord (dashboard.php).

   RÔLE ARCHITECTURAL :
   - Source unique de vérité pour le calcul des étoiles, des combos, du
     Bouclier d'Étoile, des bonus chronomètre, des récompenses (XP / pièces /
     score) et des incréments de quêtes journalières.
   - Garantit l'identité parfaite des règles entre la carte et le dashboard
     (historiquement source de divergences sur les étoiles et les boucliers)
     et permet un test unitaire déterministe sous Node.js.

   DÉPENDANCES : Aucune (fonctions pures)
   EXPORTS UMD : window.GameRules, globalThis.GameRules, module.exports

   SOMMAIRE :
   1. Constantes de jeu & identifiants de boosters
   2. Combo, Bouclier d'Étoile & barème d'étoiles
   3. Calcul des récompenses & deltas de quêtes
   ============================================================================= */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.GameRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /* ================= 1. CONSTANTES DE JEU & BOOSTERS ================= */

    /** Durée d'une question en mode chrono (secondes). */
    const QUIZ_DURATION_S = 30;

    /** Valeur sentinelle soumise quand le chrono expire. */
    const TIMEOUT_ANSWER = 'TEMPS_ECOULE';

    /** Barème par défaut (surchargé par AdminStore.getRewardsConfig()). */
    const DEFAULT_REWARDS = Object.freeze({
        xpBase: 15,
        coinsBase: 10,
        chronoBonusMaxXp: 15,
        dailyChestCoins: 50,
        firstTryBonusXp: 10,
        questRewardMultiplier: 1,
        startingCoins: 30,
        xpPerPlayerLevel: 100,
        extraTimeBonusSeconds: 15,
        comboMultiplierMax: 2.5,
        dailyQuestsCount: 3,
        loginQuestXp: 10,
        loginQuestCoins: 5,
    });

    /** Identifiants canoniques des boosters de la boutique (partagés avec DB et QuizSession). */
    const SHIELD_ID = 'boost-shield';
    const DOUBLE_XP_ID = 'boost-xp';
    const DOUBLE_COINS_ID = 'boost-coins';
    const EXTRA_TIME_ID = 'boost-time';
    const COMBO_GUARD_ID = 'boost-combo';
    /** Secondes ajoutées au chronomètre par le booster Sablier d'Or. */
    const EXTRA_TIME_BONUS_S = 15;

    /* ================= 2. COMBO, BOUCLIER & ÉTOILES ================= */

    /**
     * Retourne le bonus en secondes du booster Sablier Temporel (configurable via AdminStore).
     *
     * @param {object} [rewards] - Barème optionnel (sinon lit AdminStore.getRewardsConfig()).
     * @returns {number} Secondes ajoutées (>= 5).
     */
    function getExtraTimeBonusSeconds(rewards) {
        let raw = rewards && rewards.extraTimeBonusSeconds;
        if (raw == null) {
            try {
                const A = typeof globalThis !== 'undefined' ? globalThis.AdminStore : null;
                if (A && typeof A.getRewardsConfig === 'function') {
                    raw = A.getRewardsConfig().extraTimeBonusSeconds;
                }
            } catch { /* ignore */ }
        }
        const n = Math.round(Number(raw));
        return (Number.isFinite(n) && n >= 5 && n <= 120) ? n : EXTRA_TIME_BONUS_S;
    }

    /**
     * Retourne le multiplicateur de combo (x1.0 jusqu'au plafond configuré `comboMultiplierMax`, défaut x2.5).
     * Table volontairement alignée sur `DB.getMultiplier`.
     *
     * @param {number} combo - Longueur actuelle de la série de bonnes réponses.
     * @param {number} [maxCap] - Plafond optionnel (sinon lu dans AdminStore.getRewardsConfig().comboMultiplierMax).
     * @returns {number} Multiplicateur appliqué à l'XP et au score.
     */
    function getMultiplier(combo, maxCap) {
        let cap = Number(maxCap);
        if (!Number.isFinite(cap) || cap <= 0) {
            try {
                const A = typeof globalThis !== 'undefined' ? globalThis.AdminStore : null;
                if (A && typeof A.getRewardsConfig === 'function') {
                    cap = Number(A.getRewardsConfig().comboMultiplierMax);
                }
            } catch { /* ignore */ }
        }
        if (!Number.isFinite(cap) || cap <= 0) cap = 2.5;
        cap = Math.min(5.0, Math.max(1.0, cap));
        if (cap <= 1.0) return 1.0;

        const c = Number(combo) || 0;
        let base;
        if (c <= 1) base = 1.0;
        else if (c === 2) base = 1.2;
        else if (c === 3) base = 1.4;
        else if (c === 4) base = 1.6;
        else if (c < 10) base = 2.0;
        else base = cap;
        return Math.round(Math.min(cap, base) * 10) / 10;
    }

    /**
     * Détermine si le Bouclier d'Étoile doit absorber l'erreur courante.
     * Invariant : absorbe UNIQUEMENT la première erreur d'une question et au
     * maximum une seule fois par question (pas de double consommation).
     *
     * @param {{attempts:number, usedShield?:boolean}} attempt - État APRÈS incrément (1re erreur ⇒ `attempts === 1`).
     * @param {boolean} hasShield - True si le joueur dispose d'au moins un bouclier en inventaire.
     * @returns {boolean} True si un bouclier doit être consommé maintenant.
     */
    function shouldShieldAbsorb(attempt, hasShield) {
        if (!attempt || !hasShield) return false;
        return !attempt.usedShield && attempt.attempts === 1;
    }

    /**
     * Calcule le nombre d'essais effectivement comptabilisés pour les étoiles
     * (une erreur absorbée par le Bouclier d'Étoile est effacée).
     *
     * @param {number} attempts - Nombre brut de tentatives soumises.
     * @param {boolean} usedShield - True si un bouclier a été consommé sur cette question.
     * @returns {number} Nombre d'essais comptés (au minimum 1).
     */
    function effectiveAttempts(attempts, usedShield) {
        const a = Math.max(1, Number(attempts) || 1);
        return Math.max(1, a - (usedShield ? 1 : 0));
    }

    /**
     * Convertit le nombre d'essais en note d'étoiles : 3★ au 1er coup,
     * 2★ au 2e coup, 1★ au-delà (bouclier = 1 erreur pardonnée).
     *
     * @param {number} attempts - Nombre total de tentatives.
     * @param {boolean} usedShield - True si le bouclier a absorbé la 1re erreur.
     * @returns {1|2|3} Nombre d'étoiles attribuées pour la réussite du niveau.
     */
    function starsFor(attempts, usedShield) {
        const e = effectiveAttempts(attempts, usedShield);
        if (e === 1) return 3;
        if (e === 2) return 2;
        return 1;
    }

    /* ================= 3. RÉCOMPENSES & DELTAS DE QUÊTES ================= */

    /**
     * Calcule le bonus XP proportionnel au temps restant en mode Défi Chronométré.
     *
     * @param {object} [rewards] - Barème de récompenses (admin ou défaut).
     * @param {boolean} chronoEnabled - True si le mode chrono était actif.
     * @param {number} timeRemaining - Temps restant en secondes à la validation.
     * @param {number} [totalDuration=QUIZ_DURATION_S] - Durée totale configurée du chrono.
     * @returns {number} Bonus XP entier (>= 0).
     */
    function chronoBonus(rewards, chronoEnabled, timeRemaining, totalDuration) {
        if (!chronoEnabled) return 0;
        const duration = Number(totalDuration) > 0 ? Number(totalDuration) : QUIZ_DURATION_S;
        const t = Math.max(0, Math.min(duration, Number(timeRemaining) || 0));
        if (t <= 0) return 0;
        const max = Number((rewards || DEFAULT_REWARDS).chronoBonusMaxXp) || 0;
        return Math.floor(max * (t / duration));
    }

    /**
     * Fusionne un barème partiel issu d'AdminStore avec `DEFAULT_REWARDS` en
     * remplaçant toute valeur non numérique ou négative par sa valeur sûre par défaut.
     *
     * @param {object} [rewards] - Barème partiel configuré par l'administrateur.
     * @returns {object} Barème complet et assaini.
     */
    function normalizeRewards(rewards) {
        const r = Object.assign({}, DEFAULT_REWARDS, rewards || {});
        Object.keys(DEFAULT_REWARDS).forEach(k => {
            const n = Number(r[k]);
            r[k] = Number.isFinite(n) && n >= 0 ? n : DEFAULT_REWARDS[k];
        });
        return r;
    }

    /**
     * Calcule les gains d'un niveau réussi (XP, pièces, score et détail des bonus).
     * Fonction pure : c'est à l'appelant de vérifier s'il s'agit d'une première
     * réussite avant de créditer le joueur.
     *
     * @param {object} p - Paramètres de réussite du niveau.
     * @param {number} p.stars - Étoiles obtenues (1..3).
     * @param {number} [p.multiplier=1] - Multiplicateur de combo.
     * @param {boolean} [p.chronoEnabled] - Mode chronométré activé.
     * @param {number} [p.timeRemaining] - Secondes restantes au chrono.
     * @param {number} [p.chronoDuration] - Durée configurée du chrono (s).
     * @param {boolean} [p.doubleXp] - Potion Double XP consommée.
     * @param {boolean} [p.doubleCoins] - Potion Pièces x2 consommée.
     * @param {object} [p.rewards] - Barème admin personnalisé.
     * @param {number} [p.siteXpMultiplier=1] - Multiplicateur global XP (siteConfig).
     * @param {number} [p.siteCoinMultiplier=1] - Multiplicateur global pièces (siteConfig).
     * @returns {{stars:number, xp:number, coins:number, score:number, chronoBonus:number, perfectBonus:number, multiplier:number}}
     */
    function computeLevelRewards(p) {
        const params = p || {};
        const rewards = normalizeRewards(params.rewards);
        const stars = Math.max(1, Math.min(3, Number(params.stars) || 1));
        const mult = Number(params.multiplier) > 0 ? Number(params.multiplier) : 1;
        const siteXpMult = Number(params.siteXpMultiplier) > 0 ? Number(params.siteXpMultiplier) : 1;
        const siteCoinMult = Number(params.siteCoinMultiplier) > 0 ? Number(params.siteCoinMultiplier) : 1;
        const chrono = chronoBonus(rewards, params.chronoEnabled, params.timeRemaining, params.chronoDuration);
        const perfectBonus = stars === 3 ? rewards.firstTryBonusXp : 0;
        let baseXp = rewards.xpBase + chrono + perfectBonus;
        if (params.doubleXp) baseXp *= 2;
        let baseCoins = rewards.coinsBase;
        if (params.doubleCoins) baseCoins *= 2;
        return {
            stars,
            xp: Math.round(baseXp * mult * siteXpMult),
            coins: Math.round(baseCoins * siteCoinMult),
            score: Math.round(100 * stars * mult),
            chronoBonus: chrono,
            perfectBonus,
            multiplier: mult,
        };
    }

    /**
     * Calcule les incréments à transmettre à `DailyQuests.track()` après un niveau réussi.
     * Règle stricte : `firstTry` vaut 1 uniquement si `attempts === 1` (le bouclier ne compte pas).
     *
     * @param {{stars:number, attempts:number, xp:number}} params - Résultat du niveau.
     * @returns {{levels:number, xp:number, perfect:number, firstTry:number}} Delta de progression des quêtes.
     */
    function questDelta({ stars, attempts, xp }) {
        return {
            levels: 1,
            xp: Math.max(0, Number(xp) || 0),
            perfect: stars === 3 ? 1 : 0,
            firstTry: attempts === 1 ? 1 : 0,
        };
    }

    return Object.freeze({
        QUIZ_DURATION_S,
        TIMEOUT_ANSWER,
        DEFAULT_REWARDS,
        SHIELD_ID,
        DOUBLE_XP_ID,
        DOUBLE_COINS_ID,
        EXTRA_TIME_ID,
        COMBO_GUARD_ID,
        EXTRA_TIME_BONUS_S,
        getExtraTimeBonusSeconds,
        getMultiplier,
        shouldShieldAbsorb,
        effectiveAttempts,
        starsFor,
        chronoBonus,
        normalizeRewards,
        computeLevelRewards,
        questDelta,
    });
});
