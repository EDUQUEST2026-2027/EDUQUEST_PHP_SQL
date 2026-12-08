/* =============================================================================
   QUIZ-SESSION.JS — EDUQUEST v2.1.2
   Orchestrateur unifié de soumission de réponse pour la carte (map.php) et
   le tableau de bord (dashboard.php).

   RÔLE ARCHITECTURAL :
   - Centralise l'intégralité du cycle de correction d'une tentative :
     verrou anti double-soumission, appel `AiProvider.submitAnswer()`,
     gestion du dépassement chronomètre, consommation des boosters défensifs
     (Bouclier d'Étoile puis Flamme Éternelle), persistance anti-triche des
     erreurs (`DB.recordLevelFailure`), réinitialisation des variantes et mise
     à jour du moteur adaptatif (`AdaptiveEngine.recordOutcome`).
   - Toutes les dépendances sont injectables via `deps` pour les tests Node.

   DÉPENDANCES : AiProvider, DB, GameRules, AdaptiveEngine, AudioManager,
                 showNotification (toutes résolues dynamiquement ou injectées)
   EXPORTS UMD : window.QuizSession, globalThis.QuizSession, module.exports

   SOMMAIRE :
   1. Utilitaires de formatage & résolution des dépendances
   2. Modèle de tentative (`createAttempt`)
   3. Pipeline de soumission (`submit`) & préparation des réessais
   ============================================================================= */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.QuizSession = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    /* ================= 1. FORMATAGE & RÉSOLUTION DES DÉPENDANCES ================= */

    const TIMEOUT_EXPLANATION = 'Temps écoulé ! Tu as dépassé les 30 secondes accordées.';

    /**
     * Formate le message pédagogique affiché quand le chronomètre arrive à 0.
     *
     * @param {number} [durationSec] - Durée configurée du chronomètre en secondes.
     * @returns {string} Message explicatif adapté à la durée effective.
     */
    function formatTimeoutExplanation(durationSec) {
        const d = Number(durationSec);
        if (Number.isFinite(d) && d > 0) {
            return `Temps écoulé ! Tu as dépassé les ${Math.round(d)} secondes accordées.`;
        }
        return TIMEOUT_EXPLANATION;
    }

    /**
     * Résout les modules collaborateurs à partir d'un objet d'injection (tests)
     * ou de l'objet global (`window` / `globalThis`).
     *
     * @param {object} [deps] - Surcharges de dépendances pour tests unitaires.
     * @returns {{ai:object, db:object, rules:object, adaptive:object, audio:object, notify:Function|null}}
     */
    function resolve(deps) {
        const d = deps || {};
        return {
            ai: d.AiProvider || root.AiProvider,
            db: d.DB || root.DB,
            rules: d.GameRules || root.GameRules,
            adaptive: d.AdaptiveEngine || root.AdaptiveEngine,
            audio: d.AudioManager || root.AudioManager,
            notify: d.notify || (typeof root.showNotification === 'function' ? root.showNotification : null),
        };
    }

    /* ================= 2. MODÈLE DE TENTATIVE ================= */

    /**
     * Crée un objet d'état de tentative standardisé (identique entre map.php et dashboard.php).
     *
     * @param {object} [extra] - Propriétés initiales à fusionner (ex. `attempts`, `salt` restaurés anti-triche).
     * @returns {object} État mutable de la tentative courante.
     */
    function createAttempt(extra) {
        return Object.assign({
            attempts: 0,
            variant: 0,
            salt: 0,
            submitted: null,
            answered: false,
            isCorrect: false,
            checking: false,
            lesson: null,
            questionId: null,
            explanation: '',
            usedShield: false,
            signature: '',
            failedSignatures: [],
            source: 'local',
            providerId: null,
            providerName: '',
            difficultyTier: 'standard',
            tierInfo: null,
            chronoDuration: 0,
        }, extra || {});
    }

    /* ================= 3. PIPELINE DE SOUMISSION & RÉESSAIS ================= */

    /**
     * Soumet la réponse de l'élève, applique les règles métier (boosters,
     * anti-triche, audio, moteur adaptatif) et déclenche les deux passes de rendu
     * (état « vérification en cours » puis état « corrigé »).
     *
     * @param {object} attempt - État mutable de la tentative (`createAttempt`).
     * @param {*} rawAnswer - Réponse brute soumise (ou `GameRules.TIMEOUT_ANSWER`).
     * @param {object} hooks - Callbacks et contexte de la modale appelante.
     * @param {Function} hooks.render - Re-rendu de l'UI (appelé avant puis après correction).
     * @param {Function} hooks.isStale - Retourne true si la modale a été fermée/remplacée pendant l'appel async.
     * @param {string} [hooks.subjectId] - Identifiant de matière (anti-triche & adaptatif).
     * @param {string} [hooks.niveau] - Classe scolaire courante.
     * @param {number} [hooks.levelIndex] - Indice du niveau (0..99).
     * @param {number} [hooks.chronoDuration] - Durée du chrono pour le message d'expiration.
     * @param {object} [deps] - Dépendances injectées pour les tests unitaires.
     * @returns {Promise<{isCorrect:boolean, shieldAbsorbed:boolean}|null>} Résultat ou null si ignoré/obsolète.
     */
    async function submit(attempt, rawAnswer, hooks, deps) {
        const { ai, db, rules, adaptive, audio, notify } = resolve(deps);
        const h = hooks || {};
        const render = typeof h.render === 'function' ? h.render : () => {};
        const isStale = typeof h.isStale === 'function' ? h.isStale : () => false;

        // Anti double-soumission (double clic, Entrée + clic, chrono + clic)
        if (attempt.checking === true || attempt.answered) return null;

        attempt.submitted = rawAnswer;
        attempt.attempts += 1;
        attempt.checking = true;
        render();

        let result;
        try {
            result = await ai.submitAnswer(attempt.questionId, attempt.lesson, rawAnswer);
        } catch (err) {
            console.warn('[QuizSession] Correction impossible, réponse considérée fausse.', err);
            result = { isCorrect: false, explanation: '', answerKey: {} };
        }
        // Abandon silencieux si l'élève a fermé la modale ou changé de niveau pendant la requête
        if (isStale()) return null;

        const isTimeout = rules && rawAnswer === rules.TIMEOUT_ANSWER;
        attempt.checking = false;
        attempt.answered = true;
        attempt.isCorrect = Boolean(result && result.isCorrect) && !isTimeout;
        const duration = h.chronoDuration || attempt.chronoDuration || 0;
        attempt.explanation = isTimeout
            ? formatTimeoutExplanation(duration)
            : ((result && result.explanation) || '');
        // Fusionne la clé de réponse renvoyée par le serveur pour permettre QuizEngine.reveal()
        attempt.lesson = Object.assign({}, attempt.lesson, (result && result.answerKey) || {});

        let shieldAbsorbed = false;
        if (attempt.isCorrect) {
            if (db && db.recordCorrectAnswer) db.recordCorrectAnswer();
            if (audio && typeof audio.playSfx === 'function') audio.playSfx('correct');
        } else {
            // Mémorise la signature ratée pour empêcher son retour au réessai
            if (attempt.signature) {
                if (!Array.isArray(attempt.failedSignatures)) attempt.failedSignatures = [];
                if (!attempt.failedSignatures.includes(attempt.signature)) {
                    attempt.failedSignatures.push(attempt.signature);
                }
            }
            // Priorité défensive : 1) Bouclier d'Étoile (protège 3★ + série), 2) Flamme Éternelle (protège uniquement série/combo)
            let boostersAllowed = true;
            try {
                if (root && root.AdminStore && typeof root.AdminStore.getSiteConfig === 'function') {
                    boostersAllowed = root.AdminStore.getSiteConfig().enableBoosters !== false;
                }
            } catch { /* ignore */ }
            const shieldId = rules ? rules.SHIELD_ID : 'boost-shield';
            const comboGuardId = (rules && rules.COMBO_GUARD_ID) ? rules.COMBO_GUARD_ID : 'boost-combo';
            const hasShield = boostersAllowed && Boolean(db && db.hasBooster && db.hasBooster(shieldId));
            const streakSnap = (db && typeof db.getStreakData === 'function') ? db.getStreakData() : null;
            const hasStreakToProtect = !streakSnap || (streakSnap.combo || 0) > 0 || (streakSnap.count || 0) > 0;
            let comboGuardUsed = false;
            if (boostersAllowed && rules && rules.shouldShieldAbsorb(attempt, hasShield) && db.useBooster(shieldId)) {
                attempt.usedShield = true;
                shieldAbsorbed = true;
                if (notify) notify('🛡️ Bouclier d\'Étoile consommé : série et 3 étoiles protégées !', 'info');
            } else if (boostersAllowed && hasStreakToProtect && db && db.hasBooster && db.hasBooster(comboGuardId) && db.useBooster(comboGuardId)) {
                attempt.usedComboGuard = true;
                comboGuardUsed = true;
                if (notify) notify('🔥 Flamme Éternelle consommée : ta série et ton combo sont sauvegardés !', 'info');
            }
            if (db && db.recordWrongAnswer) db.recordWrongAnswer(shieldAbsorbed || comboGuardUsed);

            // Persistance anti-triche immédiate : quitter / recharger la page ne remet pas les étoiles à 3
            if (db && typeof db.recordLevelFailure === 'function' && h.subjectId && h.levelIndex != null) {
                const persisted = db.recordLevelFailure(h.subjectId, h.niveau || '6eme', h.levelIndex, {
                    shieldAbsorbed,
                    failedSignature: attempt.signature || '',
                });
                if (persisted && typeof persisted.questionSalt === 'number') {
                    attempt.salt = persisted.questionSalt;
                }
            }
            if (ai && typeof ai.resetLevelQuestions === 'function' && h.subjectId && h.levelIndex != null) {
                ai.resetLevelQuestions(h.subjectId, h.levelIndex, h.niveau || '6eme');
            }
            if (audio && typeof audio.playSfx === 'function') audio.playSfx('wrong');
        }

        // Mise à jour du moteur adaptatif (Consolidation / Standard / Approfondissement)
        if (adaptive && typeof adaptive.recordOutcome === 'function' && h.subjectId) {
            attempt.tierInfo = adaptive.recordOutcome(h.subjectId, h.niveau || '6eme', {
                isCorrect: attempt.isCorrect,
                firstTry: attempt.isCorrect && attempt.attempts === 1,
            });
            if (attempt.tierInfo && attempt.tierInfo.id) {
                attempt.difficultyTier = attempt.tierInfo.id;
            }
        }

        render();
        return { isCorrect: attempt.isCorrect, shieldAbsorbed };
    }

    /**
     * Réinitialise les champs transitoires d'une tentative pour un nouvel essai
     * tout en incrémentant le sel (`salt`) afin de forcer une nouvelle question.
     *
     * @param {object} attempt - État mutable de la tentative.
     * @param {number} nextVariant - Prochain indice de variante (0..2).
     * @returns {object} La tentative mise à jour (état `checking: 'loading'`).
     */
    function resetForRetry(attempt, nextVariant) {
        attempt.variant = nextVariant;
        attempt.salt = (Number(attempt.salt) || 0) + 1;
        attempt.submitted = null;
        attempt.answered = false;
        attempt.isCorrect = false;
        attempt.checking = 'loading';
        attempt.explanation = '';
        return attempt;
    }

    /**
     * Tire un nouvel indice de variante parmi {0, 1, 2} garanti différent de `current`.
     *
     * @param {number} current - Variante actuellement affichée.
     * @param {Function} [rand=Math.random] - Générateur aléatoire injectable (tests).
     * @returns {number} Nouvel indice de variante (0, 1 ou 2).
     */
    function nextVariant(current, rand) {
        const r = typeof rand === 'function' ? rand : Math.random;
        return ((Number(current) || 0) + 1 + Math.floor(r() * 2)) % 3;
    }

    return Object.freeze({
        createAttempt,
        submit,
        resetForRetry,
        nextVariant,
        formatTimeoutExplanation,
        TIMEOUT_EXPLANATION,
    });
});
