/* =============================================================================
   SKILLS-SUMMARY.JS — EDUQUEST v2.1.2
   Moteur pur de synthèse de niveau, rangs et radar de compétences.

   RÔLE ARCHITECTURAL :
   - Agrège les données réelles du joueur (XP, étoiles par niveau, paliers
     adaptatifs, précision récente, séries/combos, quêtes, badges) en un bilan
     pédagogique structuré : rang, 5 piliers (Progression, Précision,
     Régularité, Polyvalence, Maîtrise), points forts et axes de progrès.
   - Génère sans dépendance un diagramme radar pentagonal SVG accessible ainsi
     qu'un rapport texte brut copiable pour l'élève ou l'enseignant.

   DÉPENDANCES : Aucune (fonctions pures, zéro DOM, zéro stockage)
   EXPORTS UMD : window.SkillsSummary, globalThis.SkillsSummary, module.exports

   SOMMAIRE :
   1. Référentiel des rangs (RANKS), paliers & utilitaires purs
   2. Classification des matières, résolution du rang & extraction d'étoiles
   3. Calcul principal du bilan de compétences (`compute`)
   4. Rendu SVG du radar pentagonal (`renderRadarSvg`) & export texte
   ============================================================================= */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.SkillsSummary = api;
    if (typeof window !== 'undefined') window.SkillsSummary = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /* ================= 1. RÉFÉRENTIEL DES RANGS & UTILITAIRES ================= */

    /** Échelle progressive des 6 rangs académiques (condition double : maîtrise % + niveau XP). */
    const RANKS = Object.freeze([
        { id: 'apprenti', minScore: 0, minLevel: 1, title: 'Apprenti Explorateur', icon: 'compass', color: '#94a3b8', desc: 'Premiers pas sur les îles du savoir.' },
        { id: 'eclaireur', minScore: 15, minLevel: 2, title: 'Éclaireur Curieux', icon: 'sparkle', color: '#5fd4e6', desc: 'Tu prends tes marques et explores plusieurs disciplines.' },
        { id: 'disciple', minScore: 32, minLevel: 4, title: 'Disciple Assidu', icon: 'bookOpen', color: '#6bca82', desc: 'Progression régulière et bases de plus en plus solides.' },
        { id: 'stratege', minScore: 52, minLevel: 7, title: 'Stratège Confirmé', icon: 'target', color: '#ffd166', desc: 'Bonne précision et maîtrise affirmée du programme.' },
        { id: 'erudit', minScore: 72, minLevel: 12, title: 'Érudit Astral', icon: 'medal', color: '#c084fc', desc: 'Excellente polyvalence et constance sur les défis avancés.' },
        { id: 'maitre', minScore: 88, minLevel: 18, title: 'Maître du Savoir', icon: 'crown', color: '#ff9f43', desc: 'Maîtrise remarquable de l’ensemble de ton parcours scolaire.' },
    ]);

    /** Libellés et tonalités CSS des paliers adaptatifs affichés dans le bilan. */
    const TIER_LABELS = Object.freeze({
        remediation: { id: 'remediation', label: 'Consolidation', tone: 'warn' },
        standard: { id: 'standard', label: 'Standard', tone: 'cyan' },
        approfondissement: { id: 'approfondissement', label: 'Approfondissement', tone: 'gold' },
    });

    /**
     * Borne une valeur numérique dans l'intervalle `[min, max]` (repli sur `min` si NaN).
     *
     * @param {number} val - Valeur à borner.
     * @param {number} min - Borne inférieure.
     * @param {number} max - Borne supérieure.
     * @returns {number} Valeur bornée.
     */
    function clamp(val, min, max) {
        const n = Number(val);
        if (!Number.isFinite(n)) return min;
        return Math.min(max, Math.max(min, n));
    }

    /**
     * Échappe les caractères réservés XML/HTML avant insertion dans le SVG du radar.
     *
     * @param {*} str - Texte à sécuriser.
     * @returns {string} Chaîne échappée.
     */
    function escXml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /* ================= 2. CLASSIFICATION, RANG & EXTRACTION D'ÉTOILES ================= */

    /**
     * Détermine le statut pédagogique d'une matière selon le volume complété,
     * son score de maîtrise et son palier adaptatif courant.
     *
     * @param {number} completedLevels - Nombre de niveaux validés dans la matière.
     * @param {number} masteryScore - Score de maîtrise calculé (0..100).
     * @param {string} tier - Clé du palier adaptatif (`remediation` | `standard` | `approfondissement`).
     * @returns {{id:string, label:string, tone:string}} Statut structuré pour badge UI.
     */
    function statusForSubject(completedLevels, masteryScore, tier) {
        if (completedLevels <= 0) {
            return { id: 'unstarted', label: 'À découvrir', tone: 'muted' };
        }
        if (tier === 'remediation' || masteryScore < 40) {
            return { id: 'consolidate', label: 'À consolider', tone: 'warn' };
        }
        if (masteryScore >= 90 && completedLevels >= 5) {
            return { id: 'expert', label: 'Expert', tone: 'gold' };
        }
        if (masteryScore >= 70 && completedLevels >= 3) {
            return { id: 'mastered', label: 'Maîtrisé', tone: 'emerald' };
        }
        return { id: 'progressing', label: 'En progrès', tone: 'cyan' };
    }

    /**
     * Résout le rang atteint par l'élève et formule l'objectif concret pour
     * débloquer le rang suivant (niveau XP et/ou pourcentage de maîtrise).
     *
     * @param {number} playerLevel - Niveau XP actuel du joueur (>= 1).
     * @param {number} globalMasteryPct - Score global pondéré des 5 piliers (0..100).
     * @returns {object} Métadonnées du rang courant + informations de progression vers le suivant.
     */
    function resolveRank(playerLevel, globalMasteryPct) {
        let currentIdx = 0;
        for (let i = 0; i < RANKS.length; i++) {
            const r = RANKS[i];
            if (globalMasteryPct >= r.minScore && playerLevel >= r.minLevel) {
                currentIdx = i;
            }
        }
        const current = RANKS[currentIdx];
        const next = RANKS[currentIdx + 1] || null;
        let nextHint = 'Rang maximal atteint — continue de viser le 100 % partout !';
        if (next) {
            const needLevel = Math.max(0, next.minLevel - playerLevel);
            const needScore = Math.max(0, next.minScore - globalMasteryPct);
            const parts = [];
            if (needLevel > 0) parts.push(`Niveau ${next.minLevel}`);
            if (needScore > 0) parts.push(`${next.minScore} % de maîtrise`);
            nextHint = parts.length > 0
                ? `Prochain rang « ${next.title} » : atteindre ${parts.join(' et ')}.`
                : `Prochain rang « ${next.title} » tout proche !`;
        }
        return {
            ...current,
            index: currentIdx,
            totalRanks: RANKS.length,
            nextTitle: next ? next.title : null,
            nextMinScore: next ? next.minScore : 100,
            nextMinLevel: next ? next.minLevel : playerLevel,
            nextHint,
        };
    }

    /**
     * Extrait les compteurs de niveaux validés et de répartition d'étoiles (1★/2★/3★)
     * depuis un objet de progression `DB.getProgressSync`.
     *
     * @param {object|null} progressObj - Objet progression contenant une map `levels`.
     * @param {number} [fallbackDone=0] - Nombre de niveaux validés hérité si `levels` est absent.
     * @returns {{completedLevels:number, starsEarned:number, threeStarLevels:number, twoStarLevels:number, oneStarLevels:number}}
     */
    function parseProgressLevels(progressObj, fallbackDone = 0) {
        let completedLevels = 0;
        let starsEarned = 0;
        let threeStarLevels = 0;
        let twoStarLevels = 0;
        let oneStarLevels = 0;

        if (progressObj && progressObj.levels && typeof progressObj.levels === 'object') {
            const keys = Object.keys(progressObj.levels);
            for (let i = 0; i < keys.length; i++) {
                const entry = progressObj.levels[keys[i]];
                const st = clamp(parseInt(entry && entry.stars, 10) || 0, 0, 3);
                if (st > 0) {
                    completedLevels++;
                    starsEarned += st;
                    if (st === 3) threeStarLevels++;
                    else if (st === 2) twoStarLevels++;
                    else oneStarLevels++;
                }
            }
        }

        const fb = Math.max(0, parseInt(fallbackDone, 10) || 0);
        if (completedLevels === 0 && fb > 0) {
            completedLevels = fb;
            // Repli conservateur quand seule la progression numérique existe (sans détail d'étoiles)
            starsEarned = fb * 2;
            twoStarLevels = fb;
        }

        return {
            completedLevels,
            starsEarned,
            threeStarLevels,
            twoStarLevels,
            oneStarLevels,
        };
    }

    /* ================= 3. CALCUL PRINCIPAL DU BILAN DE COMPÉTENCES ================= */

    /**
     * Calcule la synthèse complète du niveau, du rang, des 5 piliers du radar,
     * des matières triées, des points forts et des recommandations personnalisées.
     *
     * @param {object} [input={}] - Instantané des statistiques joueur (xp, coins, streak, badges, quests, subjects).
     * @returns {{levelInfo:object, globalMasteryPct:number, pillars:Array<object>, totals:object, strengths:Array<object>, toConsolidate:Array<object>, nextAction:string, subjectSkills:Array<object>}}
     */
    function compute(input = {}) {
        const xp = Math.max(0, parseInt(input.xp, 10) || 0);
        const coins = Math.max(0, parseInt(input.coins, 10) || 0);
        const totalScore = Math.max(0, parseInt(input.totalScore, 10) || 0);
        const playerLevel = Math.floor(xp / 100) + 1;
        const xpInLevel = xp % 100;
        const xpToNext = 100 - xpInLevel;

        const streak = input.streak || {};
        const streakCount = Math.max(0, parseInt(streak.count, 10) || 0);
        const streakBest = Math.max(streakCount, parseInt(streak.best, 10) || 0);
        const combo = Math.max(0, parseInt(streak.combo, 10) || 0);
        const maxCombo = Math.max(combo, parseInt(streak.maxCombo, 10) || 0);

        const badges = input.badges || {};
        const badgesUnlockedInTrack = Math.max(0, parseInt(badges.unlockedInTrack, 10) || 0);
        const badgesTotalInTrack = Math.max(0, parseInt(badges.totalInTrack, 10) || 0);
        const badgesUnlockedGlobal = Math.max(badgesUnlockedInTrack, parseInt(badges.unlockedGlobal, 10) || 0);
        const badgesTotalGlobal = Math.max(badgesTotalInTrack, parseInt(badges.totalGlobal, 10) || 0);

        const quests = input.quests || {};
        const questsClaimed = Math.max(0, parseInt(quests.claimed, 10) || 0);
        const questsTotal = Math.max(0, parseInt(quests.total, 10) || 0);

        const rawSubjects = Array.isArray(input.subjects) ? input.subjects : [];

        let totalCompleted = 0;
        let totalLevels = 0;
        let totalStars = 0;
        let threeStarCount = 0;
        let startedSubjects = 0;
        let masteredSubjects = 0;
        let consolidateSubjects = 0;
        let approfondissementCount = 0;
        let specialtyCount = 0;
        let specialtyStarted = 0;
        let adaptiveAnswersTotal = 0;
        let adaptiveAnswersCorrect = 0;
        let adaptiveFirstTryTotal = 0;

        const subjectSkills = rawSubjects.map(s => {
            const total = Math.max(0, parseInt(s.totalLevels, 10) || 0);
            const completed = Math.min(total || Number.MAX_SAFE_INTEGER, Math.max(0, parseInt(s.completedLevels, 10) || 0));
            const stars = Math.min(completed * 3, Math.max(0, parseInt(s.starsEarned, 10) || 0));
            const three = Math.min(completed, Math.max(0, parseInt(s.threeStarLevels, 10) || 0));
            const isSpecialty = Boolean(s.isSpecialty || s._isSpecialty);

            const adaptive = s.adaptive || {};
            const tierKey = TIER_LABELS[adaptive.tier] ? adaptive.tier : 'standard';
            const tierMeta = TIER_LABELS[tierKey];
            const recent = Array.isArray(adaptive.recentResults) ? adaptive.recentResults.filter(r => r && typeof r === 'object') : [];
            const recentTotal = recent.length;
            const recentWins = recent.filter(r => Boolean(r.ok)).length;
            const recentFirstTry = recent.filter(r => Boolean(r.ok && r.firstTry)).length;
            const recentAccuracyPct = recentTotal > 0 ? Math.round((recentWins / recentTotal) * 100) : null;

            adaptiveAnswersTotal += recentTotal;
            adaptiveAnswersCorrect += recentWins;
            adaptiveFirstTryTotal += recentFirstTry;

            const completionPct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
            const avgStars = completed > 0 ? Number((stars / completed).toFixed(2)) : 0;
            const starQualityPct = completed > 0 ? Math.round((stars / (completed * 3)) * 100) : 0;
            const perfectRatePct = completed > 0 ? Math.round((three / completed) * 100) : 0;

            // Jalon de compétence réaliste (20 niveaux max par matière pour évaluer la maîtrise, tout en affichant total/100)
            const milestoneTarget = total > 0 ? Math.min(total, 20) : 10;
            const volumeScore = completed > 0 ? Math.min(100, Math.round((completed / Math.max(1, milestoneTarget)) * 100)) : 0;
            const qualityScore = recentAccuracyPct !== null
                ? Math.round(starQualityPct * 0.65 + recentAccuracyPct * 0.35)
                : starQualityPct;

            let masteryScore = 0;
            if (completed > 0 || recentTotal > 0) {
                const tierDelta = tierKey === 'approfondissement' ? 6 : (tierKey === 'remediation' ? -8 : 0);
                masteryScore = clamp(Math.round(volumeScore * 0.45 + qualityScore * 0.55 + tierDelta), 5, 100);
                // Évite qu'un seul niveau réussi ne donne déjà un score d'expert
                if (completed === 1 && masteryScore > 45) masteryScore = 45;
                else if (completed === 2 && masteryScore > 65) masteryScore = 65;
            }

            const status = statusForSubject(completed, masteryScore, tierKey);

            totalCompleted += completed;
            totalLevels += total;
            totalStars += stars;
            threeStarCount += three;
            if (completed > 0) startedSubjects++;
            if (status.id === 'mastered' || status.id === 'expert') masteredSubjects++;
            if (status.id === 'consolidate') consolidateSubjects++;
            if (tierKey === 'approfondissement') approfondissementCount++;
            if (isSpecialty) {
                specialtyCount++;
                if (completed > 0) specialtyStarted++;
            }

            return {
                id: String(s.id || ''),
                name: String(s.name || s.id || 'Matière'),
                icon: s.icon || '',
                islandSrc: s.islandSrc || '',
                isSpecialty,
                completedLevels: completed,
                totalLevels: total,
                completionPct,
                starsEarned: stars,
                threeStarLevels: three,
                avgStars,
                starQualityPct,
                perfectRatePct,
                recentAccuracyPct,
                recentTotal,
                tier: tierMeta,
                masteryScore,
                status,
            };
        });

        const totalSubjects = subjectSkills.length;
        const avgStars = totalCompleted > 0 ? Number((totalStars / totalCompleted).toFixed(2)) : 0;
        const starQualityGlobal = totalCompleted > 0 ? Math.round((totalStars / (totalCompleted * 3)) * 100) : 0;
        const perfectPct = totalCompleted > 0 ? Math.round((threeStarCount / totalCompleted) * 100) : 0;

        let overallAccuracyPct = null;
        let accuracySource = 'none';
        if (adaptiveAnswersTotal >= 3) {
            overallAccuracyPct = Math.round((adaptiveAnswersCorrect / adaptiveAnswersTotal) * 100);
            accuracySource = 'adaptive';
        } else if (totalCompleted > 0) {
            overallAccuracyPct = starQualityGlobal;
            accuracySource = 'stars';
        }

        // --- Calcul des 5 piliers de compétences (0..100) ---
        const realisticProgTarget = totalSubjects > 0
            ? Math.min(totalLevels || (totalSubjects * 10), Math.max(10, totalSubjects * 8))
            : 10;
        const progressionScore = totalCompleted > 0
            ? clamp(Math.round((totalCompleted / Math.max(1, realisticProgTarget)) * 100), 4, 100)
            : 0;

        const precisionScore = (totalCompleted === 0 && adaptiveAnswersTotal === 0)
            ? 0
            : (adaptiveAnswersTotal >= 3
                ? clamp(Math.round(starQualityGlobal * 0.55 + (adaptiveAnswersCorrect / adaptiveAnswersTotal) * 100 * 0.45), 0, 100)
                : starQualityGlobal);

        const streakScore = Math.min(100, Math.round((streakBest / 12) * 100));
        const comboScore = Math.min(100, Math.round((maxCombo / 10) * 100));
        const questScore = questsTotal > 0 ? Math.round((questsClaimed / questsTotal) * 100) : 0;
        const regulariteScore = (streakBest === 0 && maxCombo === 0 && questsClaimed === 0)
            ? 0
            : clamp(Math.round(streakScore * 0.45 + comboScore * 0.35 + questScore * 0.20), 5, 100);

        let polyvalenceScore = totalSubjects > 0 ? Math.round((startedSubjects / totalSubjects) * 100) : 0;
        if (specialtyCount > 0 && specialtyStarted > 0) {
            const specRatio = specialtyStarted / specialtyCount;
            polyvalenceScore = clamp(Math.round(polyvalenceScore * 0.75 + specRatio * 100 * 0.25), 0, 100);
        }

        const badgeRatio = badgesTotalInTrack > 0 ? Math.round((badgesUnlockedInTrack / badgesTotalInTrack) * 100) : 0;
        const challengeRatio = startedSubjects > 0 ? Math.round((approfondissementCount / startedSubjects) * 100) : 0;
        const maitriseScore = (totalCompleted === 0 && badgesUnlockedInTrack === 0)
            ? 0
            : clamp(Math.round(perfectPct * 0.55 + badgeRatio * 0.25 + challengeRatio * 0.20), 0, 100);

        const pillars = [
            {
                id: 'progression',
                label: 'Progression',
                score: progressionScore,
                color: '#5fd4e6',
                detail: `${totalCompleted} niveau${totalCompleted > 1 ? 'x' : ''} validé${totalCompleted > 1 ? 's' : ''}`,
            },
            {
                id: 'precision',
                label: 'Précision',
                score: precisionScore,
                color: '#6bca82',
                detail: overallAccuracyPct !== null ? `${overallAccuracyPct} % de réussite` : 'Aucun quiz joué',
            },
            {
                id: 'regularite',
                label: 'Régularité',
                score: regulariteScore,
                color: '#ff9f43',
                detail: `Record ${streakBest} · Combo x${maxCombo}`,
            },
            {
                id: 'polyvalence',
                label: 'Polyvalence',
                score: polyvalenceScore,
                color: '#c084fc',
                detail: `${startedSubjects}/${totalSubjects} matière${totalSubjects > 1 ? 's' : ''} explorée${startedSubjects > 1 ? 's' : ''}`,
            },
            {
                id: 'maitrise',
                label: 'Maîtrise',
                score: maitriseScore,
                color: '#ffd166',
                detail: `${threeStarCount} niveau${threeStarCount > 1 ? 'x' : ''} à 3★`,
            },
        ];

        // Score global de maîtrise : moyenne pondérée des 5 piliers (somme des poids = 1.00)
        const globalMasteryPct = clamp(Math.round(
            progressionScore * 0.25 +
            precisionScore * 0.25 +
            maitriseScore * 0.20 +
            polyvalenceScore * 0.15 +
            regulariteScore * 0.15
        ), 0, 100);

        const rank = resolveRank(playerLevel, globalMasteryPct);

        // --- Points forts (top 3 matières solides) ---
        const strengths = subjectSkills
            .filter(s => s.completedLevels > 0 && s.masteryScore >= 55)
            .sort((a, b) => (b.masteryScore - a.masteryScore) || (b.completedLevels - a.completedLevels))
            .slice(0, 3);

        // --- Axes de progrès prioritaires (top 3 recommandations actionnables) ---
        const weakStarted = subjectSkills
            .filter(s => s.completedLevels > 0 && (s.tier.id === 'remediation' || s.masteryScore < 60))
            .sort((a, b) => (a.masteryScore - b.masteryScore) || (a.avgStars - b.avgStars))
            .map(s => ({
                ...s,
                reason: s.tier.id === 'remediation'
                    ? 'Palier Consolidation actif — reprends les bases en douceur.'
                    : `Moyenne ${s.avgStars}/3 ★ — vise un sans-faute pour progresser.`,
            }));

        const unstartedPriority = subjectSkills
            .filter(s => s.completedLevels === 0)
            .sort((a, b) => (Number(b.isSpecialty) - Number(a.isSpecialty)))
            .map(s => ({
                ...s,
                reason: s.isSpecialty
                    ? 'Spécialité clé de ta filière pas encore explorée.'
                    : 'Matière du programme à découvrir pour booster ta polyvalence.',
            }));

        const toConsolidate = weakStarted.concat(unstartedPriority).slice(0, 3);

        // --- Conseil personnalisé principal ---
        let nextAction = '';
        if (totalCompleted === 0) {
            const firstTarget = toConsolidate[0] ? toConsolidate[0].name : 'ta première matière';
            nextAction = `Lance un premier niveau en « ${firstTarget} » pour initialiser ton profil de compétences.`;
        } else if (weakStarted.length > 0) {
            nextAction = `Priorité conseillée : consolide « ${weakStarted[0].name} » (${weakStarted[0].masteryScore} %) pour équilibrer tes compétences.`;
        } else if (polyvalenceScore < 60 && unstartedPriority.length > 0) {
            nextAction = `Belle précision ! Explore « ${unstartedPriority[0].name} » pour améliorer ta polyvalence (${startedSubjects}/${totalSubjects} matières).`;
        } else if (rank.nextTitle) {
            nextAction = rank.nextHint;
        } else {
            nextAction = 'Profil d’excellence : entretiens ta série et vise les 3★ sur tous les niveaux !';
        }

        // Tri par défaut des matières dans la liste : spécialités / entamées puis score décroissant
        const sortedSubjects = subjectSkills.slice().sort((a, b) => {
            if (b.completedLevels > 0 && a.completedLevels === 0) return 1;
            if (a.completedLevels > 0 && b.completedLevels === 0) return -1;
            if (b.masteryScore !== a.masteryScore) return b.masteryScore - a.masteryScore;
            if (b.isSpecialty !== a.isSpecialty) return Number(b.isSpecialty) - Number(a.isSpecialty);
            return a.name.localeCompare(b.name, 'fr');
        });

        return {
            levelInfo: {
                level: playerLevel,
                xp,
                xpInLevel,
                xpToNext,
                coins,
                totalScore,
                rank,
            },
            globalMasteryPct,
            pillars,
            totals: {
                totalCompleted,
                totalLevels,
                totalStars,
                threeStarCount,
                avgStars,
                starQualityGlobal,
                perfectPct,
                startedSubjects,
                totalSubjects,
                masteredSubjects,
                consolidateSubjects,
                approfondissementCount,
                overallAccuracyPct,
                accuracySource,
                adaptiveAnswersTotal,
                adaptiveFirstTryTotal,
                streakCount,
                streakBest,
                combo,
                maxCombo,
                badgesUnlockedInTrack,
                badgesTotalInTrack,
                badgesUnlockedGlobal,
                badgesTotalGlobal,
                questsClaimed,
                questsTotal,
            },
            strengths,
            toConsolidate,
            nextAction,
            subjectSkills: sortedSubjects,
        };
    }

    /* ================= 4. RENDU SVG DU RADAR & EXPORT TEXTE ================= */

    /**
     * Génère un diagramme radar pentagonal SVG (zéro dépendance externe, 100 % accessible).
     * Le premier axe pointe verticalement vers le haut (`-π/2`), avec 4 anneaux
     * concentriques (25 %, 50 %, 75 %, 100 %) et un rayon minimal de 8 % pour que
     * le polygone reste lisible même sur un profil débutant.
     *
     * @param {Array<{id:string, label:string, score:number, color:string}>} pillars - Piliers issus de `compute().pillars`.
     * @returns {string} Balise `<svg>` complète ou chaîne vide si moins de 3 piliers.
     */
    function renderRadarSvg(pillars) {
        const list = Array.isArray(pillars) && pillars.length >= 3 ? pillars : [];
        if (list.length === 0) return '';

        const cx = 180;
        const cy = 144;
        const maxR = 82;
        const n = list.length;

        /** Convertit un couple (indice d'axe, rayon normalisé) en coordonnées cartésiennes SVG. */
        const pointAt = (index, ratio) => {
            const angle = (-Math.PI / 2) + (index * 2 * Math.PI) / n;
            return {
                x: Number((cx + Math.cos(angle) * maxR * ratio).toFixed(1)),
                y: Number((cy + Math.sin(angle) * maxR * ratio).toFixed(1)),
            };
        };

        const rings = [0.25, 0.5, 0.75, 1].map(r => {
            const pts = [];
            for (let i = 0; i < n; i++) {
                const p = pointAt(i, r);
                pts.push(`${p.x},${p.y}`);
            }
            return `<polygon points="${pts.join(' ')}" fill="none" stroke="rgba(255,255,255,${r === 1 ? '0.2' : '0.09'})" stroke-width="${r === 1 ? '1.2' : '1'}" />`;
        }).join('');

        const axes = list.map((_, i) => {
            const p = pointAt(i, 1);
            return `<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" stroke="rgba(255,255,255,0.12)" stroke-width="1" />`;
        }).join('');

        const dataPts = list.map((pillar, i) => {
            const ratio = Math.max(0.08, clamp(pillar.score, 0, 100) / 100);
            return pointAt(i, ratio);
        });
        const polyPoints = dataPts.map(p => `${p.x},${p.y}`).join(' ');

        const dots = dataPts.map((p, i) => {
            // Validation hexadécimale stricte de la couleur avant injection dans l'attribut SVG
            const col = /^#[0-9a-f]{6}$/i.test(String(list[i].color || '')) ? list[i].color : '#ffd166';
            return `<circle cx="${p.x}" cy="${p.y}" r="4.2" fill="${col}" stroke="#0a1628" stroke-width="1.5" />`;
        }).join('');

        const labels = list.map((pillar, i) => {
            const p = pointAt(i, 1.27);
            let anchor = 'middle';
            if (p.x < cx - 18) anchor = 'end';
            else if (p.x > cx + 18) anchor = 'start';
            const score = clamp(pillar.score, 0, 100);
            return `
                <text x="${p.x}" y="${p.y - 3}" text-anchor="${anchor}" fill="#eef4ff" font-family="Rajdhani, sans-serif" font-size="11.5" font-weight="700">${escXml(pillar.label)}</text>
                <text x="${p.x}" y="${p.y + 11}" text-anchor="${anchor}" fill="#ffd166" font-family="Rajdhani, sans-serif" font-size="11" font-weight="700">${score}%</text>
            `;
        }).join('');

        return `<svg viewBox="0 0 360 286" class="dash-skills-radar-svg" role="img" aria-label="Radar des 5 piliers de compétences">
            <defs>
                <linearGradient id="eqRadarFill" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="#ffd166" stop-opacity="0.42" />
                    <stop offset="100%" stop-color="#5fd4e6" stop-opacity="0.34" />
                </linearGradient>
            </defs>
            ${rings}
            ${axes}
            <polygon points="${polyPoints}" fill="url(#eqRadarFill)" stroke="#ffd166" stroke-width="2" stroke-linejoin="round" />
            ${dots}
            ${labels}
        </svg>`;
    }

    /**
     * Formate la synthèse en rapport texte brut lisible (copie presse-papiers
     * pour partage avec un enseignant ou un parent).
     *
     * @param {object} summary - Résultat retourné par `compute()`.
     * @param {{username?:string, trackLabel?:string}} [meta={}] - Métadonnées d'en-tête du profil.
     * @returns {string} Rapport multi-lignes prêt à copier, ou chaîne vide si `summary` invalide.
     */
    function formatPlainTextReport(summary, meta = {}) {
        if (!summary || !summary.levelInfo) return '';
        const player = meta.username ? `Élève : ${meta.username}` : 'Profil invité';
        const track = meta.trackLabel ? `Parcours : ${meta.trackLabel}` : '';
        const lines = [
            `=== EDUQUEST — Bilan de niveau & compétences ===`,
            [player, track].filter(Boolean).join(' · '),
            `Niveau ${summary.levelInfo.level} (${summary.levelInfo.xp} XP) — Rang : ${summary.levelInfo.rank.title}`,
            `Maîtrise globale : ${summary.globalMasteryPct}% · Niveaux validés : ${summary.totals.totalCompleted} · Moyenne : ${summary.totals.avgStars}/3 ★`,
            summary.totals.overallAccuracyPct !== null ? `Taux de réussite : ${summary.totals.overallAccuracyPct}% · Record série : ${summary.totals.streakBest}` : '',
            '',
            'Piliers de compétences :',
            ...summary.pillars.map(p => `- ${p.label} : ${p.score}% (${p.detail})`),
        ].filter(l => l !== undefined);

        if (summary.strengths.length > 0) {
            lines.push('', 'Points forts :');
            summary.strengths.forEach(s => lines.push(`- ${s.name} : ${s.masteryScore}% (${s.completedLevels} niv., ${s.avgStars}/3 ★)`));
        }
        if (summary.toConsolidate.length > 0) {
            lines.push('', 'Axes de progrès :');
            summary.toConsolidate.forEach(s => lines.push(`- ${s.name} : ${s.reason}`));
        }
        return lines.join('\n').trim();
    }

    return Object.freeze({
        RANKS,
        parseProgressLevels,
        compute,
        renderRadarSvg,
        formatPlainTextReport,
    });
});
