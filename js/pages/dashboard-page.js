/* EDUQUEST v3.4.0 — Module Tableau de bord (extrait de js/app.js) */
function initDashboard() {
    const dashApp = document.getElementById('dashboard-app');
    if (!dashApp) return; // Pas sur la page dashboard.php → on sort
    if (getSiteConfigSafe().allowGuestMode === false && typeof DB !== 'undefined' && typeof DB.isLoggedIn === 'function' && !DB.isLoggedIn()) {
        window.location.href = 'index.php?loginRequired=1';
        return;
    }

    DASH_SUBJECTS = getEffectiveSubjects();

    function getShopCatalog() {
        return getShopCatalogSafe();
    }

    /* ============ ÉTAT PERSISTÉ ============ */

    /**
     * Charge l'état du dashboard depuis localStorage via DB.
     * Toutes les valeurs sont des strings dans DB, on les parse ici.
     */
    function loadState() {
        const savedSkin = getOption('dash_equippedSkin') || 'aurore';
        const savedAura = getOption('dash_equippedAura');
        const catalog = getShopCatalog();
        const curItem = catalog.find(s => s.id === savedSkin);
        const curCat = curItem ? (curItem.category || 'aura') : 'aura';

        const equippedAura = savedAura || (curCat === 'aura' ? savedSkin : 'aurore');
        const equippedAvatar = getEquippedAvatarId();
        const siteCfg = getSiteConfigSafe();
        const adminTheme = siteCfg.defaultTheme || 'default';
        const equippedTheme = siteCfg.allowClientAppearance === false
            ? adminTheme
            : (getOption('dash_equippedTheme') || adminTheme);
        document.documentElement.setAttribute('data-theme', equippedTheme);

        let parsedProgress = {};
        try {
            parsedProgress = JSON.parse(getOption('dash_progress') || '{}') || {};
        } catch { parsedProgress = {}; }

        return {
            coins:          parseInt(getOption('dash_coins') || String(getStartingCoinsSafe()), 10),
            xp:             parseInt(getOption('dash_xp') || '0', 10),
            equippedSkin:   savedSkin,
            equippedAura:   equippedAura,
            equippedAvatar: equippedAvatar,
            equippedTitle:  getOption('dash_equippedTitle') || '',
            equippedTheme:  equippedTheme,
            ownedSkins:     getOwnedSkinsSafe(),
            shopCategory:   'all',
            subjectFilter:  'all',
            skillsFilter:   'all',
            badgeShowAll:   false,
            badgeFiliereFilter: 'mine', // 'mine' | 'all' | 'universal' | 'college' | <filiereId>
            badgeStatusFilter:  'all',  // 'all' | 'unlocked' | 'locked'
            badgeSort:      'relevance',// 'relevance' | 'unlocked_first' | 'locked_first' | 'filiere' | 'alpha'
            questsCollapsed: getOption('dash_quests_collapsed') === 'true',
            bottomNavHidden: getOption('mobile_bottom_nav_hidden') === 'true',
            view:           'dashboard', // Toujours revenir au dashboard au chargement
            currentSubject: null,
            progress:       parsedProgress,
            quiz:           null,
            badges:         DB.getBadges(), // Identifiants des badges déjà débloqués
        };
    }

    /** Sauvegarde l'état modifiable dans localStorage via DB (écriture groupée). */
    function persistState() {
        const patch = {
            dash_coins:          String(state.coins),
            dash_xp:             String(state.xp),
            dash_equippedSkin:   state.equippedSkin || 'aurore',
            dash_equippedAura:   state.equippedAura || 'aurore',
            dash_equippedAvatar: state.equippedAvatar || 'robot',
            dash_equippedTitle:  state.equippedTitle || '',
            dash_equippedTheme:  state.equippedTheme || 'default',
            dash_ownedSkins:     JSON.stringify(state.ownedSkins),
            dash_progress:       JSON.stringify(state.progress),
        };
        if (typeof DB !== 'undefined' && typeof DB.saveOptions === 'function') {
            DB.saveOptions(patch);
        } else {
            Object.entries(patch).forEach(([k, v]) => saveOption(k, v));
        }
    }

    let state = loadState();
    // Lien direct vers la boutique (ex: depuis le sélecteur d'avatar de la carte ou les thèmes dans Options)
    if (window.location.hash === '#boutique-avatars' || window.location.hash === '#boutique-themes' || window.location.hash === '#boutique' || window.location.hash === '#shop') {
        state.view = 'shop';
        state.shopCategory = (window.location.hash === '#boutique-avatars')
            ? 'avatar'
            : (window.location.hash === '#boutique-themes' ? 'theme' : 'all');
        try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch { /* ignore */ }
    } else if (window.location.hash === '#bilan' || window.location.hash === '#competences' || window.location.hash === '#skills') {
        state.view = 'skills';
        try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch { /* ignore */ }
    }
    // Initialise la progression pour les matières qui n'ont pas encore de données
    DASH_SUBJECTS.forEach(s => {
        if (!(s.id in state.progress)) state.progress[s.id] = 0;
    });

    /* ============ HELPERS ============ */
    function skinColor(id) {
        const targetId = id || state.equippedAura || 'aurore';
        const item = getShopCatalog().find(s => s.id === targetId);
        return item ? (item.color || '#4fd8c4') : '#4fd8c4';
    }
    /** Chemin de l'image de portrait d'un skin, ou null pour les skins "halo de couleur" pure. */
    function skinImage(id) {
        const targetId = id || state.equippedAvatar || 'robot';
        const item = getShopCatalog().find(s => s.id === targetId);
        return (item && isSafeAvatarImgSrc(item.img)) ? item.img : null;
    }
    function level() { return Math.floor(state.xp / getXpPerLevelSafe()) + 1; }
    function xpInLevel() { return state.xp % getXpPerLevelSafe(); }

    function triggerBadgesCheck(extra = {}) {
        const unlocked = checkBadges({ dashProgress: state.progress, ...extra });
        state.badges = DB.getBadges();
        return unlocked;
    }
    // Validation passive immédiate de tous les succès existants au démarrage
    triggerBadgesCheck();

    /* ============ RENDU ============ */

    let _lastDashSyncSig = '';
    function computeDashSyncSig() {
        return [
            currentNiveau(),
            currentFiliere(),
            getOption('dash_xp') || '0',
            getOption('dash_coins') || '30',
            getOption('dash_equippedTheme') || 'default',
            getOption('dash_equippedAvatar') || 'robot',
            getOption('dash_equippedAura') || 'aurore',
            getOption('dash_equippedTitle') || '',
        ].join('|');
    }

    /** Point d'entrée du rendu — reconstruit tout le contenu de #dashboard-app */
    function render() {
        const siteCfg = getSiteConfigSafe();
        const activeTheme = siteCfg.allowClientAppearance === false
            ? (siteCfg.defaultTheme || 'default')
            : (state.equippedTheme || siteCfg.defaultTheme || 'default');
        document.documentElement.style.setProperty('--dash-skin', skinColor(state.equippedAura));
        document.documentElement.setAttribute('data-theme', activeTheme);
        if (document.body) {
            document.body.classList.toggle('bnav-collapsed', Boolean(state.bottomNavHidden));
        }
        _lastDashSyncSig = computeDashSyncSig();
        const footerNote = siteCfg.dashboardFooterNote || 'EDUQUEST — Contenus alignés sur les programmes officiels.';
        dashApp.innerHTML = `
            ${renderHeader()}
            ${renderHud()}
            ${renderTabs()}
            ${state.view === 'dashboard' ? renderDashboard() : ''}
            ${state.view === 'skills' ? renderSkills() : ''}
            ${state.view === 'map' ? renderMap() : ''}
            ${state.view === 'shop' ? renderShop() : ''}
            ${state.view === 'badges' ? renderBadges() : ''}
            <div class="dash-footer-note">${escapeHtml(footerNote)}</div>
        `;
        if (state.quiz) renderQuizModal();
    }

    function renderHeader() {
        const user = DB.getCurrentUser();
        const greeting = user
            ? `<span class="dash-user-greeting" title="${escapeHtml(user.username)}"><span class="dash-user-greeting-text">Salut, ${escapeHtml(user.username)}</span> ${eqIcon('wave', 15, 'gold')}</span>`
            : '';

        // --- Sélecteur de classe (6ème → Terminale + BTS) ---
        const niveaux = (window.AdminStore && typeof AdminStore.getNiveauxScolaires === 'function')
            ? AdminStore.getNiveauxScolaires()
            : [
                { id: '6eme', label: '6ème' },
                { id: '5eme', label: '5ème' },
                { id: '4eme', label: '4ème' },
                { id: '3eme', label: '3ème' },
                { id: '2nde', label: '2nde' },
                { id: '1ere', label: '1ère' },
                { id: 'terminale', label: 'Terminale' },
                { id: 'bts1', label: 'BTS 1ère année' },
                { id: 'bts2', label: 'BTS 2ème année' },
            ];
        const curNiv = currentNiveau();
        const optionsHtml = niveaux.map(n => {
            const label = n.label || n.name || n.id;
            const isSelected = n.id === curNiv;
            return `<option value="${escapeHtml(n.id)}"${isSelected ? ' selected' : ''}>🎓 ${escapeHtml(label)}</option>`;
        }).join('');

        // --- Sélecteur de filière (Lycée & BTS : Générale, NSI, STMG, STI2D, CIEL, ST2S) ---
        const showFiliere = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
            ? AdminStore.isFiliereApplicable(curNiv)
            : ['2nde', '1ere', 'terminale', 'bts1', 'bts2'].includes(curNiv);
        let filiereSelectHtml = '';
        if (showFiliere) {
            const filieres = (typeof AdminStore !== 'undefined' && typeof AdminStore.getFilieresForNiveau === 'function')
                ? AdminStore.getFilieresForNiveau(curNiv)
                : (typeof AdminStore !== 'undefined' && typeof AdminStore.getActiveFilieres === 'function'
                    ? AdminStore.getActiveFilieres()
                    : [{ id: 'generale', label: 'Voie Générale', icon: '📚' }]);
            const curFil = currentFiliere(curNiv);
            const filOpts = filieres.map(f => {
                const selected = f.id === curFil ? ' selected' : '';
                return `<option value="${escapeHtml(f.id)}"${selected}>${escapeHtml(f.icon || '🧭')} ${escapeHtml(f.shortLabel || f.label)}</option>`;
            }).join('');
            filiereSelectHtml = `
                <select class="dash-grade-select dash-filiere-select" id="dashFiliereSelect" ${state.quiz ? 'disabled title="Changement de filière verrouillé pendant un exercice"' : ''} data-on-change="window._dashChangeFiliere(this.value)" aria-label="Choisir sa filière">
                    ${filOpts}
                </select>`;
        }

        const siteCfg = getSiteConfigSafe();
        const hideControlsDuringQuiz = Boolean(state.quiz && siteCfg.hideGradeDuringQuiz !== false);
        const lockGradeByAdmin = Boolean(siteCfg.allowClassSwitch === false && !isStaffSessionSafe());
        const gradeDisabledAttr = (state.quiz || lockGradeByAdmin)
            ? `disabled title="${lockGradeByAdmin ? 'Changement de classe verrouillé par votre établissement' : 'Changement de classe verrouillé pendant un exercice'}"`
            : '';
        const brandTitle = (typeof siteCfg.title === 'string' && siteCfg.title.trim()) ? siteCfg.title.trim() : 'EDUQUEST';
        const brandHtml = brandTitle.toUpperCase() === 'EDUQUEST'
            ? '<b>EDU</b><span>QUEST</span>'
            : `<b>${escapeHtml(brandTitle)}</b>`;

        const canJoinClassDash = Boolean(
            user &&
            siteCfg.allowClassJoin !== false &&
            window.EduSync &&
            typeof window.EduSync.postApi === 'function' &&
            window.EDUQUEST_SERVER &&
            window.EDUQUEST_SERVER.dbMode === 'sql'
        );
        const joinClassBtnHtml = canJoinClassDash
            ? `<button type="button" class="dash-hud-bilan-btn" id="dashJoinClassBtn" data-on-click="window._dashJoinClassByCode()" title="Rejoindre une classe avec le code donné par ton enseignant">${eqIcon('school', 13, 'gold')} Code classe</button>`
            : '';

        return `<header class="dash-header">
            <div class="dash-header-left">
                <div class="dash-brand" title="${escapeHtml(brandTitle)}">${brandHtml}</div>
                <div class="dash-header-controls" ${hideControlsDuringQuiz ? 'style="display:none;"' : ''}>
                    <select class="dash-grade-select" id="dashGradeSelect" ${gradeDisabledAttr} data-on-change="window._dashChangeNiveau(this.value)" aria-label="Choisir sa classe">
                        ${optionsHtml}
                    </select>
                    ${lockGradeByAdmin ? filiereSelectHtml.replace('<select ', '<select disabled title="Changement de filière verrouillé par votre établissement" ') : filiereSelectHtml}
                    ${joinClassBtnHtml}
                </div>
            </div>
            ${greeting}
        </header>`;
    }

    function renderHud() {
        const xpNeed = getXpPerLevelSafe();
        const curXpLvl = xpInLevel();
        const pct = Math.min(100, Math.round((curXpLvl / xpNeed) * 100));
        const equippedTitleObj = state.equippedTitle ? getShopCatalog().find(x => x.id === state.equippedTitle) : null;
        const titleColor = equippedTitleObj ? safeHexColor(equippedTitleObj.color, '#ffd166') : '#ffd166';
        const titleIconName = (equippedTitleObj && typeof window !== 'undefined' && window.EduIcons)
            ? window.EduIcons.iconFromLabel(equippedTitleObj.name, 'tag')
            : 'tag';
        const cleanEquippedTitle = equippedTitleObj ? eqStripEmoji(equippedTitleObj.name) : '';
        const titleBadge = equippedTitleObj
            ? `<span class="dash-hud-title-badge" style="--title-color:${titleColor};" title="${escapeHtml(cleanEquippedTitle)}">${eqIcon(titleIconName, 12)} <span class="dash-hud-title-text">${escapeHtml(cleanEquippedTitle)}</span></span>`
            : '';

        const streakData = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0 };
        const statsPillsHtml = renderStreakAndComboPillsHtml(streakData);

        const hudAvatarImg = skinImage(state.equippedAvatar);
        return `<div class="dash-hud">
            <div class="dash-avatar" style="--dash-skin:${safeHexColor(skinColor(state.equippedAura), '#4fd8c4')}">${hudAvatarImg ? `<img src="${escapeHtml(hudAvatarImg)}" alt="Avatar" decoding="async">` : `N${level()}`}</div>
            <div class="dash-hud-mid">
                <div class="dash-hud-level">
                    <span>Niveau ${level()} <span class="mono">· ${curXpLvl}/${xpNeed} XP</span></span>
                    ${titleBadge}
                    <button type="button" class="dash-hud-bilan-btn ${state.view === 'skills' ? 'active' : ''}" data-on-click="window._dashGoSkills()" title="Voir la synthèse complète de ton niveau et de tes compétences">${eqIcon('chart', 12, 'cyan')} Bilan</button>
                </div>
                <div class="dash-xp-track"><div class="dash-xp-fill" style="width:${pct}%"></div></div>
            </div>
            <div class="dash-hud-right">
                ${statsPillsHtml}
                <div class="dash-coins" title="Pièces d'or disponibles en boutique">${eqIcon('coin', 15, 'gold')}<span>${state.coins}</span></div>
            </div>
        </div>`;
    }

    function isBadgeForCurrentTrack(badge, curNiv, curFil) {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.isBadgeRelevantFor === 'function') {
            return AdminStore.isBadgeRelevantFor(badge, curNiv, curFil);
        }
        return true;
    }

    function renderTabs() {
        const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : {};
        const showShop = siteCfg.enableShop !== false;
        const showBadges = siteCfg.enableBadges !== false;

        const curNiv = currentNiveau();
        const curFil = currentFiliere();
        const allCatalog = getBadgesCatalog();
        const myCatalog = allCatalog.filter(b => isBadgeForCurrentTrack(b, curNiv, curFil));
        const unlockedIds = (typeof DB !== 'undefined' && DB.getBadges) ? DB.getBadges() : state.badges;
        const myUnlockedCount = myCatalog.filter(b => unlockedIds.includes(b.id)).length;
        const navHidden = Boolean(state.bottomNavHidden);
        return `
        <!-- Onglets bureau classiques -->
        <nav class="dash-tabs" aria-label="Navigation principale">
            <button type="button" class="dash-tab ${state.view === 'dashboard' || state.view === 'map' ? 'active' : ''}" data-on-click="window._dashGoDashboard()">${eqIcon('island', 16, 'gold')} Matières</button>
            <button type="button" class="dash-tab ${state.view === 'skills' ? 'active' : ''}" data-on-click="window._dashGoSkills()">${eqIcon('chart', 16, 'cyan')} Bilan &amp; Compétences</button>
            ${showShop ? `<button type="button" class="dash-tab ${state.view === 'shop' ? 'active' : ''}" data-on-click="window._dashGoShop()">${eqIcon('shop', 16, 'gold')} Boutique</button>` : ''}
            ${showBadges ? `<button type="button" class="dash-tab ${state.view === 'badges' ? 'active' : ''}" data-on-click="window._dashGoBadges()">${eqIcon('trophy', 16, 'gold')} Succès (${myUnlockedCount}/${myCatalog.length})</button>` : ''}
        </nav>

        <!-- Barre de navigation inférieure ergonomique et repliable pour mobile -->
        <nav class="dash-bottom-nav ${navHidden ? 'is-collapsed' : ''}" aria-label="Navigation mobile" ${navHidden ? 'aria-hidden="true" inert' : ''}>
            <button type="button" class="dash-bnav-item ${state.view === 'dashboard' || state.view === 'map' ? 'active' : ''}" data-on-click="window._dashGoDashboard()" aria-label="Matières">
                <span class="dash-bnav-icon">${eqIcon('island', 20)}</span>
                <span class="dash-bnav-label">Matières</span>
            </button>
            <button type="button" class="dash-bnav-item ${state.view === 'skills' ? 'active' : ''}" data-on-click="window._dashGoSkills()" aria-label="Bilan et compétences">
                <span class="dash-bnav-icon">${eqIcon('chart', 20)}</span>
                <span class="dash-bnav-label">Bilan</span>
            </button>
            ${showShop ? `<button type="button" class="dash-bnav-item ${state.view === 'shop' ? 'active' : ''}" data-on-click="window._dashGoShop()" aria-label="Boutique">
                <span class="dash-bnav-icon">${eqIcon('shop', 20)}</span>
                <span class="dash-bnav-label">Boutique</span>
            </button>` : ''}
            ${showBadges ? `<button type="button" class="dash-bnav-item ${state.view === 'badges' ? 'active' : ''}" data-on-click="window._dashGoBadges()" aria-label="Succès">
                <span class="dash-bnav-icon">
                    ${eqIcon('trophy', 20)}
                    <span class="dash-bnav-badge">${myUnlockedCount}</span>
                </span>
                <span class="dash-bnav-label">Succès</span>
            </button>` : ''}
            <button type="button" class="dash-bnav-item" data-on-click="window._openOptionsModal && window._openOptionsModal()" aria-label="Options">
                <span class="dash-bnav-icon">${eqIcon('settings', 20)}</span>
                <span class="dash-bnav-label">Options</span>
            </button>
            <a class="dash-bnav-item" href="index.php" aria-label="Accueil">
                <span class="dash-bnav-icon">${eqIcon('home', 20)}</span>
                <span class="dash-bnav-label">Accueil</span>
            </a>
            <button type="button" class="dash-bnav-item dash-bnav-close-btn" data-on-click="window._dashToggleBottomNav(true)" aria-label="Fermer le bandeau du bas" title="Fermer la barre du bas">
                <span class="dash-bnav-icon">${eqIcon('close', 18)}</span>
                <span class="dash-bnav-label">Fermer</span>
            </button>
        </nav>
        ${navHidden ? `<button type="button" class="dash-bnav-reopen-btn" data-on-click="window._dashToggleBottomNav(false)" aria-label="Afficher le menu du bas">${eqIcon('menu', 16, 'gold')} Menu</button>` : ''}`;
    }

    /** Construit la synthèse complète du niveau et des compétences à partir des stats réelles. */
    function buildSkillsSnapshot() {
        const curNiv = currentNiveau();
        const curFil = currentFiliere();
        const nivLabel = (typeof AdminStore !== 'undefined' && typeof AdminStore.levelLabel === 'function')
            ? AdminStore.levelLabel(curNiv) : curNiv;
        const isFilUsed = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
            ? AdminStore.isFiliereApplicable(curNiv) : false;
        const filObj = (isFilUsed && typeof AdminStore !== 'undefined' && typeof AdminStore.getFiliere === 'function')
            ? AdminStore.getFiliere(curFil) : null;
        const trackLabel = filObj ? `${nivLabel} · ${filObj.shortLabel || filObj.label}` : nivLabel;

        const adaptiveMap = (typeof DB !== 'undefined' && typeof DB.getAdaptiveState === 'function')
            ? (DB.getAdaptiveState() || {})
            : {};
        const normNiv = (typeof QuestionBank !== 'undefined' && typeof QuestionBank.normalizeNiveau === 'function')
            ? QuestionBank.normalizeNiveau(curNiv)
            : String(curNiv || '6eme').toLowerCase();

        const subjectsInput = DASH_SUBJECTS.map(s => {
            const progObj = (typeof DB !== 'undefined' && typeof DB.getProgressSync === 'function')
                ? DB.getProgressSync(s.name, curNiv)
                : null;
            const parsed = (typeof SkillsSummary !== 'undefined' && typeof SkillsSummary.parseProgressLevels === 'function')
                ? SkillsSummary.parseProgressLevels(progObj, state.progress[s.id] || 0)
                : { completedLevels: state.progress[s.id] || 0, starsEarned: 0, threeStarLevels: 0, twoStarLevels: 0, oneStarLevels: 0 };

            const bucketKey = `${String(s.id || '').toLowerCase()}::${normNiv}`;
            const bucket = adaptiveMap[bucketKey] || null;
            const tierInfo = (typeof AdaptiveEngine !== 'undefined' && typeof AdaptiveEngine.getTierInfo === 'function')
                ? AdaptiveEngine.getTierInfo(s.id, curNiv)
                : null;

            return {
                id: s.id,
                name: s.name,
                icon: s.icon || '',
                islandSrc: getSubjectIslandSrc(s) || '',
                isSpecialty: Boolean(s._isSpecialty),
                totalLevels: Array.isArray(s.lessons) ? s.lessons.length : 0,
                completedLevels: parsed.completedLevels,
                starsEarned: parsed.starsEarned,
                threeStarLevels: parsed.threeStarLevels,
                adaptive: {
                    tier: (tierInfo && tierInfo.id) || (bucket && bucket.tier) || 'standard',
                    recentResults: (bucket && Array.isArray(bucket.recentResults)) ? bucket.recentResults : [],
                },
            };
        });

        const streakData = (typeof DB !== 'undefined' && typeof DB.getStreakData === 'function')
            ? DB.getStreakData() : { count: 0, best: 0, combo: 0, maxCombo: 0 };
        const allBadges = getBadgesCatalog();
        const myBadges = allBadges.filter(b => isBadgeForCurrentTrack(b, curNiv, curFil));
        const unlockedIds = (typeof DB !== 'undefined' && typeof DB.getBadges === 'function') ? DB.getBadges() : state.badges;
        const unlockedSet = new Set(unlockedIds);
        const unlockedInTrack = myBadges.filter(b => unlockedSet.has(b.id)).length;

        const qData = (typeof DailyQuests !== 'undefined' && typeof DailyQuests.get === 'function') ? DailyQuests.get() : null;
        const qList = (qData && Array.isArray(qData.quests)) ? qData.quests : [];
        const questsClaimed = qList.filter(q => q && q.claimed).length;

        const totalScore = parseInt(getOption('dash_total_score') || '0', 10) || 0;
        const summary = (typeof SkillsSummary !== 'undefined' && typeof SkillsSummary.compute === 'function')
            ? SkillsSummary.compute({
                xp: state.xp,
                coins: state.coins,
                totalScore,
                subjects: subjectsInput,
                streak: streakData,
                badges: {
                    unlockedInTrack,
                    totalInTrack: myBadges.length,
                    unlockedGlobal: unlockedIds.length,
                    totalGlobal: allBadges.length,
                },
                quests: {
                    claimed: questsClaimed,
                    total: qList.length,
                },
            })
            : null;

        return { summary, trackLabel, nivLabel, filObj, isFilUsed };
    }

    /** Vue "Bilan & Compétences" : synthèse du niveau, radar des 5 piliers, forces, axes de progrès et matrice par matière. */
    function renderSkills() {
        const { summary, trackLabel, filObj, isFilUsed } = buildSkillsSnapshot();
        if (!summary) {
            return `<section class="dash-section"><div class="dash-badges-empty">Synthèse de compétences momentanément indisponible.</div></section>`;
        }

        const { levelInfo, globalMasteryPct, pillars, totals, strengths, toConsolidate, nextAction, subjectSkills } = summary;
        const rank = levelInfo.rank;
        const rankColor = safeHexColor(rank.color, '#ffd166');
        const filter = state.skillsFilter || 'all';
        const hasSpecialties = isFilUsed && subjectSkills.some(s => s.isSpecialty);

        const filteredSubjects = subjectSkills.filter(s => {
            if (filter === 'specialty') return s.isSpecialty;
            if (filter === 'consolidate') return s.status.id === 'consolidate' || s.status.id === 'unstarted';
            if (filter === 'mastered') return s.status.id === 'mastered' || s.status.id === 'expert';
            return true;
        });

        const radarSvg = (typeof SkillsSummary !== 'undefined' && typeof SkillsSummary.renderRadarSvg === 'function')
            ? SkillsSummary.renderRadarSvg(pillars) : '';

        const pillarBarsHtml = pillars.map(p => `
            <div class="dash-skills-pillar-row">
                <div class="dash-skills-pillar-top">
                    <span class="dash-skills-pillar-name">${escapeHtml(p.label)}</span>
                    <span class="dash-skills-pillar-detail">${escapeHtml(p.detail)}</span>
                    <span class="dash-skills-pillar-val mono" style="color:${safeHexColor(p.color, '#ffd166')}">${p.score}%</span>
                </div>
                <div class="dash-skills-bar-track">
                    <div class="dash-skills-bar-fill" style="width:${p.score}%; background:${safeHexColor(p.color, '#ffd166')};"></div>
                </div>
            </div>
        `).join('');

        const strengthsHtml = strengths.length > 0
            ? strengths.map(s => `
                <button type="button" class="dash-skills-mini-item is-strength" data-subject-id="${escapeHtml(s.id)}" data-on-click="window._dashOpenMap(this.dataset.subjectId)">
                    <div class="dash-skills-mini-main">
                        <span class="dash-skills-mini-name" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
                        <span class="dash-skills-mini-sub">${s.completedLevels} niveau${s.completedLevels > 1 ? 'x' : ''} · ${s.avgStars}/3 ★ · ${escapeHtml(s.tier.label)}</span>
                    </div>
                    <span class="dash-skills-pill is-emerald mono">${s.masteryScore}%</span>
                </button>`).join('')
            : `<div class="dash-skills-empty-hint">Complète quelques niveaux avec 2★ ou 3★ pour faire apparaître tes matières phares ici.</div>`;

        const consolidateHtml = toConsolidate.length > 0
            ? toConsolidate.map(s => `
                <div class="dash-skills-mini-item is-focus">
                    <div class="dash-skills-mini-main">
                        <span class="dash-skills-mini-name" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
                        <span class="dash-skills-mini-sub">${escapeHtml(s.reason)}</span>
                    </div>
                    <button type="button" class="dash-skills-action-btn" data-subject-id="${escapeHtml(s.id)}" data-on-click="window._dashOpenMap(this.dataset.subjectId)">S’entraîner</button>
                </div>`).join('')
            : `<div class="dash-skills-empty-hint">Bravo ! Aucune matière en difficulté détectée sur ton programme actuel.</div>`;

        const subjectRowsHtml = filteredSubjects.map(s => {
            const thumb = s.islandSrc
                ? `<img src="${escapeHtml(s.islandSrc)}" alt="" class="dash-skills-subj-img" loading="lazy" decoding="async">`
                : `<span class="dash-skills-subj-emoji">${eqEmoji(s.icon || 'book', 20, 'gold')}</span>`;
            const specTag = s.isSpecialty
                ? `<span class="dash-skills-spec-tag">${eqIcon('starFilled', 10, 'gold')} Spé</span>`
                : '';
            const accuracyTxt = s.recentAccuracyPct !== null ? ` · Précision ${s.recentAccuracyPct}%` : '';
            const starsTxt = s.completedLevels > 0 ? `${s.avgStars}/3 ★` : 'Pas encore commencé';
            return `
                <button type="button" class="dash-skills-subject-row" data-subject-id="${escapeHtml(s.id)}" data-on-click="window._dashOpenMap(this.dataset.subjectId)">
                    <div class="dash-skills-subj-left">
                        <div class="dash-skills-subj-thumb">${thumb}</div>
                        <div class="dash-skills-subj-info">
                            <div class="dash-skills-subj-title-line">
                                <span class="dash-skills-subj-name" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
                                ${specTag}
                            </div>
                            <div class="dash-skills-subj-meta">
                                <span>${s.completedLevels}/${s.totalLevels} niveaux</span>
                                <span>· ${starsTxt}${accuracyTxt}</span>
                            </div>
                        </div>
                    </div>
                    <div class="dash-skills-subj-right">
                        <div class="dash-skills-subj-badges">
                            <span class="dash-skills-pill is-${escapeHtml(s.status.tone)}">${escapeHtml(s.status.label)}</span>
                            ${s.completedLevels > 0 ? `<span class="dash-skills-tier-tag is-${escapeHtml(s.tier.tone)}">${escapeHtml(s.tier.label)}</span>` : ''}
                        </div>
                        <div class="dash-skills-subj-meter">
                            <div class="dash-skills-bar-track"><div class="dash-skills-bar-fill is-${escapeHtml(s.status.tone)}" style="width:${s.masteryScore}%;"></div></div>
                            <span class="dash-skills-subj-pct mono">${s.masteryScore}%</span>
                        </div>
                    </div>
                </button>`;
        }).join('');

        const trackIconSvg = filObj ? eqEmoji(filObj.icon || 'compass', 14, 'cyan') : eqIcon('gradCap', 14, 'gold');

        return `<section class="dash-section dash-skills-section">
            <div class="dash-skills-head">
                <div>
                    <div class="dash-eyebrow">Synthèse de compétences · ${trackIconSvg} ${escapeHtml(trackLabel)}</div>
                    <h2 class="dash-section-title">Ton niveau et ton bilan détaillé</h2>
                </div>
                <button type="button" class="dash-badge-filter-btn" data-on-click="window._dashCopySkillsReport()" title="Copier un résumé texte de ta progression">
                    ${eqIcon('clipboard', 15, 'gold')} Copier le bilan
                </button>
            </div>

            <div class="dash-skills-hero">
                <article class="dash-skills-card dash-skills-rank-card" style="--rank-color:${rankColor};">
                    <div class="dash-skills-rank-top">
                        <div class="dash-skills-rank-emblem">${eqIcon(rank.icon || 'compass', 28)}</div>
                        <div class="dash-skills-rank-headings">
                            <div class="dash-skills-rank-eyebrow">Rang actuel (${rank.index + 1}/${rank.totalRanks})</div>
                            <h3 class="dash-skills-rank-title" title="${escapeHtml(rank.title)}">${escapeHtml(rank.title)}</h3>
                            <p class="dash-skills-rank-desc">${escapeHtml(rank.desc)}</p>
                        </div>
                    </div>

                    <div class="dash-skills-level-box">
                        <div class="dash-skills-level-row">
                            <span class="dash-skills-level-num">Niveau ${levelInfo.level}</span>
                            <span class="mono">${levelInfo.xp} XP · encore ${levelInfo.xpToNext} XP pour Niv. ${levelInfo.level + 1}</span>
                        </div>
                        <div class="dash-skills-bar-track is-lg">
                            <div class="dash-skills-bar-fill" style="width:${levelInfo.xpInLevel}%; background:linear-gradient(90deg, var(--c-green-light), var(--c-gold));"></div>
                        </div>
                    </div>

                    <div class="dash-skills-level-box">
                        <div class="dash-skills-level-row">
                            <span>Indice de maîtrise globale</span>
                            <span class="mono" style="color:${rankColor}; font-weight:800;">${globalMasteryPct} %</span>
                        </div>
                        <div class="dash-skills-bar-track is-lg">
                            <div class="dash-skills-bar-fill" style="width:${globalMasteryPct}%; background:${rankColor};"></div>
                        </div>
                        <div class="dash-skills-next-rank">${escapeHtml(rank.nextHint)}</div>
                    </div>

                    <div class="dash-skills-coach">
                        ${eqIcon('bulb', 16, 'gold')}
                        <span>${escapeHtml(nextAction)}</span>
                    </div>
                </article>

                <article class="dash-skills-card dash-skills-radar-card">
                    <div class="dash-skills-card-title">${eqIcon('target', 16, 'cyan')} Profil des 5 compétences clés</div>
                    <div class="dash-skills-radar-layout">
                        <div class="dash-skills-radar-wrap">${radarSvg}</div>
                        <div class="dash-skills-pillars">${pillarBarsHtml}</div>
                    </div>
                </article>
            </div>

            <div class="dash-skills-kpis">
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('check', 14, 'emerald')} Réussite</div>
                    <div class="dash-skills-kpi-val mono">${totals.overallAccuracyPct !== null ? `${totals.overallAccuracyPct}%` : '—'}</div>
                    <div class="dash-skills-kpi-sub">${totals.accuracySource === 'adaptive' ? `Sur ${totals.adaptiveAnswersTotal} réponses récentes` : (totals.totalCompleted > 0 ? 'Estimée via les étoiles' : 'Joue un quiz pour mesurer')}</div>
                </div>
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('starFilled', 14, 'gold')} Qualité (étoiles)</div>
                    <div class="dash-skills-kpi-val mono">${totals.totalCompleted > 0 ? `${totals.avgStars}/3` : '—'}</div>
                    <div class="dash-skills-kpi-sub">${totals.threeStarCount} parfait${totals.threeStarCount > 1 ? 's' : ''} (3★) · ${totals.totalStars} ★</div>
                </div>
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('island', 14, 'cyan')} Avancement</div>
                    <div class="dash-skills-kpi-val mono">${totals.totalCompleted}</div>
                    <div class="dash-skills-kpi-sub">${totals.startedSubjects}/${totals.totalSubjects} matières explorées</div>
                </div>
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('flame', 14, 'fire')} Série &amp; Combo</div>
                    <div class="dash-skills-kpi-val mono">${totals.streakBest}</div>
                    <div class="dash-skills-kpi-sub">En cours : ${totals.streakCount} · Combo max x${totals.maxCombo}</div>
                </div>
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('trophy', 14, 'gold')} Succès filière</div>
                    <div class="dash-skills-kpi-val mono">${totals.badgesUnlockedInTrack}/${totals.badgesTotalInTrack}</div>
                    <div class="dash-skills-kpi-sub">${totals.badgesUnlockedGlobal}/${totals.badgesTotalGlobal} au total</div>
                </div>
                <div class="dash-skills-kpi">
                    <div class="dash-skills-kpi-label">${eqIcon('sparkle', 14, 'violet')} Score cumulé</div>
                    <div class="dash-skills-kpi-val mono">${levelInfo.totalScore}</div>
                    <div class="dash-skills-kpi-sub">${levelInfo.coins} pièces · ${totals.masteredSubjects} maîtrisée${totals.masteredSubjects > 1 ? 's' : ''}</div>
                </div>
            </div>

            <div class="dash-skills-insights">
                <article class="dash-skills-card">
                    <div class="dash-skills-card-title">${eqIcon('medal', 16, 'emerald')} Tes points forts</div>
                    <div class="dash-skills-mini-list">${strengthsHtml}</div>
                </article>
                <article class="dash-skills-card">
                    <div class="dash-skills-card-title">${eqIcon('trendUp', 16, 'gold')} Axes de progrès prioritaires</div>
                    <div class="dash-skills-mini-list">${consolidateHtml}</div>
                </article>
            </div>

            <article class="dash-skills-card dash-skills-matrix">
                <div class="dash-skills-matrix-head">
                    <div class="dash-skills-card-title">${eqIcon('bookOpen', 16, 'gold')} Détail par matière (${filteredSubjects.length}/${subjectSkills.length})</div>
                    <div class="dash-subject-filters" role="tablist" aria-label="Filtrer les compétences par matière">
                        <button type="button" class="dash-filter-chip ${filter === 'all' ? 'active' : ''}" data-on-click="window._dashSetSkillsFilter('all')">Toutes (${subjectSkills.length})</button>
                        ${hasSpecialties ? `<button type="button" class="dash-filter-chip ${filter === 'specialty' ? 'active' : ''}" data-on-click="window._dashSetSkillsFilter('specialty')">${eqIcon('starFilled', 11, 'gold')} Spécialités</button>` : ''}
                        <button type="button" class="dash-filter-chip ${filter === 'consolidate' ? 'active' : ''}" data-on-click="window._dashSetSkillsFilter('consolidate')">À travailler</button>
                        <button type="button" class="dash-filter-chip ${filter === 'mastered' ? 'active' : ''}" data-on-click="window._dashSetSkillsFilter('mastered')">Maîtrisées (${totals.masteredSubjects})</button>
                    </div>
                </div>
                <div class="dash-skills-subject-list">
                    ${subjectRowsHtml || '<div class="dash-skills-empty-hint">Aucune matière ne correspond à ce filtre pour le moment.</div>'}
                </div>
            </article>
        </section>`;
    }

    /** Vue "Succès" : filtrée par filière/classe par défaut, avec bouton « Tout voir » et tri complet. */
    function renderBadges() {
        const unlockedIds = (typeof DB !== 'undefined' && DB.getBadges) ? DB.getBadges() : state.badges;
        state.badges = unlockedIds;
        const unlockedSet = new Set(unlockedIds);
        const catalog = getBadgesCatalog();
        const curNiv = currentNiveau();
        const curFil = currentFiliere();
        const isFilUsed = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
            ? AdminStore.isFiliereApplicable(curNiv)
            : ['2nde', '1ere', 'terminale', 'bts1', 'bts2'].includes(curNiv);
        const nivLabel = (typeof AdminStore !== 'undefined' && typeof AdminStore.levelLabel === 'function')
            ? AdminStore.levelLabel(curNiv)
            : curNiv;
        const filObj = (isFilUsed && typeof AdminStore !== 'undefined' && typeof AdminStore.getFiliere === 'function')
            ? AdminStore.getFiliere(curFil)
            : null;
        const trackLabel = filObj
            ? `${filObj.icon || '🧭'} ${filObj.shortLabel || filObj.label}`
            : `🏫 ${nivLabel}`;

        let myTrackCount = 0;
        let myUnlockedCount = 0;
        let globalUnlockedCount = 0;
        const filiereCounts = Object.create(null);
        const enriched = catalog.map(b => {
            const allowedFil = Array.isArray(b.allowedFilieres) && b.allowedFilieres.length ? b.allowedFilieres : ['all'];
            const band = b.band || 'all';
            const unlocked = unlockedSet.has(b.id);
            const mine = isBadgeForCurrentTrack(b, curNiv, curFil);
            const specific = !allowedFil.includes('all') || (band && band !== 'all');
            if (unlocked) globalUnlockedCount++;
            if (mine) {
                myTrackCount++;
                if (unlocked) myUnlockedCount++;
            }
            if (band !== 'college' && !allowedFil.includes('all')) {
                for (let i = 0; i < allowedFil.length; i++) {
                    const fid = allowedFil[i];
                    filiereCounts[fid] = (filiereCounts[fid] || 0) + 1;
                }
            }
            return { badge: b, allowedFil, band, unlocked, mine, specific, scopeLbl: '' };
        });

        const showAll = Boolean(state.badgeShowAll);
        const filFilter = state.badgeFiliereFilter || (showAll ? 'all' : 'mine');
        const statusFilter = state.badgeStatusFilter || 'all';
        const sortMode = state.badgeSort || 'relevance';

        // 1. Filtrage par filière / portée & 2. Filtrage par statut
        let list = enriched.filter(item => {
            if (statusFilter === 'unlocked' && !item.unlocked) return false;
            if (statusFilter === 'locked' && item.unlocked) return false;
            if (filFilter === 'mine') return item.mine;
            if (filFilter === 'all') return true;
            if (filFilter === 'universal') return item.band === 'all' && item.allowedFil.includes('all');
            if (filFilter === 'college') return item.band === 'college';
            return item.band !== 'college' && item.allowedFil.includes(filFilter) && !item.allowedFil.includes('all');
        });

        // 3. Précalcul du libellé de portée + Tri configurable
        const hasScopeFn = typeof AdminStore !== 'undefined' && typeof AdminStore.getBadgeScopeLabel === 'function';
        for (let i = 0; i < list.length; i++) {
            list[i].scopeLbl = hasScopeFn ? AdminStore.getBadgeScopeLabel(list[i].badge) : '🌐 Tous';
        }

        list.sort((a, b) => {
            const aUn = a.unlocked ? 1 : 0;
            const bUn = b.unlocked ? 1 : 0;
            if (sortMode === 'unlocked_first') {
                if (bUn !== aUn) return bUn - aUn;
                return String(a.badge.name || '').localeCompare(String(b.badge.name || ''), 'fr');
            }
            if (sortMode === 'locked_first') {
                if (aUn !== bUn) return aUn - bUn;
                return String(a.badge.name || '').localeCompare(String(b.badge.name || ''), 'fr');
            }
            if (sortMode === 'filiere') {
                const cmp = a.scopeLbl.localeCompare(b.scopeLbl, 'fr');
                return cmp !== 0 ? cmp : String(a.badge.name || '').localeCompare(String(b.badge.name || ''), 'fr');
            }
            if (sortMode === 'alpha') {
                return String(a.badge.name || '').localeCompare(String(b.badge.name || ''), 'fr');
            }
            // 'relevance' : succès dédiés à ma filière d'abord, puis débloqués, puis universels
            const aMine = a.mine ? 1 : 0;
            const bMine = b.mine ? 1 : 0;
            if (bMine !== aMine) return bMine - aMine;
            const aSpec = (aMine && a.specific) ? 1 : 0;
            const bSpec = (bMine && b.specific) ? 1 : 0;
            if (bSpec !== aSpec) return bSpec - aSpec;
            if (bUn !== aUn) return bUn - aUn;
            return 0;
        });

        const allFilieres = (typeof AdminStore !== 'undefined' && typeof AdminStore.getFilieres === 'function')
            ? AdminStore.getFilieres()
            : [];

        const filiereOptionsHtml = [
            `<option value="mine"${filFilter === 'mine' ? ' selected' : ''}>🎯 Ma filière (${escapeHtml(trackLabel)} · ${myTrackCount})</option>`,
            `<option value="all"${filFilter === 'all' ? ' selected' : ''}>👁️ Toutes les filières (${catalog.length})</option>`,
            `<option value="universal"${filFilter === 'universal' ? ' selected' : ''}>🌐 Succès universels uniquement</option>`,
            `<option value="college"${filFilter === 'college' ? ' selected' : ''}>🏫 Collège uniquement</option>`,
            ...allFilieres.map(f => {
                const cnt = filiereCounts[f.id] || 0;
                return `<option value="${escapeHtml(f.id)}"${filFilter === f.id ? ' selected' : ''}>${escapeHtml(f.icon || '🧭')} Spé ${escapeHtml(f.shortLabel || f.label)} (${cnt})</option>`;
            }),
        ].join('');

        const cards = list.map(item => {
            const { badge, unlocked, mine, specific, scopeLbl } = item;
            const isGlobalScope = !specific;
            const scopeIconName = (typeof window !== 'undefined' && window.EduIcons)
                ? window.EduIcons.iconFromLabel(scopeLbl, isGlobalScope ? 'globe' : 'compass')
                : 'globe';
            return `<article class="dash-badge-card ${unlocked ? 'is-unlocked' : 'locked'} ${!mine ? 'is-other-filiere' : ''}">
                <div class="dash-badge-top">
                    <div class="dash-badge-icon">${unlocked ? eqEmoji(badge.icon, 28, 'gold') : eqIcon('lock', 24, 'muted')}</div>
                    <div class="dash-badge-meta">
                        <span class="dash-badge-scope-pill ${isGlobalScope ? 'is-global' : ''}">${eqIcon(scopeIconName, 12)} <span>${escapeHtml(eqStripEmoji(scopeLbl))}</span></span>
                        <h3 class="dash-badge-title" title="${escapeHtml(badge.name)}">${escapeHtml(badge.name)}</h3>
                    </div>
                </div>
                <p class="dash-badge-desc">${escapeHtml(badge.desc)}</p>
                <div class="dash-badge-footer">
                    <span class="dash-badge-status ${unlocked ? 'is-unlocked' : 'is-locked'}">
                        ${unlocked ? `${eqIcon('check', 13, 'emerald')} <span>DÉBLOQUÉ</span>` : `${eqIcon('lock', 13, 'muted')} <span>VERROUILLÉ</span>`}
                    </span>
                </div>
            </article>`;
        }).join('');

        const hiddenCount = Math.max(0, catalog.length - myTrackCount);
        const trackIconSvg = filObj ? eqEmoji(filObj.icon || 'compass', 14, 'cyan') : eqIcon('school', 14, 'gold');
        const trackTextClean = filObj ? (filObj.shortLabel || filObj.label) : nivLabel;
        const progressTotal = filFilter === 'all' ? catalog.length : myTrackCount;
        const progressUnlocked = filFilter === 'all' ? globalUnlockedCount : myUnlockedCount;
        const progressPct = progressTotal > 0 ? Math.min(100, Math.round((progressUnlocked / progressTotal) * 100)) : 0;

        return `<section class="dash-section dash-badges-section">
            <div class="dash-badges-head">
                <div class="dash-badges-head-main">
                    <div class="dash-eyebrow">Succès · ${trackIconSvg} ${escapeHtml(trackTextClean)}</div>
                    <h2 class="dash-section-title">Tes accomplissements (${progressUnlocked}/${progressTotal})</h2>
                    <div class="dash-badges-subtitle">
                        ${filFilter === 'mine'
                            ? `Affichage adapté à ton parcours (${hiddenCount} succès d'autres filières masqués).`
                            : `Affichage étendu : ${list.length} succès affichés sur ${catalog.length} au total.`}
                    </div>
                    <div class="dash-badges-progress" aria-label="Progression des succès : ${progressPct}%">
                        <div class="dash-badges-progress-track"><div class="dash-badges-progress-fill" style="width:${progressPct}%"></div></div>
                        <span class="dash-badges-progress-pct">${progressPct}%</span>
                    </div>
                </div>
                <button type="button" class="dash-badge-filter-btn show-all-btn ${filFilter === 'all' ? 'active' : ''}" id="dashBadgesToggleAllBtn" data-on-click="window._dashToggleBadgesShowAll(${filFilter === 'all' ? 'false' : 'true'})">
                    ${filFilter === 'all' ? `${eqIcon('target', 15, 'cyan')} Filtrer sur ma filière (${myTrackCount})` : `${eqIcon('eye', 15, 'gold')} Tout voir (${catalog.length})`}
                </button>
            </div>

            <div class="dash-badges-toolbar">
                <div class="dash-badges-modes" role="tablist" aria-label="Filtrer par statut">
                    <button type="button" class="dash-badge-filter-btn ${statusFilter === 'all' ? 'active' : ''}" data-on-click="window._dashSetBadgeStatusFilter('all')">Tous</button>
                    <button type="button" class="dash-badge-filter-btn ${statusFilter === 'unlocked' ? 'active' : ''}" data-on-click="window._dashSetBadgeStatusFilter('unlocked')">${eqIcon('check', 14, 'emerald')} Débloqués</button>
                    <button type="button" class="dash-badge-filter-btn ${statusFilter === 'locked' ? 'active' : ''}" data-on-click="window._dashSetBadgeStatusFilter('locked')">${eqIcon('lock', 14, 'muted')} À débloquer</button>
                </div>
                <div class="dash-badges-controls">
                    <select class="dash-badge-select" id="dashBadgeFiliereSelect" aria-label="Filtrer les succès par filière" data-on-change="window._dashSetBadgeFiliereFilter(this.value)">
                        ${filiereOptionsHtml}
                    </select>
                    <select class="dash-badge-select" id="dashBadgeSortSelect" aria-label="Trier les succès" data-on-change="window._dashSetBadgeSort(this.value)">
                        <option value="relevance"${sortMode === 'relevance' ? ' selected' : ''}>Tri : Pertinence filière</option>
                        <option value="unlocked_first"${sortMode === 'unlocked_first' ? ' selected' : ''}>Tri : Débloqués d'abord</option>
                        <option value="locked_first"${sortMode === 'locked_first' ? ' selected' : ''}>Tri : À débloquer d'abord</option>
                        <option value="filiere"${sortMode === 'filiere' ? ' selected' : ''}>Tri : Par filière</option>
                        <option value="alpha"${sortMode === 'alpha' ? ' selected' : ''}>Tri : Alphabétique (A→Z)</option>
                    </select>
                </div>
            </div>

            <div class="dash-badges-grid">
                ${cards || `<div class="dash-badges-empty">Aucun succès ne correspond à ce filtre. <br><button type="button" class="dash-badge-filter-btn" style="margin-top:10px;" data-on-click="window._dashToggleBadgesShowAll(true)">${eqIcon('eye', 14, 'gold')} Afficher tous les succès</button></div>`}
            </div>
        </section>`;
    }

    function renderDashboard() {
        const curNiv = currentNiveau();
        const curFil = currentFiliere();
        const nivLabel = (typeof AdminStore !== 'undefined' && AdminStore.levelLabel) ? AdminStore.levelLabel(curNiv) : curNiv;
        const isFilUsed = (typeof AdminStore !== 'undefined' && AdminStore.isFiliereApplicable) ? AdminStore.isFiliereApplicable(curNiv) : false;
        const filObj = (isFilUsed && typeof AdminStore !== 'undefined' && AdminStore.getFiliere) ? AdminStore.getFiliere(curFil) : null;
        const filShort = filObj ? (filObj.shortLabel || filObj.label) : '';

        const specCount = DASH_SUBJECTS.filter(s => s._isSpecialty).length;
        const coreCount = DASH_SUBJECTS.length - specCount;
        const activeFilter = (isFilUsed && specCount > 0) ? (state.subjectFilter || 'all') : 'all';

        const visibleSubjects = DASH_SUBJECTS.filter(s => {
            if (activeFilter === 'specialites') return Boolean(s._isSpecialty);
            if (activeFilter === 'tronc') return !s._isSpecialty;
            return true;
        });

        const cards = visibleSubjects.map(s => {
            let done = 0;
            const data = (typeof DB !== 'undefined' && DB.getProgressSync)
                ? DB.getProgressSync(s.name, curNiv)
                : null;
            if (data && data.levels) {
                for (let key in data.levels) {
                    if (data.levels[key].stars > 0) done++;
                }
            }
            if (done === 0) done = state.progress[s.id] || 0;

            const total = Array.isArray(s.lessons) ? s.lessons.length : 0;
            const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
            const islandSrc = getSubjectIslandSrc(s);
            const iconHtml = islandSrc
                ? `<div class="dash-subject-island-wrap">
                     <img src="${escapeHtml(islandSrc)}" alt="${escapeHtml(s.name)}" class="dash-subject-island" width="120" height="120" loading="lazy" decoding="async">
                   </div>`
                : `<div class="dash-subject-icon">${eqEmoji(s.icon || 'book', 24, 'gold')}</div>`;
            const specBadge = s._isSpecialty
                ? `<span class="dash-subject-badge" title="Matière phare de la filière ${escapeHtml(filShort)}">${eqIcon('starFilled', 11, 'gold')} ${escapeHtml(filShort || 'Spé')}</span>`
                : '';
            const seqList = Array.isArray(s.sequences) ? s.sequences : [];
            const curLesson = (Array.isArray(s.lessons) && s.lessons.length > 0)
                ? s.lessons[Math.min(done, s.lessons.length - 1)]
                : null;
            const seqInfoHtml = (curLesson && curLesson.sequenceTitle)
                ? `<div class="dash-subject-seq" title="Séquence ${curLesson.sequenceIndex}/${seqList.length || curLesson.sequenceIndex} : ${escapeHtml(_seqLabel(curLesson.sequenceTitle))}">Séq. ${curLesson.sequenceIndex}/${seqList.length || curLesson.sequenceIndex} · ${escapeHtml(_seqLabel(curLesson.sequenceTitle))}</div>`
                : '';

            return `<div class="dash-subject-card ${s._isSpecialty ? 'is-specialty' : ''}" data-subject-id="${escapeHtml(s.id)}" data-on-click="window._dashOpenMap(this.dataset.subjectId)" tabindex="0" role="button" aria-label="${escapeHtml(s.name)}" data-on-keydown="EQ.activateKey(event) && window._dashOpenMap(this.dataset.subjectId)">
                ${specBadge}
                <span class="dash-pct mono">${done}/${total}</span>
                ${iconHtml}
                <h3 title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</h3>
                ${seqInfoHtml}
                <div class="dash-progress-track"><div class="dash-progress-fill" style="width:${pct}%"></div></div>
            </div>`;
        }).join('');

        const filterBarHtml = (isFilUsed && specCount > 0) ? `
            <div class="dash-subject-filters" role="tablist" aria-label="Filtrer les matières">
                <button type="button" role="tab" aria-selected="${activeFilter === 'all'}" class="dash-filter-chip ${activeFilter === 'all' ? 'active' : ''}" data-on-click="window._dashSetSubjectFilter('all')">Toutes (${DASH_SUBJECTS.length})</button>
                <button type="button" role="tab" aria-selected="${activeFilter === 'specialites'}" class="dash-filter-chip ${activeFilter === 'specialites' ? 'active' : ''}" data-on-click="window._dashSetSubjectFilter('specialites')">${eqIcon('starFilled', 12, 'gold')} Spécialités ${escapeHtml(filShort)} (${specCount})</button>
                <button type="button" role="tab" aria-selected="${activeFilter === 'tronc'}" class="dash-filter-chip ${activeFilter === 'tronc' ? 'active' : ''}" data-on-click="window._dashSetSubjectFilter('tronc')">Tronc commun (${coreCount})</button>
            </div>` : '';

        const programSummary = filObj
            ? `Programme officiel · <b>${escapeHtml(nivLabel)}</b> · ${eqEmoji(filObj.icon || 'compass', 14, 'cyan')} <b>${escapeHtml(filObj.label)}</b>`
            : `Programme officiel · <b>${escapeHtml(nivLabel)}</b>`;

        return `
        ${typeof window.TeacherHub !== 'undefined' && typeof window.TeacherHub.renderHtml === 'function' ? window.TeacherHub.renderHtml() : ''}
        ${renderQuests()}
        <section class="dash-section dash-subjects-section">
            <div class="dash-subjects-head">
                <div>
                    <div class="dash-eyebrow">Ta progression</div>
                    <h2 class="dash-section-title">Choisis une matière à explorer</h2>
                    <div class="dash-curriculum-bar">${programSummary} — ${DASH_SUBJECTS.length} matières</div>
                </div>
                ${filterBarHtml}
            </div>
            <div class="dash-subjects-grid">${cards}</div>
        </section>`;
    }

    /** Tableau des quêtes journalières : compact, repliable et optimisé mobile. */
    function renderQuests() {
        const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : {};
        if (siteCfg.enableQuests === false) return '';
        const data = DailyQuests.get();
        const quests = Array.isArray(data && data.quests) ? data.quests : [];
        const total = quests.length;
        if (total === 0) return '';
        const claimedCount = quests.filter(q => q.claimed).length;
        const readyCount = quests.filter(q => !q.claimed && DailyQuests.isComplete(q)).length;
        const allClaimed = claimedCount === total;
        const collapsed = Boolean(state.questsCollapsed);
        const R = 26, C = 2 * Math.PI * R; // Anneau SVG

        const cards = quests.map((q, i) => {
            const done = DailyQuests.isComplete(q);
            const target = Math.max(1, Number(q.target) || 1);
            const pct = Math.min(1, (Number(q.progress) || 0) / target);
            const status = q.claimed ? 'claimed' : done ? 'ready' : 'active';
            const qColor = safeHexColor(q.color, '#ffd166');
            const action = q.claimed
                ? `<div class="quest-stamp">${eqIcon('check', 13, 'emerald')} Fait</div>`
                : done
                    ? `<button type="button" class="quest-claim-btn" id="quest-claim-${escapeHtml(q.id)}" data-quest-id="${escapeHtml(q.id)}" data-on-click="window._dashClaimQuest(this.dataset.questId, this)">Réclamer</button>`
                    : `<div class="quest-progress-label mono">${q.progress}/${target}</div>`;
            return `<article class="quest-card is-${status}" style="--q-color:${qColor}; --q-delay:${i * 55}ms">
                <div class="quest-ring">
                    <svg viewBox="0 0 64 64" aria-hidden="true">
                        <circle class="quest-ring-bg" cx="32" cy="32" r="${R}"></circle>
                        <circle class="quest-ring-fg" cx="32" cy="32" r="${R}"
                            stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - pct)).toFixed(2)}"></circle>
                    </svg>
                    <span class="quest-icon" style="color:${qColor}">${eqEmoji(q.icon, 20)}</span>
                </div>
                <div class="quest-card-body">
                    <h3 class="quest-title">${escapeHtml(q.title)}</h3>
                    <div class="quest-rewards">
                        <span class="quest-chip xp">+${q.xp} XP</span>
                        <span class="quest-chip coin">${eqIcon('coin', 12, 'gold')}${q.coins}</span>
                    </div>
                </div>
                <div class="quest-card-action">${action}</div>
            </article>`;
        }).join('');

        const bonusCoins = (typeof DailyQuests.getBonusCoins === 'function') ? DailyQuests.getBonusCoins() : DailyQuests.BONUS_COINS;
        const chestState = data.bonusClaimed ? 'opened' : allClaimed ? 'ready' : 'locked';
        const chest = `<button type="button" class="quest-chest is-${chestState}" id="quest-bonus-chest"
                ${chestState === 'ready' ? `data-on-click="window._dashClaimBonus(this)"` : 'disabled'}
                title="${chestState === 'opened' ? 'Coffre ouvert — reviens demain !' : `Réclame toutes les quêtes pour +${bonusCoins} pièces`}">
                <span class="quest-chest-icon">${chestState === 'locked' ? eqIcon('lock', 15, 'muted') : eqIcon('gift', 16, chestState === 'opened' ? 'emerald' : '')}</span>
                <span class="quest-chest-text">${chestState === 'opened' ? 'Récupéré' : chestState === 'ready' ? `Ouvrir +${bonusCoins}` : `+${bonusCoins}`}</span>
            </button>`;

        const readyPill = (readyCount > 0 && collapsed)
            ? `<span class="quest-ready-pill">${readyCount} à réclamer</span>`
            : '';

        return `<section class="quest-board ${collapsed ? 'is-collapsed' : ''}" aria-labelledby="quest-board-title">
            <div class="quest-board-head">
                <div class="quest-board-head-main">
                    <div class="quest-board-title-row">
                        <h2 id="quest-board-title" class="quest-board-title">${eqIcon('clipboard', 18, 'gold')} Missions du jour</h2>
                        ${readyPill}
                    </div>
                    <div class="quest-timer">${eqIcon('hourglass', 13, 'muted')} Renouvellement dans <b>${DailyQuests.timeLeftLabel()}</b></div>
                </div>
                <div class="quest-board-side">
                    <div class="quest-overall">
                        <div class="quest-overall-label mono">${claimedCount}/${total}</div>
                        <div class="quest-overall-track"><div class="quest-overall-fill" style="width:${(claimedCount / total) * 100}%"></div></div>
                    </div>
                    ${chest}
                    <button type="button" class="quest-toggle-btn" data-on-click="window._dashToggleQuests()" aria-expanded="${String(!collapsed)}" aria-label="${collapsed ? 'Afficher les missions quotidiennes' : 'Réduire les missions quotidiennes'}" title="${collapsed ? 'Afficher les missions' : 'Réduire'}">
                        ${collapsed ? '▸' : '▾'}
                    </button>
                </div>
            </div>
            ${collapsed ? '' : `<div class="quest-grid">${cards}</div>`}
        </section>`;
    }

    function nodePositions(n) {
        if (n <= 0) return [];
        if (n === 1) return [{ x: 300, y: 105 }];
        const positions = [];
        const stepX = 560 / (n - 1);
        for (let i = 0; i < n; i++) {
            const x = 20 + stepX * i;
            const y = i % 2 === 0 ? 150 : 60;
            positions.push({ x, y });
        }
        return positions;
    }

    function renderMap() {
        const subject = DASH_SUBJECTS.find(s => s.id === state.currentSubject);
        if (!subject) {
            state.view = 'dashboard';
            state.currentSubject = null;
            return renderDashboard();
        }
        const curNiv = currentNiveau();
        let done = 0;
        const progData = (typeof DB !== 'undefined' && typeof DB.getProgressSync === 'function')
            ? DB.getProgressSync(subject.name, curNiv)
            : null;
        if (progData && progData.levels) {
            for (const key in progData.levels) {
                if (progData.levels[key] && progData.levels[key].stars > 0) done++;
            }
        }
        if (done === 0) done = state.progress[subject.id] || 0;
        const MAX_VISIBLE = 12;
        const visibleLessons = (subject.lessons || []).slice(0, MAX_VISIBLE);
        const positions = nodePositions(visibleLessons.length);
        const pathD = positions.map((p, i) => (i === 0 ? 'M' : 'L') + p.x + ' ' + p.y).join(' ');

        const nodesSvg = visibleLessons.map((lesson, i) => {
            const p = positions[i];
            const completed = i < done;
            const current = i === done;
            const locked = i > done;
            let fill = 'rgba(255,255,255,0.12)';
            let ring = '';
            if (completed) fill = 'var(--c-green-light)';
            if (current) {
                fill = 'var(--c-gold)';
                ring = `<circle cx="${p.x}" cy="${p.y}" r="22" fill="none" stroke="var(--c-gold)" stroke-width="1.5" opacity="0.5">
                    <animate attributeName="r" values="16;24;16" dur="2.4s" repeatCount="indefinite"/>
                    <animate attributeName="opacity" values="0.6;0;0.6" dur="2.4s" repeatCount="indefinite"/>
                </circle>`;
            }
            const glyph = completed ? '✓' : (locked ? '×' : (i + 1));
            const rawNodeTitle = String(lesson.title || ('Niveau ' + (i + 1))).trim();
            const shortNodeTitle = rawNodeTitle.length > 15 ? (rawNodeTitle.slice(0, 14).trimEnd() + '…') : rawNodeTitle;
            return `
                ${ring}
                <g class="dash-node-group" data-subject-id="${escapeHtml(subject.id)}" data-lesson-idx="${i}" data-on-click="${locked ? '' : 'window._dashOpenQuiz(this.dataset.subjectId, Number(this.dataset.lessonIdx))'}" style="${locked ? 'cursor:default;' : ''}">
                    <title>${escapeHtml(rawNodeTitle)}</title>
                    <circle cx="${p.x}" cy="${p.y}" r="16" fill="${fill}" stroke="var(--c-night)" stroke-width="2"/>
                    <text x="${p.x}" y="${p.y + 5}" text-anchor="middle" font-size="12" font-weight="700" fill="${locked ? 'rgba(255,255,255,0.35)' : 'var(--c-night)'}">${glyph}</text>
                    <text x="${p.x}" y="${p.y + (i % 2 === 0 ? -26 : 34)}" text-anchor="middle" class="dash-node-label">${escapeHtml(shortNodeTitle)}</text>
                </g>`;
        }).join('');

        const islandSrc = getSubjectIslandSrc(subject);
        const eyebrowIcon = islandSrc
            ? `<img src="${escapeHtml(islandSrc)}" alt="" decoding="async" style="width:1.3em;height:1.3em;vertical-align:middle;object-fit:contain;margin-right:6px;">`
            : `${eqEmoji(subject.icon || 'book', 16, 'gold')} `;

        const seqList = Array.isArray(subject.sequences) ? subject.sequences : [];
        const sequencesHtml = seqList.length > 0 ? `
            <div class="dash-seq-list">
                ${seqList.map(seq => {
                    const seqDone = (seq.lessonIndices || []).filter(idx => idx < done).length;
                    const isCurrentSeq = done >= (seq.startLevel - 1) && done < seq.endLevel;
                    const pills = (seq.lessonIndices || []).map(idx => {
                        const l = subject.lessons[idx];
                        const completed = idx < done;
                        const current = idx === done;
                        const locked = idx > done;
                        const cls = completed ? 'is-done' : (current ? 'is-current' : 'is-locked');
                        return `<button type="button" class="dash-seq-step ${cls}" data-subject-id="${escapeHtml(subject.id)}" data-lesson-idx="${idx}" ${locked ? 'disabled' : `data-on-click="window._dashOpenQuiz(this.dataset.subjectId, Number(this.dataset.lessonIdx))"`} title="Niveau ${idx + 1} · ${escapeHtml((l && l.title) || '')}">${completed ? '✓ ' : ''}${idx + 1}</button>`;
                    }).join('');
                    return `<details class="dash-seq-card ${isCurrentSeq ? 'is-active' : ''}"${isCurrentSeq ? ' open' : ''}>
                        <summary class="dash-seq-head">
                            <span class="dash-seq-badge">Séquence ${seq.index}</span>
                            <span class="dash-seq-name">${escapeHtml(seq.title)}</span>
                            <span class="dash-seq-meta mono">Niv. ${seq.startLevel}→${seq.endLevel} · ${seqDone}/${seq.count}</span>
                        </summary>
                        <div class="dash-seq-steps">${pills}</div>
                    </details>`;
                }).join('')}
            </div>` : '';

        return `<section>
            <button type="button" class="dash-back-map" data-on-click="window._dashGoDashboard()">${eqIcon('arrowLeft', 15)} Retour aux matières</button>
            <div class="dash-map-wrap">
                <div class="dash-map-title">
                    <div class="dash-eyebrow" style="display:flex; align-items:center;">${eyebrowIcon} Parcours · ${seqList.length || 1} séquences liées</div>
                    <h2>${escapeHtml(subject.name)}</h2>
                    ${subject.lessons.length > MAX_VISIBLE ? `<p style="font-size:12px; color:rgba(255,255,255,0.5); margin-top:4px;">Aperçu des ${MAX_VISIBLE} premiers niveaux sur ${subject.lessons.length} (triés par séquences).</p>` : ''}
                </div>
                <svg viewBox="0 0 600 210" style="width:100%; height:auto; display:block; margin-top:6px;">
                    <path d="${pathD}" fill="none" stroke="rgba(200,168,75,0.2)" stroke-width="2" stroke-dasharray="2 8" stroke-linecap="round"/>
                    ${nodesSvg}
                </svg>
                ${sequencesHtml}
            </div>
        </section>`;
    }

    function renderShop() {
        const catalog = getShopCatalog().filter(item => !item.disabled);
        const activeCategory = state.shopCategory || 'all';
        const catCounts = { all: catalog.length };
        for (let i = 0; i < catalog.length; i++) {
            const c = catalog[i].category || 'aura';
            catCounts[c] = (catCounts[c] || 0) + 1;
        }
        const filtered = activeCategory === 'all' ? catalog : catalog.filter(item => (item.category || 'aura') === activeCategory);
        const boostersMap = (typeof DB !== 'undefined' && DB.getBoosters) ? DB.getBoosters() : {};

        const categoryFilters = [
            { id: 'all', label: 'Tous', icon: 'sparkle' },
            { id: 'aura', label: 'Halos', icon: 'star' },
            { id: 'avatar', label: 'Personnages', icon: 'user' },
            { id: 'title', label: 'Titres', icon: 'tag' },
            { id: 'theme', label: 'Thèmes', icon: 'palette' },
            { id: 'booster', label: 'Boosters', icon: 'bolt' },
        ].map(cat => {
            const count = catCounts[cat.id] || 0;
            const active = activeCategory === cat.id ? 'active' : '';
            return `<button type="button" class="dash-shop-filter-btn ${active}" data-cat="${cat.id}" data-on-click="window._dashSetShopCategory(this.dataset.cat)">${eqIcon(cat.icon, 14, active ? 'gold' : '')} ${cat.label} <span class="dash-shop-badge">${count}</span></button>`;
        }).join('');

        const cards = filtered.map(s => {
            const cat = s.category || 'aura';
            const isAura = cat === 'aura';
            const isAvatar = cat === 'avatar';
            const isTitle = cat === 'title';
            const isTheme = cat === 'theme';
            const isBooster = cat === 'booster';
            const safeColor = safeHexColor(s.color, isTitle ? '#ffd166' : '#4fd8c4');

            const boosterStock = boostersMap[s.id] || 0;
            const owned = isBooster ? (boosterStock > 0) : isShopItemOwned(s, state.ownedSkins);
            const isEquipped = isAura
                ? (state.equippedAura === s.id)
                : isAvatar
                    ? (state.equippedAvatar === s.id)
                    : isTitle
                        ? (state.equippedTitle === s.id)
                        : isTheme
                            ? ((state.equippedTheme || 'default') === s.id)
                            : false;

            const cleanName = eqStripEmoji(s.name);
            let visualHtml = '';
            if (isSafeAvatarImgSrc(s.img)) {
                visualHtml = `<div class="dash-skin-orb" style="--sc:${safeColor}"><img src="${escapeHtml(s.img)}" alt="${escapeHtml(cleanName)}" loading="lazy" decoding="async"></div>`;
            } else if (isTitle) {
                const titleIco = (typeof window !== 'undefined' && window.EduIcons) ? window.EduIcons.iconFromLabel(s.name, 'tag') : 'tag';
                visualHtml = `<div class="dash-shop-title-preview" style="--title-color:${safeColor};" title="${escapeHtml(cleanName)}">${eqIcon(titleIco, 14)} <span class="dash-shop-title-text">${escapeHtml(cleanName)}</span></div>`;
            } else if (isTheme) {
                visualHtml = `<div class="dash-shop-theme-preview" style="display: flex; gap: 6px; justify-content: center; margin: 0 auto 12px; padding: 10px; background: rgba(0,0,0,0.3); border-radius: 6px;">
                    <div style="width: 16px; height: 16px; border-radius: 50%; background: ${safeColor}; box-shadow: 0 0 6px ${safeColor};"></div>
                    <div style="width: 16px; height: 16px; border-radius: 50%; background: #1a103c;"></div>
                    <div style="width: 16px; height: 16px; border-radius: 50%; background: #ffd166;"></div>
                </div>`;
            } else if (isBooster) {
                const boosterIconMap = {
                    'boost-shield': 'shield',
                    'boost-xp': 'potion',
                    'boost-coins': 'coin',
                    'boost-time': 'hourglass',
                    'boost-combo': 'flame',
                };
                const bIcon = boosterIconMap[s.id] || 'bolt';
                visualHtml = `<div class="dash-shop-booster-preview" style="width: 48px; height: 48px; border-radius: 50%; margin: 0 auto 12px; display:flex; align-items:center; justify-content:center; color:${safeColor}; background: radial-gradient(circle, ${safeColor}44, rgba(0,0,0,0.5)); border: 1px solid ${safeColor};">${eqIcon(bIcon, 24)}</div>`;
            } else {
                visualHtml = `<div class="dash-skin-orb" style="--sc:${safeColor}"></div>`;
            }

            let btn = '';
            if (isBooster) {
                const affordable = state.coins >= s.cost;
                btn = `<div style="font-size:12px; margin-bottom:8px; color:#ffd166; font-weight:700;">En réserve : ${boosterStock}</div>
                       <button type="button" class="dash-skin-btn buy" ${affordable ? '' : 'disabled'} data-item-id="${escapeHtml(s.id)}" data-on-click="window._dashBuySkin(this.dataset.itemId)">Acheter (+1) · ${Number(s.cost) || 0} pièces</button>`;
            } else if (isEquipped) {
                const canUnequip = isTitle || (isTheme && s.id !== 'default');
                btn = canUnequip
                    ? `<button type="button" class="dash-skin-btn equipped is-unequippable" data-item-id="${escapeHtml(s.id)}" data-on-click="window._dashEquipSkin(this.dataset.itemId)" title="Cliquer pour retirer">${eqIcon('check', 13, 'emerald')} Équipé · Retirer</button>`
                    : `<button type="button" class="dash-skin-btn equipped" disabled>${eqIcon('check', 13, 'emerald')} Équipé</button>`;
            } else if (owned) {
                const actionLabel = isTitle ? 'Porter ce titre' : isTheme ? 'Appliquer' : isAvatar ? 'Incarner' : 'Équiper';
                btn = `<button type="button" class="dash-skin-btn equip" data-item-id="${escapeHtml(s.id)}" data-on-click="window._dashEquipSkin(this.dataset.itemId)">${actionLabel}</button>`;
            } else {
                const affordable = state.coins >= s.cost;
                btn = `<button type="button" class="dash-skin-btn buy" ${affordable ? '' : 'disabled'} data-item-id="${escapeHtml(s.id)}" data-on-click="window._dashBuySkin(this.dataset.itemId)">${s.cost === 0 ? 'Obtenir' : `Acheter (${Number(s.cost) || 0} pièces)`}</button>`;
            }

            return `<div class="dash-skin-card ${owned ? 'is-owned' : ''} ${isEquipped ? 'is-equipped' : ''}">
                ${visualHtml}
                <div class="dash-skin-name" title="${escapeHtml(cleanName)}">${escapeHtml(cleanName)}</div>
                ${s.desc ? `<div class="dash-skin-desc" style="font-size: 11px; color: rgba(255,255,255,0.6); margin-bottom: 8px; line-height: 1.3;">${escapeHtml(s.desc)}</div>` : ''}
                <div class="dash-skin-cost">${s.cost === 0 ? 'Offert' : `${Number(s.cost) || 0} pièces`}</div>
                ${btn}
            </div>`;
        }).join('');

        return `<section>
            <div class="dash-eyebrow">Boutique & Personnalisation</div>
            <h2 style="font-family:'Cinzel',serif; font-size:22px; color:#fff; text-shadow:0 0 10px rgba(200,168,75,0.4), 2px 2px 6px rgba(0,0,0,0.7); letter-spacing:1px;">Personnalise ton héros</h2>
            <div class="dash-shop-filters">${categoryFilters}</div>
            <div class="dash-skins-grid">${cards}</div>
        </section>`;
    }

    // Contrôleur de chronomètre dédié aux quiz du dashboard (fonctionne sur TOUS les exercices & réessais)
    const dashTimer = (typeof QuizTimer !== 'undefined')
        ? QuizTimer.create({
            containerId: 'chrono-bar-container',
            onExpire: () => window._dashSubmitQuiz(GameRules.TIMEOUT_ANSWER),
        })
        : null;

    function stopDashTimer() {
        if (dashTimer) dashTimer.stop();
    }
    function getDashRemainingTime() {
        return dashTimer ? dashTimer.getRemaining() : 0;
    }

    window.addEventListener('pagehide', stopDashTimer);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.quiz) {
            window._dashCloseQuiz();
        }
    });

    async function loadDashQuestion(quizObj, { excludeProviderId = null, excludePersonaId = null } = {}) {
        const { subjectId, lessonIndex } = quizObj;
        const currentNiv = currentNiveau();
        let dashSubj = DASH_SUBJECTS.find(s => s.id === subjectId);
        // Si l'élève a changé de classe depuis le chargement initial, récupère les questions SQL de cette classe à la demande
        const initialSlot = (dashSubj && dashSubj.lessons[lessonIndex]) ? dashSubj.lessons[lessonIndex] : null;
        if ((!initialSlot || !initialSlot.bankId) && typeof refreshServerBankQuestions === 'function') {
            const added = await refreshServerBankQuestions(subjectId, currentNiv, currentFiliere(currentNiv));
            if (added > 0) {
                DASH_SUBJECTS = getEffectiveSubjects(currentNiv, currentFiliere(currentNiv));
                dashSubj = DASH_SUBJECTS.find(s => s.id === subjectId);
            }
        }
        const duration = (typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45;
        quizObj.chronoDuration = duration;
        try {
            const rawSlot = (quizObj.salt === 0 && dashSubj && dashSubj.lessons[lessonIndex]) ? dashSubj.lessons[lessonIndex] : null;
            const fetched = await AiProvider.fetchQuestion(subjectId, lessonIndex, currentNiv, {
                variant: quizObj.variant,
                salt: quizObj.salt,
                subject: dashSubj,
                subjectName: dashSubj ? dashSubj.name : subjectId,
                localLesson: (rawSlot && !rawSlot._lazyPlaceholder && rawSlot.q) ? rawSlot : null,
                excludeSignatures: quizObj.failedSignatures || [],
                excludeProviderId,
                excludePersonaId,
                afterFailure: (quizObj.salt || 0) > 0,
            });
            if (state.quiz !== quizObj) return;
            quizObj.lesson = fetched.lesson;
            quizObj.questionId = fetched.questionId || null;
            quizObj.source = fetched.source || 'local';
            quizObj.providerId = fetched.providerId || null;
            quizObj.providerName = fetched.providerName || '';
            quizObj.aiAgent = fetched.aiAgent || (fetched.lesson && fetched.lesson.aiAgent) || null;
            quizObj.difficultyTier = fetched.difficultyTier || 'standard';
            quizObj.tierInfo = fetched.tierInfo || null;
            quizObj.signature = fetched.signature || (typeof QuestionBank !== 'undefined' && QuestionBank.questionSignature ? QuestionBank.questionSignature(fetched.lesson) : '');
            quizObj.loading = false;
            quizObj.checking = false;
            renderQuizModal();
        } catch (err) {
            console.warn('[dashboard] Erreur récupération question, repli local.', err);
            if (state.quiz !== quizObj) return;
            if (typeof QuestionBank === 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
                await window.ensureFallbackQuestionBank();
            }
            const cleanLessons = (dashSubj && Array.isArray(dashSubj.lessons))
                ? dashSubj.lessons.filter(l => l && !l._lazyPlaceholder && l.q)
                : [];
            const fallbackSubject = dashSubj ? { ...dashSubj, lessons: cleanLessons } : dashSubj;
            const fallback = (typeof AdaptiveEngine !== 'undefined' && AdaptiveEngine.pickLocalQuestion)
                ? AdaptiveEngine.pickLocalQuestion({
                    subject: fallbackSubject,
                    subjectId,
                    levelIndex: lessonIndex,
                    niveau: currentNiv,
                    salt: quizObj.salt,
                    excludeSignatures: quizObj.failedSignatures || [],
                })
                : { lesson: cleanLessons[lessonIndex] || cleanLessons[0] || null, signature: '', source: 'local', providerName: 'Banque locale', difficultyTier: 'standard' };
            quizObj.lesson = fallback.lesson;
            quizObj.questionId = null;
            quizObj.source = 'local';
            quizObj.providerName = fallback.providerName || 'Banque locale';
            quizObj.difficultyTier = fallback.difficultyTier || 'standard';
            quizObj.tierInfo = fallback.tierInfo || null;
            quizObj.signature = fallback.signature || '';
            quizObj.loading = false;
            quizObj.checking = false;
            renderQuizModal();
        }
    }

    function renderQuizModal() {
        if (!state.quiz) {
            stopDashTimer();
            const oldOverlay = document.getElementById('dashQuizOverlay');
            if (oldOverlay) oldOverlay.remove();
            return;
        }

        const { subjectId, lessonIndex, submitted, answered, isCorrect, loading, checking, explanation } = state.quiz;
        const subject = DASH_SUBJECTS.find(s => s.id === subjectId);
        let overlay = document.getElementById('dashQuizOverlay');

        if (loading || checking === 'loading') {
            stopDashTimer();
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.className = 'dash-overlay';
                overlay.id = 'dashQuizOverlay';
                overlay.setAttribute('role', 'dialog');
                overlay.setAttribute('aria-modal', 'true');
                document.body.appendChild(overlay);
            }
            delete overlay.dataset.quizKey;
            overlay.innerHTML = `<div class="dash-modal">
                <div class="dash-eyebrow">${subject ? escapeHtml(subject.name) : 'Quiz'} · Niveau ${lessonIndex + 1}</div>
                <h3 role="status" aria-live="polite">Génération d'une question adaptée…</h3>
                <div class="dash-modal-actions"><button type="button" class="dash-btn-ghost" data-on-click="window._dashCloseQuiz()">Annuler</button></div>
            </div>`;
            return;
        }

        const streakData = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0 };
        const comboCount = streakData.combo || 0;
        const multiplier = (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier(comboCount) : 1.0;
        const comboBarHtml = renderQuizComboBarHtml(streakData);

        const lesson = state.quiz.lesson;
        const showHints = getSiteConfigSafe().showHintsInQuiz !== false;
        const hintText = showHints ? getLessonHint(lesson, subjectId) : '';
        const hintButtonHtml = (!answered && !checking && hintText) ? `
            <div class="dash-hint-container">
                <button class="dash-hint-toggle-btn" type="button" data-on-click="window._toggleQuizHint(this)" aria-expanded="false">
                    <span class="dash-hint-icon">${eqIcon('bulb', 15, 'gold')}</span> Besoin d'un indice ?
                </button>
                <div class="dash-hint-drawer" style="display: none;">
                    <div class="dash-hint-drawer-content">
                        <span class="dash-hint-badge">${eqIcon('bulb', 13, 'gold')} INDICE PÉDAGOGIQUE</span>
                        <p class="dash-hint-text">${escapeHtml(hintText)}</p>
                    </div>
                </div>
            </div>` : '';

        const chronoEnabled = (typeof QuizTimer !== 'undefined') ? QuizTimer.isEnabled() : (getOption('modeChrono') === 'true');
        const chronoDuration = (typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45;
        const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : null;

        let feedback = '';
        if (checking) {
            feedback = `<div class="dash-feedback" role="status" aria-live="polite">Correction en cours…</div>`;
        } else if (answered) {
            const multTag = (getSiteConfigSafe().showStreakAndCombo !== false && multiplier > 1.0) ? `<span class="dash-combo-tag">x${multiplier.toFixed(1)}</span> ` : '';
            const showExpDash = !siteCfg || siteCfg.showExplanationsAfterAnswer !== false;
            const expText = showExpDash ? (explanation || (lesson ? lesson.exp : '') || '') : '';
            feedback = `<div class="dash-feedback ${isCorrect ? 'ok' : 'ko'}">
                <div class="dash-feedback-badge">${isCorrect ? `${eqIcon('check', 16, 'emerald')} Bonne réponse ! ${multTag}` : `${eqIcon('close', 16, 'danger')} Pas tout à fait... (une nouvelle question te sera proposée)`}</div>
                ${expText ? `
                    <div class="dash-feedback-exp">
                        <div class="dash-feedback-exp-title">${eqIcon('bookOpen', 15, 'cyan')} Explication &amp; Règle de cours :</div>
                        <div class="dash-feedback-exp-content">${escapeHtml(expText)}</div>
                    </div>
                ` : ''}
            </div>`;
            if (isCorrect) {
                const isFirstSuccess = state.quiz.lessonIndex === (state.progress[subjectId] || 0);
                if (isFirstSuccess) {
                    const preview = GameRules.computeLevelRewards({
                        stars: GameRules.starsFor(state.quiz.attempts, state.quiz.usedShield),
                        multiplier,
                        chronoEnabled,
                        timeRemaining: getDashRemainingTime(),
                        chronoDuration: state.quiz.chronoDuration || chronoDuration,
                        doubleXp: ((!siteCfg || siteCfg.enableBoosters !== false) && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(GameRules.DOUBLE_XP_ID)),
                        doubleCoins: ((!siteCfg || siteCfg.enableBoosters !== false) && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(GameRules.DOUBLE_COINS_ID || 'boost-coins')),
                        rewards: (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function')
                            ? AdminStore.getRewardsConfig() : null,
                        siteXpMultiplier: siteCfg ? siteCfg.xpMultiplier : 1,
                        siteCoinMultiplier: siteCfg ? siteCfg.coinMultiplier : 1,
                    });
                    feedback += `<div class="dash-reward-line"><span>+${preview.xp} XP ${multiplier > 1.0 ? `<b style="color:#ffa502;">(x${multiplier.toFixed(1)})</b>` : ''}</span><span>+${preview.coins} ${eqIcon('coin', 13, 'gold')}</span><span style="color:#ffbe0b; font-weight:700;">+${preview.score} pts</span></div>`;
                } else {
                    feedback += `<div class="dash-reward-line"><span>Niveau déjà réussi : entraînement sans récompense.</span></div>`;
                }
            }
        }

        const starsWin = isCorrect ? GameRules.starsFor(state.quiz.attempts, state.quiz.usedShield) : 0;
        const actions = !answered
            ? `<div class="dash-modal-actions"><button type="button" class="dash-btn-ghost" data-on-click="window._dashCloseQuiz()">Annuler</button></div>`
            : isCorrect
                ? `<div class="dash-modal-actions"><button type="button" class="dash-btn-primary" data-on-click="window._dashFinishQuiz()">Continuer (${eqStars(starsWin, 3, 14)})</button></div>`
                : `<div class="dash-modal-actions"><button type="button" class="dash-btn-ghost" data-on-click="window._dashCloseQuiz()">Quitter</button><button type="button" class="dash-btn-primary" data-on-click="window._dashRetryQuiz()">${eqIcon('refresh', 15)} Réessayer (nouvelle question)</button></div>`;

        const chronoHtml = (chronoEnabled && !answered && !checking && typeof QuizTimer !== 'undefined')
            ? QuizTimer.renderBarHtml('chrono-bar-container', chronoDuration)
            : '';
        const metaStripHtml = `<div class="quiz-meta-strip">${renderQuizMetaStripHtml(state.quiz)}</div>`;

        const quizKey = lesson ? [subjectId, lessonIndex, state.quiz.salt, state.quiz.variant, state.quiz.signature || lesson.q].join('::') : null;

        if (overlay && overlay.dataset.quizKey === quizKey && overlay.querySelector('.dash-quiz-body')) {
            const metaEl = overlay.querySelector('.quiz-meta-strip');
            if (metaEl) metaEl.innerHTML = renderQuizMetaStripHtml(state.quiz);

            const comboEl = overlay.querySelector('.dash-quiz-combo-bar');
            if (comboEl) comboEl.outerHTML = comboBarHtml;

            if (checking || answered) {
                stopDashTimer();
                const chronoBar = overlay.querySelector('#chrono-bar-container');
                if (chronoBar) chronoBar.remove();
                const hintEl = overlay.querySelector('.dash-hint-container');
                if (hintEl) hintEl.remove();
            }

            const feedbackSlot = overlay.querySelector('.dash-modal-feedback-slot');
            if (feedbackSlot) feedbackSlot.innerHTML = feedback;

            const actionsSlot = overlay.querySelector('.dash-modal-actions-slot');
            if (actionsSlot) actionsSlot.innerHTML = actions;

            const body = overlay.querySelector('.dash-quiz-body');
            if (checking && lesson) {
                QuizEngine.freeze(body, lesson, submitted);
            } else if (answered && lesson) {
                QuizEngine.reveal(body, lesson, submitted);
            }
            return;
        }

        if (!overlay) {
            overlay = document.createElement('div');
            overlay.className = 'dash-overlay';
            overlay.id = 'dashQuizOverlay';
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            document.body.appendChild(overlay);
        }
        const seqEyebrow = (lesson && lesson.sequenceTitle)
            ? `Séquence ${lesson.sequenceIndex} · ${_seqLabel(lesson.sequenceTitle)}`
            : (lesson ? lesson.title : '');
        overlay.dataset.quizKey = quizKey || '';
        const reportBtnHtml = (lesson && lesson.q && (!siteCfg || siteCfg.allowQuestionReporting !== false))
            ? `<button type="button" class="dash-quiz-report-btn" data-on-click="window._dashReportQuestion()" title="Signaler une erreur sur cette question">🚩 Signaler un problème</button>`
            : '';
        overlay.innerHTML = `<div class="dash-modal">
            <div class="dash-eyebrow">${escapeHtml(subject ? subject.name : '')} · ${escapeHtml(seqEyebrow)}</div>
            ${metaStripHtml}
            ${chronoHtml}
            ${comboBarHtml}
            <h3>${escapeHtml(lesson ? lesson.q : '')}</h3>
            ${hintButtonHtml}
            <div class="dash-quiz-body">${lesson ? QuizEngine.renderBody(lesson) : ''}</div>
            <div class="dash-modal-feedback-slot">${feedback}</div>
            <div class="dash-modal-actions-slot">${actions}</div>
            ${reportBtnHtml}
        </div>`;

        const body = overlay.querySelector('.dash-quiz-body');
        if (answered && lesson) {
            QuizEngine.reveal(body, lesson, submitted);
        } else if (checking && lesson) {
            QuizEngine.freeze(body, lesson, submitted);
        } else if (lesson) {
            QuizEngine.bind(body, lesson, state.quiz, window._dashSubmitQuiz);
            if (chronoEnabled && dashTimer) {
                let effectiveDuration = chronoDuration;
                const extraTimeId = (typeof GameRules !== 'undefined' && GameRules.EXTRA_TIME_ID) ? GameRules.EXTRA_TIME_ID : 'boost-time';
                const extraSec = (typeof GameRules !== 'undefined' && typeof GameRules.getExtraTimeBonusSeconds === 'function')
                    ? GameRules.getExtraTimeBonusSeconds()
                    : ((typeof GameRules !== 'undefined' && GameRules.EXTRA_TIME_BONUS_S) ? GameRules.EXTRA_TIME_BONUS_S : 15);
                const dashBoostersOn = !siteCfg || siteCfg.enableBoosters !== false;
                if (dashBoostersOn && !state.quiz.usedExtraTime && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(extraTimeId) && DB.useBooster(extraTimeId)) {
                    state.quiz.usedExtraTime = true;
                    effectiveDuration += extraSec;
                    state.quiz.chronoDuration = effectiveDuration;
                    showNotification(`⏳ Sablier Temporel consommé : +${extraSec}s ajoutées au chrono !`, 'info');
                }
                dashTimer.start(effectiveDuration);
            }
        }
    }

    /* ============ ACTIONS (exposées sur window pour les onclick inline) ============ */

    window._dashChangeNiveau = function(val) {
        if (getSiteConfigSafe().allowClassSwitch === false && !isStaffSessionSafe()) {
            showNotification('🔒 Le changement de classe est verrouillé par votre établissement.', 'error');
            render();
            return;
        }
        if (state.quiz) {
            showNotification('Termine ou ferme l\'exercice en cours avant de changer de classe.', 'error');
            return;
        }
        DB.setNiveau(val);
        const rawFil = (typeof DB !== 'undefined' && DB.getFiliere) ? DB.getFiliere() : 'generale';
        const curFil = (typeof AdminStore !== 'undefined' && typeof AdminStore.resolveFiliereForNiveau === 'function')
            ? AdminStore.resolveFiliereForNiveau(rawFil, val)
            : currentFiliere(val);
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function' && AdminStore.isFiliereApplicable(val) && curFil !== rawFil && typeof DB !== 'undefined' && DB.setFiliere) {
            DB.setFiliere(curFil);
        }
        _effectiveSubjectsCache.clear();
        if (typeof getEffectiveSubjects === 'function') {
            DASH_SUBJECTS = getEffectiveSubjects(val, curFil);
        }
        DASH_SUBJECTS.forEach(s => {
            if (!(s.id in state.progress)) state.progress[s.id] = 0;
        });
        state.subjectFilter = 'all';
        const niveaux = (window.AdminStore && typeof AdminStore.getNiveauxScolaires === 'function')
            ? AdminStore.getNiveauxScolaires()
            : [];
        const found = niveaux.find(n => n.id === val);
        const label = found ? (found.label || found.name) : val;
        if (state.view === 'map') {
            triggerClassChangeExpulsion(label, `Programme actualisé (${label}) : retour dynamique vers les matières autorisées…`, null, () => {
                navigateToView('dashboard');
                showNotification(`🎓 Programme actualisé pour la classe : ${label}`, 'info');
            });
            return;
        }
        showNotification(`🎓 Programme actualisé pour la classe : ${label}`, 'info');
        render();
    };

    window._dashChangeFiliere = function(val) {
        if (getSiteConfigSafe().allowClassSwitch === false && !isStaffSessionSafe()) {
            showNotification('🔒 Le changement de filière est verrouillé par votre établissement.', 'error');
            render();
            return;
        }
        if (state.quiz) {
            showNotification('Termine ou ferme l\'exercice en cours avant de changer de filière.', 'error');
            return;
        }
        if (typeof DB !== 'undefined' && DB.setFiliere) {
            DB.setFiliere(val);
        }
        _effectiveSubjectsCache.clear();
        const curNiv = currentNiveau();
        if (typeof getEffectiveSubjects === 'function') {
            DASH_SUBJECTS = getEffectiveSubjects(curNiv, val);
        }
        DASH_SUBJECTS.forEach(s => {
            if (!(s.id in state.progress)) state.progress[s.id] = 0;
        });
        state.subjectFilter = 'all';
        const filLabel = (typeof AdminStore !== 'undefined' && typeof AdminStore.filiereLabel === 'function')
            ? AdminStore.filiereLabel(val)
            : val;
        if (state.view === 'map' && state.currentSubject && !DASH_SUBJECTS.some(s => s.id === state.currentSubject)) {
            triggerClassChangeExpulsion(filLabel, `Filière actualisée (${filLabel}) : cette matière n'y est plus au programme. Retour aux matières…`, null, () => {
                navigateToView('dashboard');
                showNotification(`🧭 Filière actualisée : ${filLabel} (${DASH_SUBJECTS.length} matières)`);
            });
            return;
        }
        showNotification(`🧭 Filière actualisée : ${filLabel} (${DASH_SUBJECTS.length} matières)`);
        render();
    };

    window._dashSetSubjectFilter = function(filter) {
        state.subjectFilter = filter || 'all';
        render();
    };

    window._dashToggleBadgesShowAll = function(showAll) {
        state.badgeShowAll = Boolean(showAll);
        state.badgeFiliereFilter = state.badgeShowAll ? 'all' : 'mine';
        render();
    };

    window._dashSetBadgeFiliereFilter = function(val) {
        const clean = val || 'mine';
        state.badgeFiliereFilter = clean;
        state.badgeShowAll = (clean === 'all');
        render();
    };

    window._dashSetBadgeStatusFilter = function(status) {
        state.badgeStatusFilter = status || 'all';
        render();
    };

    window._dashSetBadgeSort = function(sortMode) {
        state.badgeSort = sortMode || 'relevance';
        render();
    };

    window._dashToggleQuests = function() {
        state.questsCollapsed = !state.questsCollapsed;
        saveOption('dash_quests_collapsed', String(state.questsCollapsed));
        render();
    };

    window._dashToggleBottomNav = function(hidden) {
        state.bottomNavHidden = Boolean(hidden);
        saveOption('mobile_bottom_nav_hidden', String(state.bottomNavHidden));
        if (document.body) {
            document.body.classList.toggle('bnav-collapsed', state.bottomNavHidden);
        }
        const nav = dashApp.querySelector('.dash-bottom-nav');
        if (nav) {
            nav.classList.toggle('is-collapsed', state.bottomNavHidden);
            if (state.bottomNavHidden) {
                nav.setAttribute('aria-hidden', 'true');
                nav.setAttribute('inert', '');
            } else {
                nav.removeAttribute('aria-hidden');
                nav.removeAttribute('inert');
            }
            const existingReopen = dashApp.querySelector('.dash-bnav-reopen-btn');
            if (state.bottomNavHidden && !existingReopen) {
                const reopenBtn = document.createElement('button');
                reopenBtn.type = 'button';
                reopenBtn.className = 'dash-bnav-reopen-btn';
                reopenBtn.setAttribute('aria-label', 'Afficher le menu du bas');
                reopenBtn.innerHTML = `${eqIcon('menu', 16, 'gold')} Menu`;
                reopenBtn.onclick = () => window._dashToggleBottomNav(false);
                nav.insertAdjacentElement('afterend', reopenBtn);
            } else if (!state.bottomNavHidden && existingReopen) {
                existingReopen.remove();
            }
            return;
        }
        render();
    };

    function navigateToView(viewName, subjectId = null, push = true) {
        if (state.quiz) {
            stopDashTimer();
            state.quiz = null;
            const overlay = document.getElementById('dashQuizOverlay');
            if (overlay) overlay.remove();
        }
        state.view = viewName;
        state.currentSubject = subjectId;
        if (viewName === 'badges') {
            triggerBadgesCheck();
            state.badges = DB.getBadges();
        }
        if (push && window.history && window.history.pushState) {
            window.history.pushState({ view: viewName, currentSubject: subjectId }, '', `#${viewName}${subjectId ? '-' + subjectId : ''}`);
        }
        render();
    }

    window._dashGoDashboard = function () {
        navigateToView('dashboard');
    };

    window._dashGoSkills = function () {
        triggerBadgesCheck();
        state.badges = DB.getBadges();
        navigateToView('skills');
    };

    window._dashSetSkillsFilter = function (filter) {
        state.skillsFilter = filter || 'all';
        render();
    };

    window._dashCopySkillsReport = function () {
        const { summary, trackLabel } = buildSkillsSnapshot();
        if (!summary || typeof SkillsSummary === 'undefined' || typeof SkillsSummary.formatPlainTextReport !== 'function') return;
        const user = DB.getCurrentUser();
        const report = SkillsSummary.formatPlainTextReport(summary, {
            username: user ? user.username : '',
            trackLabel,
        });
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(report)
                .then(() => showNotification('Bilan de compétences copié dans le presse-papiers !'))
                .catch(() => showNotification('Impossible de copier automatiquement le bilan.', 'error'));
        } else {
            showNotification('Copie non supportée par ce navigateur.', 'error');
        }
    };

    window._dashGoShop = function () {
        navigateToView('shop');
    };

    window._dashGoBadges = function () {
        navigateToView('badges');
    };

    window._dashOpenMap = function (id) {
        const subj = DASH_SUBJECTS.find(s => s.id === id);
        const island = SUBJECT_TO_MATIERE[id];
        const islandSrc = subj ? getSubjectIslandSrc(subj) : null;
        let iconParam = island ? island.icon : (subj ? subj.icon : '');
        if (islandSrc) {
            iconParam = islandSrc;
        }
        const matiere = subj ? { name: subj.name, icon: iconParam } : null;
        if (matiere) {
            window.location.href = 'map.php?matiere=' + encodeURIComponent(matiere.name) + '&icon=' + encodeURIComponent(matiere.icon);
            return;
        }
        navigateToView('map', id);
    };

    window._dashOpenQuiz = async function (subjectId, lessonIndex) {
        stopDashTimer();
        const currentNiv = currentNiveau();
        let persisted = (typeof DB !== 'undefined' && typeof DB.getLevelAttempt === 'function')
            ? DB.getLevelAttempt(subjectId, currentNiv, lessonIndex)
            : { fails: 0, usedShield: false, questionSalt: 0, failedSignatures: [] };
        const subjectForReplay = DASH_SUBJECTS.find(s => s.id === subjectId) || null;
        const mapProgForReplay = (subjectForReplay && typeof DB !== 'undefined' && typeof DB.getProgressSync === 'function')
            ? DB.getProgressSync(subjectForReplay.name, currentNiv)
            : null;
        const alreadyStarsDash = (mapProgForReplay && mapProgForReplay.levels && mapProgForReplay.levels[lessonIndex + 1])
            ? (parseInt(mapProgForReplay.levels[lessonIndex + 1].stars, 10) || 0)
            : 0;
        if (alreadyStarsDash > 0 && persisted.fails > 0 && persisted.schema !== 2) {
            if (typeof DB !== 'undefined' && typeof DB.clearLevelAttempt === 'function') {
                DB.clearLevelAttempt(subjectId, currentNiv, lessonIndex);
            }
            persisted = { fails: 0, usedShield: false, questionSalt: (persisted.questionSalt || 0) + 1, failedSignatures: persisted.failedSignatures || [] };
        }

        const initialSalt = (alreadyStarsDash > 0 && !(persisted.questionSalt > 0))
            ? (1 + Math.floor(Math.random() * 12))
            : (persisted.questionSalt || 0);
        const initialVariant = initialSalt > 0
            ? (initialSalt % 3)
            : Math.floor(Math.random() * 3);

        state.quiz = QuizSession.createAttempt({
            subjectId,
            lessonIndex,
            variant: initialVariant,
            salt: initialSalt,
            attempts: persisted.fails || 0,
            usedShield: Boolean(persisted.usedShield),
            failedSignatures: Array.isArray(persisted.failedSignatures) ? persisted.failedSignatures.slice() : [],
            loading: true,
            checking: 'loading',
        });
        render();
        await loadDashQuestion(state.quiz);
    };

    window._dashJoinClassByCode = async function () {
        if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
            showNotification('Fonction disponible uniquement en mode connecté SQL.', 'error');
            return;
        }
        const raw = prompt('Saisis le code de classe à 8 caractères donné par ton enseignant (ex. CIEL-4829) :', '');
        if (raw === null) return;
        const code = String(raw).trim().toUpperCase();
        if (!code) {
            showNotification('Saisis le code donné par ton enseignant.', 'error');
            return;
        }
        try {
            const res = await window.EduSync.postApi('classes.php', { action: 'join', code });
            if (res && res.classe) {
                if (res.classe.niveau && typeof DB !== 'undefined' && typeof DB.setNiveau === 'function') {
                    DB.setNiveau(res.classe.niveau);
                }
                if (res.classe.filiere && typeof DB !== 'undefined' && typeof DB.setFiliere === 'function') {
                    const niv = (res.classe.niveau || (DB.getNiveau && DB.getNiveau()) || '2nde');
                    const normFil = (typeof AdminStore !== 'undefined' && typeof AdminStore.normalizeFiliereId === 'function')
                        ? AdminStore.normalizeFiliereId(res.classe.filiere, niv)
                        : res.classe.filiere;
                    DB.setFiliere(normFil);
                }
            }
            showNotification('Classe rejointe : ' + ((res && res.classe && res.classe.nom) || code) + ' !');
            window.dispatchEvent(new CustomEvent('eduquest:class-joined', { detail: (res && res.classe) || null }));
            if (typeof render === 'function') render();
        } catch (err) {
            showNotification((err && err.message) || 'Code de classe invalide.', 'error');
        }
    };

    window._dashReportQuestion = async function () {
        if (!state.quiz || !state.quiz.lesson) return;
        if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
            showNotification('Le signalement nécessite une connexion au serveur SQL.', 'error');
            return;
        }
        const motifChoice = prompt(
            'Quel problème as-tu repéré ?\n1 = Erreur de réponse\n2 = Faute d\'orthographe\n3 = Hors programme\n4 = Bug d\'affichage\n(Saisis un chiffre 1 à 4 ou décris directement)',
            '1'
        );
        if (motifChoice === null) return;
        const motifMap = { '1': 'erreur_reponse', '2': 'faute', '3': 'hors_programme', '4': 'bug_affichage' };
        const trimmed = String(motifChoice).trim();
        const motif = motifMap[trimmed] || 'autre';
        const commentaire = motifMap[trimmed]
            ? (prompt('Précision facultative (tu peux laisser vide) :', '') || '')
            : trimmed;
        try {
            await window.EduSync.postApi('quiz.php', {
                action: 'report_question',
                questionId: (state.quiz.lesson && state.quiz.lesson.bankId) || state.quiz.bankId || (Number.isInteger(state.quiz.questionId) ? state.quiz.questionId : null),
                matiereId: state.quiz.subjectId || '',
                niveau: currentNiveau(),
                questionText: String(state.quiz.lesson.q || '').slice(0, 300),
                motif,
                commentaire: String(commentaire || '').slice(0, 600),
            });
            showNotification('Merci ! Ton signalement a été transmis aux enseignants.');
        } catch (err) {
            showNotification((err && err.message) || 'Impossible d\'envoyer le signalement.', 'error');
        }
    };

    window._dashCloseQuiz = function () {
        if (state.quiz && state.quiz.answered && state.quiz.isCorrect && !state.quiz._committed) {
            window._dashFinishQuiz();
            return;
        }
        stopDashTimer();
        state.quiz = null;
        const overlay = document.getElementById('dashQuizOverlay');
        if (overlay) overlay.remove();
        render();
    };

    window._dashRetryQuiz = async function () {
        if (!state.quiz) return;
        stopDashTimer();
        const overlay = document.getElementById('dashQuizOverlay');
        if (overlay) delete overlay.dataset.quizKey;
        const prevProviderId = state.quiz.providerId;
        const prevPersonaId = state.quiz.aiAgent ? state.quiz.aiAgent.id : null;
        const nextVariant = QuizSession.nextVariant(state.quiz.variant);
        QuizSession.resetForRetry(state.quiz, nextVariant);
        state.quiz.loading = true;
        renderQuizModal();
        await loadDashQuestion(state.quiz, { excludeProviderId: prevProviderId, excludePersonaId: prevPersonaId });
    };

    window._dashSubmitQuiz = async function (rawAnswer) {
        stopDashTimer();
        const quiz = state.quiz;
        if (!quiz) return;
        await QuizSession.submit(quiz, rawAnswer, {
            render: renderQuizModal,
            isStale: () => state.quiz !== quiz,
            subjectId: quiz.subjectId,
            niveau: currentNiveau(),
            levelIndex: quiz.lessonIndex,
            chronoDuration: quiz.chronoDuration || (typeof QuizTimer !== 'undefined' ? QuizTimer.getConfiguredDuration() : 45),
        });
    };

    window._dashFinishQuiz = function () {
        stopDashTimer();
        if (!state.quiz || !state.quiz.isCorrect || state.quiz._committed) return;
        state.quiz._committed = true;
        const { subjectId, lessonIndex, attempts } = state.quiz;
        const usedShield = Boolean(state.quiz.usedShield);
        const stars = GameRules.starsFor(attempts, usedShield);
        const subjectObj = DASH_SUBJECTS.find(s => s.id === subjectId) || null;
        const curNiv = currentNiveau();
        const existingMapProg = (subjectObj && typeof DB !== 'undefined' && typeof DB.getProgressSync === 'function')
            ? DB.getProgressSync(subjectObj.name, curNiv)
            : null;
        const mapLevelNum = lessonIndex + 1;
        const existingLvlStars = (existingMapProg && existingMapProg.levels && existingMapProg.levels[mapLevelNum])
            ? (parseInt(existingMapProg.levels[mapLevelNum].stars, 10) || 0)
            : 0;
        const isFirstSuccess = existingLvlStars === 0 && lessonIndex >= (state.progress[subjectId] || 0);

        // Une fois le niveau réussi (1★, 2★ ou 3★), on efface les échecs persistés afin que
        // l'élève puisse rejouer le niveau sur une nouvelle question et améliorer sa note jusqu'à 3★.
        if (stars > 0 && typeof DB !== 'undefined' && typeof DB.clearLevelAttempt === 'function') {
            DB.clearLevelAttempt(subjectId, currentNiveau(), lessonIndex);
        }

        const curStreak = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0, maxCombo: 0 };
        const streakRes = (isFirstSuccess && typeof DB !== 'undefined' && DB.recordLevelVictory)
            ? DB.recordLevelVictory()
            : { streak: curStreak.count || 0, combo: curStreak.combo || 0, maxCombo: curStreak.maxCombo || 0, multiplier: (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier() : 1.0 };
        const mult = (streakRes && streakRes.multiplier) || ((typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier() : 1.0);
        let xpGained = 0;
        let coinsGained = 0;
        let scoreGained = 0;
        let usedDoubleXp = false;
        let usedDoubleCoins = false;
        let nextTotalScore = parseInt(getOption('dash_total_score') || '0', 10);

        if (isFirstSuccess) {
            state.progress[subjectId] = Math.max(state.progress[subjectId] || 0, lessonIndex + 1);

            const rewards = (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function')
                ? AdminStore.getRewardsConfig()
                : GameRules.DEFAULT_REWARDS;
            const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
                ? AdminStore.getSiteConfig()
                : null;

            const dashFinishBoosters = !siteCfg || siteCfg.enableBoosters !== false;
            if (dashFinishBoosters && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(GameRules.DOUBLE_XP_ID)) {
                usedDoubleXp = DB.useBooster(GameRules.DOUBLE_XP_ID);
                if (usedDoubleXp) showNotification('Potion Double XP consommée : XP doublée !', 'success');
            }
            const doubleCoinsId = GameRules.DOUBLE_COINS_ID || 'boost-coins';
            if (dashFinishBoosters && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(doubleCoinsId)) {
                usedDoubleCoins = DB.useBooster(doubleCoinsId);
                if (usedDoubleCoins) showNotification('Élixir de Fortune consommé : pièces doublées !', 'success');
            }

            const gains = GameRules.computeLevelRewards({
                stars,
                multiplier: mult,
                chronoEnabled: (typeof QuizTimer !== 'undefined') ? QuizTimer.isEnabled() : (getOption('modeChrono') === 'true'),
                timeRemaining: getDashRemainingTime(),
                chronoDuration: (state.quiz && state.quiz.chronoDuration) || ((typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45),
                doubleXp: usedDoubleXp,
                doubleCoins: usedDoubleCoins,
                rewards,
                siteXpMultiplier: siteCfg ? siteCfg.xpMultiplier : 1,
                siteCoinMultiplier: siteCfg ? siteCfg.coinMultiplier : 1,
            });
            const evMultDash = getActiveEventMultipliers(subjectId);
            xpGained = Math.round(gains.xp * evMultDash.xpMult);
            coinsGained = Math.round(gains.coins * evMultDash.coinsMult);
            scoreGained = gains.score;
            nextTotalScore += scoreGained;
            saveOption('dash_total_score', String(nextTotalScore));

            state.xp += xpGained;
            state.coins += coinsGained;
        }
        state.quiz = null;
        const overlay = document.getElementById('dashQuizOverlay');
        if (overlay) overlay.remove();
        // Synchronise également la progression détaillée par classe avec map.php (étoiles & déblocage)
        if (subjectObj && typeof DB !== 'undefined' && typeof DB.saveProgress === 'function') {
            const totalLevels = Array.isArray(subjectObj.lessons) ? Math.max(6, subjectObj.lessons.length) : 6;
            const nextLevels = {};
            for (let lvl = 1; lvl <= totalLevels; lvl++) {
                const prev = (existingMapProg && existingMapProg.levels && existingMapProg.levels[lvl]) || null;
                nextLevels[lvl] = {
                    unlocked: Boolean(prev && prev.unlocked) || lvl === 1 || lvl <= mapLevelNum + 1,
                    stars: prev ? Math.max(0, Math.min(3, parseInt(prev.stars, 10) || 0)) : 0,
                };
            }
            if (stars > nextLevels[mapLevelNum].stars) nextLevels[mapLevelNum].stars = stars;
            nextLevels[mapLevelNum].unlocked = true;
            if (mapLevelNum + 1 <= totalLevels) nextLevels[mapLevelNum + 1].unlocked = true;
            DB.saveProgress(subjectObj.name, curNiv, { levels: nextLevels });
        }
        // Persiste XP/pièces/progression AVANT de vérifier les succès (évite un décalage d'un niveau)
        persistState();

        if (isFirstSuccess) {
            triggerBadgesCheck({
                justAnsweredFirstTry: stars === 3,
                justCompletedLevel: true,
                starsEarned: stars,
                subjectId,
                usedDoubleXp,
                usedDoubleCoins,
                usedShield,
                usedBooster: usedDoubleXp ? 'boost-xp' : (usedDoubleCoins ? 'boost-coins' : (usedShield ? 'boost-shield' : null)),
                boosterId: usedDoubleXp ? 'boost-xp' : (usedDoubleCoins ? 'boost-coins' : (usedShield ? 'boost-shield' : null)),
                streakCount: streakRes.streak,
                comboCount: streakRes.combo,
                maxCombo: streakRes.maxCombo,
                totalScore: nextTotalScore
            });
            DailyQuests.track(GameRules.questDelta({ stars, attempts, xp: xpGained }));
        }

        Celebrate.confetti();
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
            AudioManager.playSfx('victory');
        }

        render();
        if (isFirstSuccess && typeof window.TeacherHub !== 'undefined' && typeof window.TeacherHub.refreshAfterLevel === 'function') {
            window.TeacherHub.refreshAfterLevel();
        }
        if (xpGained > 0) {
            showNotification(`+${xpGained} XP ${mult > 1.0 ? `[x${mult.toFixed(1)}] ` : ''}, +${coinsGained} pièces, +${scoreGained} pts !`);
        }
    };

    function syncWallet() {
        state.xp = parseInt(getOption('dash_xp') || '0', 10);
        state.coins = parseInt(getOption('dash_coins') || String(getStartingCoinsSafe()), 10);
    }

    window._dashClaimQuest = function (id, btn) {
        const q = DailyQuests.claim(id);
        if (!q) return;
        if (btn) Celebrate.burst(btn);
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') AudioManager.playSfx('coin');
        syncWallet();
        triggerBadgesCheck({ questClaimed: true });
        render();
        showNotification(`${q.icon} Récompense : +${q.xp} XP et +${q.coins} pièces !`);
    };

    window._dashClaimBonus = function (btn) {
        const coins = DailyQuests.claimBonus();
        if (!coins) return;
        if (btn) Celebrate.burst(btn);
        Celebrate.confetti();
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') AudioManager.playSfx('victory');
        syncWallet();
        triggerBadgesCheck({ dailyChestOpened: true });
        render();
        showNotification(`🎁 Coffre du jour ouvert : +${coins} pièces !`);
    };

    window._dashSetShopCategory = function (cat) {
        state.shopCategory = cat;
        render();
    };

    window._dashBuySkin = function (id) {
        const item = getShopCatalog().find(s => s.id === id);
        if (!item || item.disabled) return;
        const cat = item.category || 'aura';
        if (cat !== 'booster' && isShopItemOwned(item, state.ownedSkins)) {
            window._dashEquipSkin(id);
            return;
        }
        const cost = Math.max(0, Number(item.cost) || 0);
        if (state.coins < cost) {
            showNotification('Pas assez de pièces pour cet article !', 'error');
            return;
        }
        state.coins -= cost;
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') AudioManager.playSfx('coin');

        if (cat === 'booster') {
            if (typeof DB !== 'undefined' && DB.addBooster) {
                DB.addBooster(id, 1);
            }
            persistState();
            triggerBadgesCheck({ boughtBooster: true, boosterId: id, hasBooster: true });
            render();
            showNotification(`Potion « ${eqStripEmoji(item.name)} » ajoutée à ta réserve (+1) !`);
            return;
        }

        if (!state.ownedSkins.includes(id)) {
            state.ownedSkins.push(id);
        }
        if (cat === 'title') {
            state.equippedTitle = id;
        } else if (cat === 'theme') {
            state.equippedTheme = id;
            saveOption('uiPreset', 'default');
            document.documentElement.setAttribute('data-theme', id);
        } else if (cat === 'avatar') {
            state.equippedAvatar = id;
        } else {
            state.equippedAura = id;
            state.equippedSkin = id;
        }
        persistState();
        if (cat === 'theme') {
            applyAppearanceSettings();
            if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
        }
        triggerBadgesCheck({
            boughtSkin: true,
            skinId: id,
            titleEquipped: cat === 'title',
            themeEquipped: cat === 'theme' && id !== 'default',
            auraEquipped: cat === 'aura' && id !== 'aurore',
        });
        render();
        showNotification(cat === 'theme'
            ? `« ${eqStripEmoji(item.name)} » débloqué dans les Options et appliqué !`
            : `« ${eqStripEmoji(item.name)} » débloqué et équipé !`);
    };

    window._dashEquipSkin = function (id) {
        const item = getShopCatalog().find(s => s.id === id);
        if (!item) return;
        const cat = item.category || 'aura';
        if (cat === 'booster') return;
        if (!isShopItemOwned(item, state.ownedSkins)) {
            showNotification('🔒 Débloque d\'abord cet article dans la Boutique !');
            return;
        }
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
            AudioManager.playSfx('click');
        }
        if (cat === 'title') {
            state.equippedTitle = (state.equippedTitle === id ? '' : id);
            persistState();
            if (state.equippedTitle) triggerBadgesCheck({ titleEquipped: true });
            showNotification(state.equippedTitle ? `🏷️ Titre « ${item.name} » activé !` : 'Titre retiré.');
        } else if (cat === 'theme') {
            if (id === 'default') {
                state.equippedTheme = 'default';
                saveOption('uiPreset', 'default');
                document.documentElement.setAttribute('data-theme', 'default');
                persistState();
                applyAppearanceSettings();
                if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
                showNotification(`🎨 Thème d'origine Astral rétabli !`);
            } else {
                state.equippedTheme = (state.equippedTheme === id ? 'default' : id);
                saveOption('uiPreset', 'default');
                document.documentElement.setAttribute('data-theme', state.equippedTheme);
                persistState();
                applyAppearanceSettings();
                if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
                triggerBadgesCheck({ theme: state.equippedTheme, themeEquipped: state.equippedTheme !== 'default' });
                showNotification(state.equippedTheme === 'default'
                    ? `🎨 Thème d'origine Astral rétabli !`
                    : `🎨 Thème « ${item.name} » appliqué !`);
            }
        } else if (cat === 'avatar') {
            state.equippedAvatar = id;
            persistState();
            showNotification(`👤 Avatar « ${item.name} » équipé !`);
        } else if (cat === 'aura') {
            state.equippedAura = id;
            state.equippedSkin = id;
            persistState();
            triggerBadgesCheck({ auraEquipped: id !== 'aurore' });
            showNotification(`✨ Aura « ${item.name} » équipée !`);
        } else {
            state.equippedSkin = id;
            persistState();
            showNotification(`✓ « ${item.name} » équipé !`);
        }
        render();
    };

    window._dashOpenThemeShop = function () {
        state.view = 'shop';
        state.shopCategory = 'theme';
        render();
    };

    window.addEventListener('eduquest:options-updated', () => {
        _effectiveSubjectsCache.clear();
        const niv = currentNiveau();
        const fil = currentFiliere(niv);
        DASH_SUBJECTS = getEffectiveSubjects(niv, fil);
        state.equippedTheme = getOption('dash_equippedTheme') || (getSiteConfigSafe().defaultTheme || 'default');
        state.ownedSkins = getOwnedSkinsSafe();
        DASH_SUBJECTS.forEach(s => {
            if (!(s.id in state.progress)) state.progress[s.id] = 0;
        });
        if (state.view === 'map' && state.currentSubject && !DASH_SUBJECTS.some(s => s.id === state.currentSubject)) {
            state.view = 'dashboard';
            state.currentSubject = null;
        }
        render();
    });

    /* ============ NAVIGATION RETOUR & SYNCHRONISATION SANS RECHARGEMENT ============ */
    window.addEventListener('popstate', (e) => {
        if (state.quiz) {
            window._dashCloseQuiz();
            return;
        }
        if (e.state && e.state.view) {
            navigateToView(e.state.view, e.state.currentSubject || null, false);
        } else {
            navigateToView('dashboard', null, false);
        }
    });

    window.addEventListener('pageshow', (e) => {
        applyAllRuntimeSettings();
        const sig = computeDashSyncSig();
        // Sur chargement initial, initDashboard() vient déjà d'effectuer le premier rendu
        // (évite aussi d'écraser une vue ouverte par ancre, ex: #boutique-avatars).
        if (!e.persisted && sig === _lastDashSyncSig) return;
        _effectiveSubjectsCache.clear();
        DASH_SUBJECTS = getEffectiveSubjects();
        const prevView = state.view;
        const prevFilter = state.subjectFilter;
        state = loadState();
        state.view = prevView;
        state.subjectFilter = prevFilter;
        DASH_SUBJECTS.forEach(s => {
            if (!(s.id in state.progress)) state.progress[s.id] = 0;
        });
        render();
        if (typeof window.TeacherHub !== 'undefined' && typeof window.TeacherHub.refresh === 'function') {
            window.TeacherHub.refresh();
        }
    });

    window.addEventListener('storage', (e) => {
        if (e.key === 'eduquest_admin_data') {
            if (typeof AdminStore !== 'undefined' && typeof AdminStore.invalidateCache === 'function') AdminStore.invalidateCache();
            _effectiveSubjectsCache.clear();
            DASH_SUBJECTS = getEffectiveSubjects();
            applyAllRuntimeSettings();
            render();
        }
    });

    /* ============ PREMIER RENDU ============ */
    persistState();
    render();
    if (typeof window.TeacherHub !== 'undefined' && typeof window.TeacherHub.init === 'function') {
        window.TeacherHub.init({
            onUpdate: ({ walletChanged } = {}) => {
                if (walletChanged) syncWallet();
                if (!state.quiz) render();
            },
            onLaunchSubject: (subjectId, niveau) => {
                if (niveau && niveau !== currentNiveau() && typeof window._dashChangeNiveau === 'function') {
                    const siteCfg = getSiteConfigSafe();
                    if (siteCfg.allowClassSwitch !== false || isStaffSessionSafe()) {
                        window._dashChangeNiveau(niveau);
                    }
                }
                if (typeof window._dashOpenMap === 'function') {
                    window._dashOpenMap(subjectId);
                }
            },
            notify: (msg, type) => showNotification(msg, type),
        });
    }
}

