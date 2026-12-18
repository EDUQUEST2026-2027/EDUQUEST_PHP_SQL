/* EDUQUEST v3.4.0 — Module Carte des niveaux (extrait de js/app.js) */
function initMap() {
    const mapHeader = document.querySelector('.map-header');
    if (!mapHeader) return; // Pas sur la page map.php → on sort
    if (getSiteConfigSafe().allowGuestMode === false && typeof DB !== 'undefined' && typeof DB.isLoggedIn === 'function' && !DB.isLoggedIn()) {
        window.location.href = 'index.php?loginRequired=1';
        return;
    }

    /** Vérifie si une chaîne correspond à un fichier image local ou sûr. */
    function isIconFile(icon) {
        if (typeof icon !== 'string') return false;
        const clean = icon.trim();
        if (!clean || clean.startsWith('//') || clean.includes('..')) return false;
        if (/^(javascript|vbscript):/i.test(clean)) return false;
        if (isSafeAvatarImgSrc(clean)) return true;
        return /^[a-z0-9._-]+\.(png|svg|webp|jpg|jpeg)$/i.test(clean);
    }

    const MATIERE_TO_SUBJECT_ID = {
        'Mathématiques': 'maths',
        'Français': 'francais',
        'Histoire': 'histoire',
        'Géographie': 'geo',
        'SVT': 'svt',
        'Anglais': 'anglais',
        'Allemand': 'allemand',
        'Espagnol': 'espagnol',
        'Physique': 'physique',
        'Chimie': 'chimie',
        'Technologie': 'techno',
        'Arts & Musique': 'arts',
        'Arts': 'arts',
        'Philosophie': 'philo',
        'Philo': 'philo',
        'EMC': 'emc',
        'NSI & Numérique': 'nsi',
        'NSI': 'nsi',
        'SES (Économie)': 'ses',
        'SES': 'ses',
        'HGGSP (Géopolitique)': 'hggsp',
        'HGGSP': 'hggsp',
        "Sciences de l'Ingénieur": 'si',
        'SI': 'si',
        'Management & Gestion': 'msgn',
        'MSGN': 'msgn',
        'Droit & Économie': 'droit_eco',
        'Mercatique (Marketing)': 'mercatique',
        'Mercatique': 'mercatique',
        'I2D (Innovation & Éco)': 'i2d',
        'I2D': 'i2d',
        'SIN (Info & Numérique)': 'sin',
        'SIN': 'sin',
        'Cybersécurité': 'cybersecurite',
        'Réseaux & Systèmes': 'reseaux',
        'Électronique & Systèmes': 'electronique',
        'STSS (Santé & Social)': 'stss',
        'STSS': 'stss',
        'Biotechnologies & Labo': 'biotech',
        'Biotechnologies': 'biotech',
        'Design & Arts Appliqués': 'design',
        'Design': 'design',
        'Hôtellerie & Gastronomie': 'hotellerie',
        'Hôtellerie': 'hotellerie',
        'Agronomie & Écologie': 'agronomie',
        'Agronomie': 'agronomie',
        'Arts de la Scène & Culture': 'spectacle',
        'Spectacle': 'spectacle',
        'Humanités & Littérature (HLP)': 'hlp',
        'HLP': 'hlp',
        'Développement & BDD': 'dev_bdd',
        'Relation Client & Commerce': 'commerce',
        'Commerce': 'commerce',
        'Comptabilité & Finance': 'comptabilite',
        'Comptabilité': 'comptabilite',
        'Électrotechnique & Énergie': 'electrotech',
        'Électrotechnique': 'electrotech',
        'Biologie & Physiopathologie': 'biopathologie',
        'Biopathologie': 'biopathologie',
        'Sciences & Chimie de Labo': 'spcl',
        'SPCL': 'spcl',
        'RH & Communication': 'rh_comm',
        'Architecture & Habitat Durable': 'architecture_habitat',
        'Langues & Cultures (LLCE)': 'llce',
        'LLCE': 'llce',
        'Prévention, Santé & Environnement': 'pse',
        'PSE': 'pse',
        'SNT (Sciences numériques & technologie)': 'snt',
        'SNT': 'snt',
        'Sciences numériques et technologie': 'snt',
        'Enseignement scientifique': 'ens_sci',
        'EPS (Éducation physique & sportive)': 'eps',
        'EPS': 'eps',
        'Éducation physique et sportive': 'eps',
        'LCA (Latin & Grec)': 'lca',
        'LCA': 'lca',
        'Latin': 'lca',
        'Grec ancien': 'lca',
    };

    const urlParams = new URLSearchParams(window.location.search);
    let subject = urlParams.get('matiere');
    let icon    = urlParams.get('icon');

    let niveauActuel = currentNiveau();
    let filiereActuelle = currentFiliere(niveauActuel);
    let niveauLabel = (typeof AdminStore !== 'undefined' && typeof AdminStore.levelLabel === 'function')
        ? AdminStore.levelLabel(niveauActuel)
        : niveauActuel;

    const mapGradeBadge = document.getElementById('mapGradeBadge');
    let currentFiliereObj = null;
    function updateMapGradeBadge() {
        niveauLabel = (typeof AdminStore !== 'undefined' && typeof AdminStore.levelLabel === 'function')
            ? AdminStore.levelLabel(niveauActuel)
            : niveauActuel;
        const isFiliereUsed = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
            ? AdminStore.isFiliereApplicable(niveauActuel)
            : false;
        currentFiliereObj = (isFiliereUsed && typeof AdminStore !== 'undefined' && typeof AdminStore.getFiliere === 'function')
            ? AdminStore.getFiliere(filiereActuelle)
            : null;
        if (mapGradeBadge) {
            const badgeTxt = currentFiliereObj
                ? `${niveauLabel} · ${currentFiliereObj.shortLabel || currentFiliereObj.label}`
                : `${niveauLabel}`;
            mapGradeBadge.title = badgeTxt;
            mapGradeBadge.innerHTML = `${eqIcon('gradCap', 15, 'gold')} <span>${escapeHtml(badgeTxt)}</span>`;
        }
    }
    updateMapGradeBadge();

    /** Transition dynamique d'expulsion vers le tableau de bord si la matière est hors programme. */
    function triggerExpulsionToDashboard(reasonText) {
        const cfg = getSiteConfigSafe();
        if (cfg.showExpulsionTransition === false) {
            window.location.replace('dashboard.php');
            return;
        }
        const overlay = document.getElementById('mapExpelOverlay');
        const textEl = document.getElementById('mapExpelText');
        if (textEl && reasonText) textEl.textContent = reasonText;
        if (overlay) {
            overlay.hidden = false;
            requestAnimationFrame(() => overlay.classList.add('visible'));
            setTimeout(() => {
                window.location.replace('dashboard.php');
            }, 1250);
        } else {
            triggerClassChangeExpulsion(niveauLabel, reasonText, 'dashboard.php');
        }
    }

    // Rafraîchit la liste des matières autorisées pour la classe et la filière courantes
    DASH_SUBJECTS = getEffectiveSubjects(niveauActuel, filiereActuelle);

    if (!subject) {
        const defaultSubject = (DASH_SUBJECTS && DASH_SUBJECTS[0]) ? DASH_SUBJECTS[0] : null;
        if (defaultSubject) {
            subject = defaultSubject.name;
            icon = icon || getSubjectIslandSrc(defaultSubject) || defaultSubject.icon || 'Image/ile/maths.svg';
        } else {
            subject = 'Mathématiques';
            icon = icon || 'Image/ile/maths.svg';
        }
    }

    // Recherche stricte dans les matières AUTORISÉES pour cette classe et cette filière
    const requestedId = MATIERE_TO_SUBJECT_ID[subject] || null;
    let carteSubject = DASH_SUBJECTS.find(s => (requestedId && s.id === requestedId) || s.name === subject);

    if (!carteSubject) {
        // Vérifie si la matière existe dans le catalogue complet mais est interdite pour la classe/filière actuelle
        const allRaw = (typeof AdminStore !== 'undefined' && typeof AdminStore.applyOverrides === 'function')
            ? AdminStore.applyOverrides(RAW_DASH_SUBJECTS)
            : RAW_DASH_SUBJECTS;
        const matchedRaw = allRaw.find(s => (requestedId && s.id === requestedId) || s.name === subject);
        if (matchedRaw) {
            const allowed = (typeof AdminStore !== 'undefined' && typeof AdminStore.isSubjectAllowedForNiveau === 'function')
                ? AdminStore.isSubjectAllowedForNiveau(matchedRaw, niveauActuel, filiereActuelle)
                : false;
            if (!allowed) {
                const trackSuffix = currentFiliereObj ? ` (${currentFiliereObj.shortLabel || currentFiliereObj.label})` : '';
                triggerExpulsionToDashboard(
                    `La matière « ${matchedRaw.name} » ne fait pas partie du programme de ${niveauLabel}${trackSuffix}. Retour dynamique vers le tableau de bord…`
                );
                return;
            }
            carteSubject = matchedRaw._custom
                ? matchedRaw
                : (typeof QuestionBank !== 'undefined' ? QuestionBank.extend(matchedRaw, 100, niveauActuel) : padSubjectSlots(matchedRaw, 100, niveauActuel));
        } else if (DASH_SUBJECTS && DASH_SUBJECTS[0]) {
            // Anti-triche : une matière inconnue dans ?matiere=... ne doit jamais ouvrir la modale libre .star-choice
            carteSubject = DASH_SUBJECTS[0];
            subject = carteSubject.name;
            icon = getSubjectIslandSrc(carteSubject) || 'Image/ile/maths.svg';
        }
    }

    // Surveillance dynamique : si la classe ou la filière change ailleurs (Options ou autre onglet),
    // on expulse proprement si la matière n'est plus autorisée (ou on actualise si autorisée).
    function verifyGradeConsistency() {
        const latestNiv = currentNiveau();
        const latestFil = currentFiliere();
        if (latestNiv === niveauActuel && latestFil === filiereActuelle) return;
        const allRaw = (typeof AdminStore !== 'undefined' && typeof AdminStore.applyOverrides === 'function')
            ? AdminStore.applyOverrides(RAW_DASH_SUBJECTS)
            : RAW_DASH_SUBJECTS;
        const rawSub = carteSubject ? allRaw.find(s => s.id === carteSubject.id) : null;
        const stillAllowed = rawSub && (typeof AdminStore !== 'undefined' && typeof AdminStore.isSubjectAllowedForNiveau === 'function')
            ? AdminStore.isSubjectAllowedForNiveau(rawSub, latestNiv, latestFil)
            : false;
        if (!stillAllowed) {
            const newLbl = (typeof AdminStore !== 'undefined' && AdminStore.levelLabel) ? AdminStore.levelLabel(latestNiv) : latestNiv;
            triggerExpulsionToDashboard(
                `Ton parcours a changé (${newLbl}) : cette matière n'y est plus au programme. Retour au tableau de bord…`
            );
        } else {
            window.location.reload();
        }
    }
    window.addEventListener('pageshow', verifyGradeConsistency);
    window.addEventListener('storage', (e) => {
        if (e.key && (e.key === 'eduquest_niveau' || e.key.startsWith('eduquest_niveau_') || e.key === 'eduquest_filiere' || e.key.startsWith('eduquest_filiere_'))) {
            verifyGradeConsistency();
        }
    });

    // Préfère l'icône canonique de la matière (évite tout XSS via ?icon=)
    const canonicalIcon = carteSubject ? (getSubjectIslandSrc(carteSubject) || carteSubject.icon) : null;
    if (canonicalIcon) {
        icon = canonicalIcon;
    } else if (!icon || !isIconFile(icon)) {
        icon = 'Image/ile/maths.svg';
    }

    const TOTAL_LEVELS = carteSubject ? carteSubject.lessons.length : 6;

    /* --- Mise à jour des éléments visuels d'en-tête --- */
    const titleEl = document.querySelector('h1');
    const iconEl  = document.querySelector('.subject-icon');
    if (titleEl) {
        const displayTitle = carteSubject ? carteSubject.name : subject;
        titleEl.textContent = displayTitle;
        titleEl.title = displayTitle;
    }

    const resolveIslandUrl = (src) => {
        if (!src || typeof src !== 'string') return '';
        const clean = src.trim();
        if (!clean || clean.startsWith('//') || clean.includes('..') || /^(javascript|vbscript):/i.test(clean) || /^\s*data:text\/html/i.test(clean)) {
            return 'Image/ile/maths.svg';
        }
        if (isSafeAvatarImgSrc(clean)) return clean;
        return 'Image/ile/' + clean.replace(/[^a-zA-Z0-9._-]/g, '');
    };

    if (iconEl) {
        iconEl.textContent = '';
        if (isIconFile(icon)) {
            const img = document.createElement('img');
            img.src = resolveIslandUrl(icon);
            img.alt = carteSubject ? carteSubject.name : subject;
            img.className = 'matiere-icon';
            img.style.cssText = 'width:1.2em;height:1.2em;vertical-align:middle;object-fit:contain;';
            iconEl.appendChild(img);
        } else {
            iconEl.innerHTML = eqEmoji(icon, 26, 'gold');
        }
    }

    const bgIslandEl = document.getElementById('subject-bg-island');
    if (bgIslandEl) {
        if (isIconFile(icon)) {
            bgIslandEl.src = resolveIslandUrl(icon);
        } else {
            bgIslandEl.remove();
        }
    }

    document.title = 'EDUQUEST - ' + (carteSubject ? carteSubject.name : subject);

    function renderMapHeaderStreak() {
        const headerRight = mapHeader.querySelector('.map-header-actions') || mapHeader.querySelector('div[style*="pointer-events"]');
        if (!headerRight) return;
        let streakEl = document.getElementById('mapHeaderStreakPill');
        const streakData = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0 };

        if (!streakEl) {
            streakEl = document.createElement('div');
            streakEl.id = 'mapHeaderStreakPill';
            streakEl.className = 'map-header-stats-slot';
            headerRight.insertBefore(streakEl, headerRight.firstChild);
        }
        streakEl.innerHTML = renderStreakAndComboPillsHtml(streakData, { compact: true });
    }
    renderMapHeaderStreak();

    /**
     * Coordonnées d'un niveau sur la piste (v2.3 — jusqu'à 100 niveaux).
     * Remplace l'ancien objet `levelPositions` codé en dur (6 entrées) : à
     * cette échelle, les positions sont calculées plutôt qu'écrites une par une.
     *
     * - Niveau 1 en bas de la piste, TOTAL_LEVELS en haut : le joueur "grimpe"
     *   au fur et à mesure de sa progression.
     * - x ondule entre ~20% et ~80% de la largeur (sinusoïde déterministe),
     *   pour un chemin sinueux façon carte de jeu plutôt qu'une ligne droite.
     *
     * @returns {{x: number, y: number}} x en % de la largeur, y en px dans la piste
     */
    const LEVEL_SPACING = 130; // Distance verticale (px) entre deux niveaux
    // Marge haut/bas >= 50% de la hauteur d'écran pour que même les niveaux 1 et 100 soient centrés
    const TRACK_PADDING = Math.max(180, Math.round(((typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800) * 0.5));
    const trackHeight = TOTAL_LEVELS * LEVEL_SPACING + TRACK_PADDING * 2;

    function levelCoords(i) {
        const y = trackHeight - TRACK_PADDING - (i - 1) * LEVEL_SPACING;
        const x = 50 + 30 * Math.sin(i * 0.7);
        return { x, y };
    }

    let levelButtonsCache = [];

    /**
     * Construit la piste complète (chemin SVG + personnage + boutons de
     * niveau) et l'injecte dans #level-track. Appelée une seule fois au
     * chargement de la page — renderLevels() se contente ensuite de mettre
     * à jour les classes d'état des boutons déjà créés ici.
     */
    function buildLevelTrack() {
        const trackEl = document.getElementById('level-track');
        if (!trackEl) return;
        trackEl.style.height = trackHeight + 'px';

        // Chemin reliant tous les niveaux par des segments
        let pathD = '';
        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            const { x, y } = levelCoords(i);
            pathD += (i === 1 ? 'M ' : 'L ') + x.toFixed(2) + ' ' + y.toFixed(1) + ' ';
        }

        let dotsHTML = '';
        let seqBannersHTML = '';
        const subjectSequences = (carteSubject && Array.isArray(carteSubject.sequences)) ? carteSubject.sequences : [];
        const seqStartMap = new Map();
        subjectSequences.forEach(seq => {
            if (seq && seq.startLevel) seqStartMap.set(seq.startLevel, seq);
        });

        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            const { x, y } = levelCoords(i);
            const initLocked = i > 1;
            const lMeta = (carteSubject && Array.isArray(carteSubject.lessons)) ? carteSubject.lessons[i - 1] : null;
            const seqTooltip = (lMeta && lMeta.sequenceTitle)
                ? `Niveau ${i} · Séquence ${lMeta.sequenceIndex} — ${_seqLabel(lMeta.sequenceTitle)}${(lMeta.lessonOrder && lMeta.sequenceTotal) ? ` (${lMeta.lessonOrder}/${lMeta.sequenceTotal})` : ''}`
                : `Niveau ${i}`;
            const seqBanner = seqStartMap.get(i);
            if (seqBanner) {
                const bannerTop = y + 54;
                seqBannersHTML += `<div class="map-sequence-banner" style="top:${bannerTop}px;" title="Séquence ${seqBanner.index} : ${escapeHtml(seqBanner.title)} (Niveaux ${seqBanner.startLevel} à ${seqBanner.endLevel})">
                    <span class="map-seq-num">Séquence ${seqBanner.index}</span>
                    <span class="map-seq-title">${escapeHtml(seqBanner.title)}</span>
                    <span class="map-seq-range">Niv. ${seqBanner.startLevel} → ${seqBanner.endLevel}</span>
                </div>`;
            }
            dotsHTML += `<button class="level-dot${initLocked ? ' locked' : ''}" type="button" data-level="${i}" title="${escapeHtml(seqTooltip)}" aria-label="${escapeHtml(seqTooltip)}"${initLocked ? ' disabled' : ''} style="left:${x}%; top:${y}px;">
                <span class="level-number">${i}</span>
                <span class="level-stars-display">${initLocked ? eqIcon('lock', 12, 'muted') : ''}</span>
            </button>`;
        }

        const equippedAvatar = getEquippedAvatarId();
        const safeSkin = sanitizeSkinClassId(equippedAvatar);

        trackEl.innerHTML = `
            <svg class="path" viewBox="0 0 100 ${trackHeight}" preserveAspectRatio="none" aria-hidden="true" style="width:100%; height:${trackHeight}px;">
                <path class="path-shadow" d="${pathD}"></path>
                <path class="path-ground" d="${pathD}"></path>
                <path class="path-light"  d="${pathD}"></path>
            </svg>
            ${seqBannersHTML}
            <div id="character" class="character skin-${safeSkin}" data-skin="${safeSkin}" aria-label="Personnage">
                <div class="character-body">
                    <div class="character-head">
                        <div class="character-eyes">
                            <span class="eye left-eye"></span>
                            <span class="eye right-eye"></span>
                        </div>
                        <div class="character-mouth"></div>
                    </div>
                    <div class="character-hat"></div>
                    <div class="character-cape"></div>
                </div>
                <div class="character-shadow"></div>
            </div>
            ${dotsHTML}
        `;

        // Cache O(1) de tous les boutons de niveau pour un rendu ultra-rapide
        levelButtonsCache = [null]; // 1-indexé
        trackEl.querySelectorAll('.level-dot').forEach(btn => {
            const lvl = parseInt(btn.dataset.level, 10);
            levelButtonsCache[lvl] = {
                btn,
                starsDisplay: btn.querySelector('.level-stars-display')
            };
        });
    }
    buildLevelTrack();

    /* --- Sélecteur rapide de personnage sur la carte --- */
    function initMapSkinSelector() {
        const btn = document.getElementById('mapSkinBtn');
        const popover = document.getElementById('mapSkinPopover');
        const closeBtn = document.getElementById('mapSkinClose');
        const grid = document.getElementById('mapSkinGrid');

        function getMapAvatars() {
            const equippedId = getEquippedAvatarId();
            return getShopCatalogSafe().filter(item => {
                if ((item.category || 'aura') !== 'avatar') return false;
                if (item.disabled && item.id !== equippedId) return false;
                return true;
            });
        }

        function updateTriggerVisual(activeId) {
            if (!btn) return;
            const avatars = getMapAvatars();
            const current = avatars.find(a => a.id === activeId)
                || getShopCatalogSafe().find(a => a.id === activeId);
            const name = current ? current.name : 'Personnage';
            const color = (current && current.color) ? current.color : '#c8a84b';
            btn.style.setProperty('--skin-accent', color);
            btn.title = `Personnage : ${name} (cliquer pour changer)`;
            btn.setAttribute('aria-label', `Changer de personnage (actuel : ${name})`);
            if (current && isSafeAvatarImgSrc(current.img)) {
                btn.innerHTML = `<img src="${escapeHtml(current.img)}" alt="${escapeHtml(name)}" decoding="async">`;
            } else {
                btn.innerHTML = eqIcon('user', 20, 'gold');
            }
        }

        function applyMapCharacterSkin(skinId) {
            const activeId = skinId || getEquippedAvatarId();
            const safeSkin = sanitizeSkinClassId(activeId);
            const charEl = document.getElementById('character');
            if (charEl) {
                charEl.className = `character skin-${safeSkin}`;
                charEl.dataset.skin = safeSkin;
            }
            updateTriggerVisual(activeId);
        }

        function renderSkinGrid() {
            if (!grid) return;
            const ownedList = getOwnedSkinsSafe();
            const activeId = getEquippedAvatarId();
            const avatars = getMapAvatars();
            const unlocked = avatars.filter(a => isShopItemOwned(a, ownedList));
            const locked = avatars.filter(a => !isShopItemOwned(a, ownedList));
            const ordered = unlocked.concat(locked);

            grid.innerHTML = ordered.map(avatar => {
                const isUnlocked = isShopItemOwned(avatar, ownedList);
                const isActive = avatar.id === activeId;
                const imgHtml = isSafeAvatarImgSrc(avatar.img)
                    ? `<img src="${escapeHtml(avatar.img)}" alt="${escapeHtml(avatar.name)}" loading="lazy" decoding="async">`
                    : `<span class="map-skin-fallback">${eqIcon('user', 22, 'gold')}</span>`;
                const badgeHtml = isActive
                    ? `<span class="map-skin-badge is-equipped">${eqIcon('check', 11, 'emerald')}</span>`
                    : (!isUnlocked
                        ? `<span class="map-skin-badge is-locked">${eqIcon('lock', 10, 'muted')} ${Number(avatar.cost) || 0}</span>`
                        : '');
                return `
                    <button type="button"
                        class="map-skin-item ${isActive ? 'is-active' : ''} ${isUnlocked ? '' : 'is-locked'}"
                        data-skin-id="${escapeHtml(avatar.id)}"
                        style="--skin-accent:${safeHexColor(avatar.color, '#c8a84b')}"
                        ${isUnlocked ? '' : 'disabled'}
                        title="${escapeHtml(avatar.name)}${isUnlocked ? '' : ` — À débloquer en boutique (${Number(avatar.cost) || 0} pièces)`}">
                        <span class="map-skin-thumb">${imgHtml}${badgeHtml}</span>
                        <span class="map-skin-name">${escapeHtml(avatar.name)}</span>
                    </button>`;
            }).join('');
        }

        function setPopoverOpen(open) {
            if (!popover || !btn) return;
            if (open) {
                renderSkinGrid();
                popover.hidden = false;
                btn.setAttribute('aria-expanded', 'true');
            } else {
                popover.hidden = true;
                btn.setAttribute('aria-expanded', 'false');
            }
        }

        applyMapCharacterSkin();

        if (btn && popover) {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                setPopoverOpen(popover.hidden);
            });
        }
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                setPopoverOpen(false);
                if (btn) btn.focus();
            });
        }
        if (grid) {
            grid.addEventListener('click', (e) => {
                const itemBtn = e.target.closest('.map-skin-item');
                if (!itemBtn || itemBtn.disabled) return;
                const id = itemBtn.dataset.skinId;
                const targetAvatar = getMapAvatars().find(a => a.id === id);
                if (!targetAvatar || !isShopItemOwned(targetAvatar, getOwnedSkinsSafe())) return;
                saveOption('dash_equippedAvatar', targetAvatar.id);
                applyMapCharacterSkin(targetAvatar.id);
                if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
                    AudioManager.playSfx('click');
                }
                setPopoverOpen(false);
            });
        }

        document.addEventListener('click', (e) => {
            if (!popover || popover.hidden) return;
            if (!popover.contains(e.target) && (!btn || !btn.contains(e.target))) {
                setPopoverOpen(false);
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && popover && !popover.hidden) {
                setPopoverOpen(false);
                if (btn) btn.focus();
            }
        });

        window.addEventListener('pageshow', () => {
            applyMapCharacterSkin();
            if (popover && !popover.hidden) renderSkinGrid();
        });
        window.addEventListener('storage', (e) => {
            if (e.key && (e.key === 'eduquest_options' || e.key.startsWith('eduquest_opts_'))) {
                applyMapCharacterSkin();
                if (popover && !popover.hidden) renderSkinGrid();
            }
        });
    }
    initMapSkinSelector();

    /* --- Fonctions de gestion de la progression --- */

    /**
     * Génère une progression "vierge" pour une matière.
     * Seul le niveau 1 est débloqué au départ, tous les autres sont verrouillés.
     * @returns {object} Objet progression avec 6 niveaux
     */
    function getDefaultProgress() {
        const levels = {};
        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            levels[i] = {
                unlocked: i === 1, // true pour le niveau 1, false pour les autres
                stars: 0           // Pas encore joué
            };
        }
        return { levels };
    }

    /**
     * Charge la progression depuis DB (localStorage ou API SQL).
     * Retourne getDefaultProgress() si aucune donnée n'est trouvée.
     *
     * @returns {Promise<object>} La progression du joueur pour cette matière
     */
    function normalizeProgress(data) {
        const base = getDefaultProgress();
        if (!data || typeof data !== 'object' || !data.levels || typeof data.levels !== 'object') return base;
        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            const raw = data.levels[i];
            if (raw && typeof raw === 'object') {
                const stars = Math.max(0, Math.min(3, parseInt(raw.stars, 10) || 0));
                base.levels[i] = {
                    unlocked: Boolean(raw.unlocked) || i === 1 || stars > 0,
                    stars,
                };
            }
        }
        // Si le niveau i est terminé, débloque i+1 (migration sauvegardes 6 niveaux → 100 niveaux)
        for (let i = 1; i < TOTAL_LEVELS; i++) {
            if (base.levels[i].stars > 0) base.levels[i + 1].unlocked = true;
        }
        return base;
    }

    async function loadProgress() {
        try {
            const data = await DB.loadProgress(subject, niveauActuel);
            return normalizeProgress(data);
        } catch (err) {
            console.warn('[map] Chargement de progression échoué, repli par défaut.', err);
            return getDefaultProgress();
        }
    }

    function saveProgress(progress) {
        DB.saveProgress(subject, niveauActuel, progress);
    }

    function renderStars(stars) {
        const clamped = Math.max(0, Math.min(3, parseInt(stars, 10) || 0));
        return clamped === 0 ? '' : eqStars(clamped, 3, 12);
    }

    /**
     * Détermine quel niveau est "le niveau courant" du joueur.
     * Le niveau courant est le premier niveau débloqué sans étoiles (non encore terminé),
     * ou le dernier niveau débloqué si tous ont des étoiles.
     *
     * C'est là que se positionne le personnage animé sur la carte.
     *
     * @param {object} progress - Objet progression
     * @returns {number} Numéro du niveau courant (entre 1 et TOTAL_LEVELS)
     */
    function findCurrentLevel(progress) {
        let current = 1;
        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            if (progress.levels[i].unlocked) {
                current = i;
                if (progress.levels[i].stars === 0) return i; // Niveau en cours
            }
        }
        return current; // Tous terminés → dernier niveau
    }

    /**
     * Déplace le personnage animé vers la position d'un niveau.
     * Avec animation : délai de 100ms avant de changer la position (effet de déplacement CSS).
     * Sans animation : changement immédiat de la position.
     *
     * La transition CSS sur #character gère l'animation de déplacement fluide.
     *
     * @param {number} levelNumber - Numéro du niveau cible (1 à 6)
     * @param {boolean} animate    - true pour une transition animée, false pour immédiat
     */
    let activeCharacterLevel = 1;
    let characterMoveTimer = null;

    /**
     * Positionne le personnage sur le niveau donné et maintient la caméra
     * centrée sur lui pour voir la carte défiler à mesure qu'il avance.
     *
     * @param {number}  levelNumber - Numéro du niveau cible (1 à TOTAL_LEVELS)
     * @param {boolean} animate     - true pour une transition animée, false pour immédiat
     * @param {boolean} [center=true] - true pour centrer la carte sur le personnage
     */
    function positionCharacter(levelNumber, animate, center = true) {
        const character = document.getElementById('character');
        if (!character) return;
        const clamped = Math.max(1, Math.min(TOTAL_LEVELS, Number(levelNumber) || 1));
        activeCharacterLevel = clamped;
        const { x, y } = levelCoords(clamped);

        if (characterMoveTimer) {
            clearTimeout(characterMoveTimer);
            characterMoveTimer = null;
        }

        if (animate) {
            // Petit délai pour que la modale se ferme et que la transition CSS + caméra s'animent ensemble
            characterMoveTimer = setTimeout(() => {
                characterMoveTimer = null;
                character.style.left = x + '%';
                character.style.top  = y + 'px';
                if (center !== false) scrollToLevel(clamped, true);
            }, 120);
        } else {
            // Placement immédiat (ex: au chargement de la page)
            character.style.left = x + '%';
            character.style.top  = y + 'px';
            if (center !== false) scrollToLevel(clamped, false);
        }
    }

    /**
     * Fait défiler la piste pour centrer verticalement le personnage (et son
     * niveau) dans la zone visible sous l'en-tête.
     */
    function scrollToLevel(levelNumber, smooth) {
        const viewport = document.getElementById('level-map-viewport');
        if (!viewport) return;
        const clamped = Math.max(1, Math.min(TOTAL_LEVELS, Number(levelNumber) || 1));
        const { y } = levelCoords(clamped);
        // Légèrement sous le milieu (52%) car le personnage se tient au-dessus du point y et le header est en haut
        const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        const target = Math.max(0, Math.min(maxScroll, y - viewport.clientHeight * 0.52));
        viewport.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
    }

    // Bouton discret « Recentrer » affiché uniquement si l'élève a scrollé loin du personnage
    (function initMapRecenterControl() {
        const viewport = document.getElementById('level-map-viewport');
        if (!viewport) return;
        let recenterBtn = document.getElementById('map-recenter-btn');
        if (!recenterBtn) {
            recenterBtn = document.createElement('button');
            recenterBtn.type = 'button';
            recenterBtn.id = 'map-recenter-btn';
            recenterBtn.className = 'map-recenter-btn';
            recenterBtn.hidden = true;
            recenterBtn.setAttribute('aria-label', 'Recentrer la carte sur mon personnage');
            recenterBtn.innerHTML = `${eqIcon('compass', 15, 'gold')}<span>Recentrer</span>`;
            recenterBtn.addEventListener('click', () => {
                scrollToLevel(activeCharacterLevel, true);
            });
            document.body.appendChild(recenterBtn);
        }
        const updateVisibility = () => {
            const { y } = levelCoords(activeCharacterLevel);
            const idealTop = Math.max(0, y - viewport.clientHeight * 0.52);
            const dist = Math.abs(viewport.scrollTop - idealTop);
            recenterBtn.hidden = dist < Math.max(180, viewport.clientHeight * 0.35);
        };
        viewport.addEventListener('scroll', updateVisibility, { passive: true });
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                scrollToLevel(activeCharacterLevel, false);
                updateVisibility();
            }, 120);
        });
    })();

    /**
     * Met à jour l'apparence visuelle de tous les boutons de niveau.
     * Appelée à chaque modification de la progression (chargement + après un niveau).
     * Optimisé avec levelButtonsCache (évite 100 querySelector à chaque appel).
     *
     * @param {object} progress - Objet progression complet
     * @param {{animateCharacter?: boolean, center?: boolean}} [opts]
     */
    function renderLevels(progress, opts = {}) {
        const currentLevel = findCurrentLevel(progress); // Trouve le niveau courant

        for (let i = 1; i <= TOTAL_LEVELS; i++) {
            const entry = levelButtonsCache[i];
            if (!entry || !entry.btn) continue;
            const { btn, starsDisplay } = entry;
            const data = progress.levels[i];

            // Réinitialise toutes les classes d'état avant de les réassigner
            btn.classList.remove('locked', 'active', 'completed', 'selected');
            btn.disabled = false;

            if (!data.unlocked) {
                // Niveau verrouillé : grisé, non cliquable
                btn.classList.add('locked');
                btn.disabled = true;
                if (starsDisplay) starsDisplay.innerHTML = eqIcon('lock', 12, 'muted');
            } else if (data.stars > 0) {
                // Niveau terminé avec étoiles : affiche les étoiles gagnées
                btn.classList.add('completed');
                if (starsDisplay) starsDisplay.innerHTML = renderStars(data.stars);
            } else {
                // Niveau débloqué mais pas encore terminé
                if (i === currentLevel) btn.classList.add('active'); // Niveau en cours
                if (starsDisplay) starsDisplay.innerHTML = ''; // Pas d'étoiles
            }
        }

        // Positionne le personnage sur le niveau courant et suit avec la caméra
        positionCharacter(currentLevel, Boolean(opts.animateCharacter), opts.center !== false);
    }

    /* --- Chargement initial de la progression (asynchrone) --- */

    // On affiche d'abord la progression par défaut pour éviter un écran vide
    let progress = getDefaultProgress();

    // Puis on charge la vraie progression (depuis localStorage ou l'API)
    loadProgress().then(loaded => {
        progress = loaded;
        renderLevels(progress); // Met à jour l'affichage avec les données réelles
        // Défile jusqu'au niveau courant avec stabilisation rAF
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => scrollToLevel(findCurrentLevel(progress), false));
            });
        } else {
            scrollToLevel(findCurrentLevel(progress), false);
        }
    }).catch(err => {
        console.warn('[map] Impossible de charger la progression.', err);
        renderLevels(progress);
    });

    /* --- Gestion de la modale de résultat de niveau --- */

    /**
     * Stocke le numéro du niveau dont la modale est ouverte, et l'état de
     * la tentative en cours (mode quiz réel uniquement — voir carteSubject).
     * null si aucune modale n'est ouverte.
     *
     * Flux unifié avec le dashboard (v1.18) : la question est récupérée via
     * AiProvider.fetchQuestion() — serveur (Make) si configuré, sinon repli
     * local — et la correction passe par AiProvider.submitAnswer(), qui
     * interroge le serveur quand la question vient de l'IA (la bonne réponse
     * ne transite alors jamais dans le navigateur avant la soumission).
     * `checking` vaut 'loading' pendant la génération, true pendant la
     * correction. `lesson`/`questionId` sont remplis quand la question arrive.
     */
    let currentModalLevel = null;
    let currentAttempt = null;
    const modal = document.getElementById('level-modal');
    const quizZone = document.getElementById('modal-quiz-zone');
    const starsZone = document.getElementById('modal-stars-zone');
    const effectiveSubjectId = carteSubject ? carteSubject.id : (MATIERE_TO_SUBJECT_ID[subject] || subject);

    // Contrôleur de chronomètre dédié à map.php (fonctionne sur TOUS les exercices & réessais)
    const mapTimer = (typeof QuizTimer !== 'undefined')
        ? QuizTimer.create({
            containerId: 'map-chrono-bar-container',
            onExpire: () => _mapSubmitQuiz(GameRules.TIMEOUT_ANSWER),
        })
        : null;

    function stopMapTimer() {
        if (mapTimer) mapTimer.stop();
    }

    function getMapRemainingTime() {
        return mapTimer ? mapTimer.getRemaining() : 0;
    }

    function commitPendingMapVictoryIfNeeded() {
        if (currentAttempt && currentAttempt.answered && currentAttempt.isCorrect && !currentAttempt._committed && currentModalLevel) {
            const starsNow = starsFromAttempts(currentAttempt.attempts, currentAttempt.usedShield);
            unlockNextAndSave(starsNow, currentAttempt);
        }
    }

    window.addEventListener('pagehide', stopMapTimer);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal && !modal.hidden) {
            commitPendingMapVictoryIfNeeded();
            stopMapTimer();
            modal.hidden = true;
            positionCharacter(findCurrentLevel(progress), true);
        }
    });

    function starsFromAttempts(attempts, usedShield = false) {
        return GameRules.starsFor(attempts, usedShield);
    }

    /**
     * Débloque le niveau suivant et sauvegarde.
     */
    function unlockNextAndSave(starsEarned, attempt = null, { skipRewards = false } = {}) {
        stopMapTimer();
        if (attempt) {
            if (attempt._committed) return { isFirstSuccess: false, xpGained: 0, coinsGained: 0, scoreGained: 0, multiplier: 1, streak: 0 };
            attempt._committed = true;
        }
        const clampedStars = Math.max(0, Math.min(3, parseInt(starsEarned, 10) || 0));
        const isFirstSuccess = !skipRewards && progress.levels[currentModalLevel].stars === 0 && clampedStars > 0;
        if (clampedStars > progress.levels[currentModalLevel].stars) {
            progress.levels[currentModalLevel].stars = clampedStars;
        }
        if (currentModalLevel + 1 <= TOTAL_LEVELS) {
            progress.levels[currentModalLevel + 1].unlocked = true;
        }

        // Une fois le niveau terminé avec succès (1★, 2★ ou 3★), on réinitialise le compteur
        // d'échecs persistés : l'anti-triche reste actif si l'élève recharge en cours de tentative
        // ratée, mais il peut désormais rejouer un niveau réussi à 1★/2★ pour viser 3★ sur une nouvelle question.
        if (clampedStars > 0 && typeof DB !== 'undefined' && typeof DB.clearLevelAttempt === 'function') {
            DB.clearLevelAttempt(effectiveSubjectId, niveauActuel, currentModalLevel - 1);
        }

        // Anti-farm : ne comptabilise la victoire de série et les quêtes que lors de la première réussite
        const curStreak = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0, maxCombo: 0 };
        const streakRes = isFirstSuccess && typeof DB !== 'undefined' && DB.recordLevelVictory
            ? DB.recordLevelVictory()
            : { streak: curStreak.count || 0, combo: curStreak.combo || 0, maxCombo: curStreak.maxCombo || 0, multiplier: (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier() : 1.0 };
        const mult = (streakRes && streakRes.multiplier) || ((typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier() : 1.0);
        renderMapHeaderStreak();

        let xpGained = 0;
        let coinsGained = 0;
        let scoreGained = 0;
        let usedDoubleXp = false;
        let usedDoubleCoins = false;

        if (isFirstSuccess) {
            const rewards = (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function')
                ? AdminStore.getRewardsConfig()
                : GameRules.DEFAULT_REWARDS;
            const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
                ? AdminStore.getSiteConfig()
                : null;

            const boostersOn = !siteCfg || siteCfg.enableBoosters !== false;
            if (boostersOn && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(GameRules.DOUBLE_XP_ID)) {
                usedDoubleXp = DB.useBooster(GameRules.DOUBLE_XP_ID);
                if (usedDoubleXp && typeof showNotification === 'function') {
                    showNotification('Potion Double XP consommée : XP doublée !', 'success');
                }
            }

            const doubleCoinsId = GameRules.DOUBLE_COINS_ID || 'boost-coins';
            if (boostersOn && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(doubleCoinsId)) {
                usedDoubleCoins = DB.useBooster(doubleCoinsId);
                if (usedDoubleCoins && typeof showNotification === 'function') {
                    showNotification('Élixir de Fortune consommé : pièces doublées !', 'success');
                }
            }

            const gains = GameRules.computeLevelRewards({
                stars: clampedStars,
                multiplier: mult,
                chronoEnabled: (typeof QuizTimer !== 'undefined') ? QuizTimer.isEnabled() : (getOption('modeChrono') === 'true'),
                timeRemaining: getMapRemainingTime(),
                chronoDuration: (attempt && attempt.chronoDuration) || ((typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45),
                doubleXp: usedDoubleXp,
                doubleCoins: usedDoubleCoins,
                rewards,
                siteXpMultiplier: siteCfg ? siteCfg.xpMultiplier : 1,
                siteCoinMultiplier: siteCfg ? siteCfg.coinMultiplier : 1,
            });
            const evMultMap = getActiveEventMultipliers(typeof matiereActuelle !== 'undefined' ? matiereActuelle : '');
            xpGained = Math.round(gains.xp * evMultMap.xpMult);
            coinsGained = Math.round(gains.coins * evMultMap.coinsMult);
            scoreGained = gains.score;
            const currentScore = parseInt(getOption('dash_total_score') || '0', 10);
            saveOption('dash_total_score', String(currentScore + scoreGained));

            const currentXp = parseInt(getOption('dash_xp') || '0', 10);
            const currentCoins = parseInt(getOption('dash_coins') || String(getStartingCoinsSafe()), 10);
            saveOption('dash_xp', String(currentXp + xpGained));
            saveOption('dash_coins', String(currentCoins + coinsGained));
        }

        saveProgress(progress);
        renderLevels(progress, { animateCharacter: true, center: true });

        if (clampedStars > 0 && !skipRewards) {
            Celebrate.confetti();
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
                AudioManager.playSfx('victory');
            }
            if (isFirstSuccess) {
                DailyQuests.track(GameRules.questDelta({
                    stars: clampedStars,
                    attempts: attempt ? attempt.attempts : 0,
                    xp: xpGained,
                }));
            }
            const usedShield = Boolean(attempt && attempt.usedShield);
            if (typeof window.checkBadges === 'function') {
                window.checkBadges({
                    justCompletedLevel: isFirstSuccess,
                    starsEarned: clampedStars,
                    justAnsweredFirstTry: isFirstSuccess && clampedStars === 3,
                    subjectId: effectiveSubjectId,
                    usedDoubleXp: usedDoubleXp,
                    usedDoubleCoins: usedDoubleCoins,
                    usedShield: usedShield,
                    usedBooster: usedDoubleXp ? 'boost-xp' : (usedDoubleCoins ? 'boost-coins' : (usedShield ? 'boost-shield' : null)),
                    boosterId: usedDoubleXp ? 'boost-xp' : (usedDoubleCoins ? 'boost-coins' : (usedShield ? 'boost-shield' : null)),
                    streakCount: streakRes.streak,
                    comboCount: streakRes.combo,
                    maxCombo: streakRes.maxCombo,
                });
            }
        }
        return { isFirstSuccess, xpGained, coinsGained, scoreGained, multiplier: mult, streak: streakRes.streak };
    }

    /** Charge une nouvelle question via AiProvider (Multi-IA + AdaptiveEngine local + Personas). */
    async function loadQuestionForAttempt(attempt, levelNumber, { excludeProviderId = null, excludePersonaId = null } = {}) {
        const idx = levelNumber - 1;
        const initialSlot = (carteSubject && carteSubject.lessons[idx]) ? carteSubject.lessons[idx] : null;
        if ((!initialSlot || !initialSlot.bankId) && typeof refreshServerBankQuestions === 'function') {
            const added = await refreshServerBankQuestions(effectiveSubjectId, niveauActuel, filiereActuelle);
            if (added > 0) {
                DASH_SUBJECTS = getEffectiveSubjects(niveauActuel, filiereActuelle);
                const refreshed = DASH_SUBJECTS.find(s => s.id === effectiveSubjectId);
                if (refreshed) carteSubject = refreshed;
            }
        }
        const duration = (typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45;
        attempt.chronoDuration = duration;
        try {
            const rawSlot = (attempt.salt === 0 && carteSubject && carteSubject.lessons[idx]) ? carteSubject.lessons[idx] : null;
            const fetched = await AiProvider.fetchQuestion(effectiveSubjectId, idx, niveauActuel, {
                variant: attempt.variant,
                salt: attempt.salt,
                subject: carteSubject,
                subjectName: carteSubject ? carteSubject.name : subject,
                localLesson: (rawSlot && !rawSlot._lazyPlaceholder && rawSlot.q) ? rawSlot : null,
                excludeSignatures: attempt.failedSignatures || [],
                excludeProviderId,
                excludePersonaId,
                afterFailure: (attempt.salt || 0) > 0,
            });
            if (currentAttempt !== attempt || currentModalLevel !== levelNumber || modal.hidden) return;
            attempt.lesson = fetched.lesson;
            attempt.questionId = fetched.questionId || null;
            attempt.source = fetched.source || 'local';
            attempt.providerId = fetched.providerId || null;
            attempt.providerName = fetched.providerName || '';
            attempt.aiAgent = fetched.aiAgent || (fetched.lesson && fetched.lesson.aiAgent) || null;
            attempt.difficultyTier = fetched.difficultyTier || 'standard';
            attempt.tierInfo = fetched.tierInfo || null;
            attempt.signature = fetched.signature || (typeof QuestionBank !== 'undefined' && QuestionBank.questionSignature ? QuestionBank.questionSignature(fetched.lesson) : '');
            attempt.checking = false;
            renderModalQuiz();
        } catch (err) {
            console.warn('[map] Récupération de question échouée, repli local.', err);
            if (currentAttempt !== attempt || currentModalLevel !== levelNumber || modal.hidden) return;
            if (typeof QuestionBank === 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
                await window.ensureFallbackQuestionBank();
            }
            const cleanLessons = (carteSubject && Array.isArray(carteSubject.lessons))
                ? carteSubject.lessons.filter(l => l && !l._lazyPlaceholder && l.q)
                : [];
            const fallbackSubject = carteSubject ? { ...carteSubject, lessons: cleanLessons } : carteSubject;
            const fallback = (typeof AdaptiveEngine !== 'undefined' && AdaptiveEngine.pickLocalQuestion)
                ? AdaptiveEngine.pickLocalQuestion({
                    subject: fallbackSubject,
                    subjectId: effectiveSubjectId,
                    levelIndex: idx,
                    niveau: niveauActuel,
                    salt: attempt.salt,
                    excludeSignatures: attempt.failedSignatures || [],
                })
                : { lesson: cleanLessons[idx] || cleanLessons[0] || null, signature: '', source: 'local', providerName: 'Banque locale', difficultyTier: 'standard' };
            attempt.lesson = fallback.lesson;
            attempt.questionId = null;
            attempt.source = 'local';
            attempt.providerName = fallback.providerName || 'Banque locale';
            attempt.difficultyTier = fallback.difficultyTier || 'standard';
            attempt.tierInfo = fallback.tierInfo || null;
            attempt.signature = fallback.signature || '';
            attempt.checking = false;
            renderModalQuiz();
        }
    }

    /** Rendu de la question courante dans #modal-quiz-zone (mode quiz réel). */
    function renderModalQuiz() {
        const { submitted, answered, isCorrect, checking, lesson } = currentAttempt;
        const metaEl     = document.getElementById('modal-quiz-meta');
        const questionEl = document.getElementById('modal-quiz-question');
        const body       = document.getElementById('modal-quiz-body');
        const feedbackEl = document.getElementById('modal-quiz-feedback');
        const actionsEl  = document.getElementById('modal-quiz-actions');
        const reportEl   = document.getElementById('modal-quiz-report-slot');

        const chronoEnabled = (typeof QuizTimer !== 'undefined') ? QuizTimer.isEnabled() : (getOption('modeChrono') === 'true');
        const chronoDuration = (typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45;
        let chronoBarEl = document.getElementById('map-chrono-bar-container');

        /* --- État « génération en cours » --- */
        if (checking === 'loading' || !lesson) {
            stopMapTimer();
            if (chronoBarEl) chronoBarEl.remove();
            const oldComboBar = document.getElementById('map-combo-bar-container');
            if (oldComboBar) oldComboBar.remove();
            if (metaEl) metaEl.innerHTML = '';
            delete body.dataset.renderedLessonKey;
            questionEl.textContent = 'Génération de la question…';
            body.innerHTML = `<div class="dash-feedback">${eqIcon('hourglass', 15, 'gold')} Préparation d'une question adaptée pour le niveau ${currentModalLevel}…</div>`;
            feedbackEl.innerHTML = '';
            if (reportEl) reportEl.innerHTML = '';
            actionsEl.innerHTML = `<button type="button" class="dash-btn-ghost" id="modal-quiz-cancel">Annuler</button>`;
            document.getElementById('modal-quiz-cancel').addEventListener('click', () => {
                stopMapTimer();
                modal.hidden = true;
                positionCharacter(findCurrentLevel(progress), true);
            });
            return;
        }

        // Bandeau méta : étoiles max en jeu (anti-triche) + palier adaptatif / IA
        if (metaEl) {
            metaEl.innerHTML = renderQuizMetaStripHtml(currentAttempt);
        }

        // Barre visuelle d'Énergie Combo (⚡) et rappel Série (🔥)
        const streakData = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0 };
        const comboCount = streakData.combo || 0;
        const multiplier = (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier(comboCount) : 1.0;

        let comboBarEl = document.getElementById('map-combo-bar-container');
        if (!comboBarEl) {
            comboBarEl = document.createElement('div');
            comboBarEl.id = 'map-combo-bar-container';
            questionEl.parentNode.insertBefore(comboBarEl, questionEl);
        }
        comboBarEl.innerHTML = renderQuizComboBarHtml(streakData);

        // Barre de chronomètre unifiée (créée / mise à jour proprement à chaque exercice)
        if (chronoEnabled && !answered && !checking) {
            if (!chronoBarEl && typeof QuizTimer !== 'undefined') {
                const wrapper = document.createElement('div');
                wrapper.innerHTML = QuizTimer.renderBarHtml('map-chrono-bar-container', chronoDuration).trim();
                chronoBarEl = wrapper.firstElementChild;
                questionEl.parentNode.insertBefore(chronoBarEl, comboBarEl);
            }
        } else if (chronoBarEl) {
            chronoBarEl.remove();
        }

        const lessonKey = [currentModalLevel, currentAttempt.salt, currentAttempt.variant, currentAttempt.signature || lesson.q].join('::');
        const needsRender = (body.dataset.renderedLessonKey !== lessonKey);

        if (needsRender) {
            questionEl.textContent = lesson.q;
            body.innerHTML = QuizEngine.renderBody(lesson);
            body.dataset.renderedLessonKey = lessonKey;
        }

        const hintSlot = document.getElementById('modal-quiz-hint-slot');
        const showHints = getSiteConfigSafe().showHintsInQuiz !== false;
        const hintText = showHints ? getLessonHint(lesson, effectiveSubjectId) : '';

        if (!answered && !checking) {
            if (hintSlot) {
                hintSlot.innerHTML = hintText ? `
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
            }
            feedbackEl.innerHTML = '';
            if (reportEl) reportEl.innerHTML = '';
            actionsEl.innerHTML = `<button type="button" class="dash-btn-ghost" id="modal-quiz-cancel">Annuler</button>`;
            document.getElementById('modal-quiz-cancel').addEventListener('click', () => {
                stopMapTimer();
                modal.hidden = true;
                positionCharacter(findCurrentLevel(progress), true);
            });
            if (needsRender) {
                QuizEngine.bind(body, lesson, currentAttempt, _mapSubmitQuiz);
                // Démarre un chronomètre neuf pour CHAQUE exercice et CHAQUE réessai !
                if (chronoEnabled && mapTimer) {
                    let effectiveDuration = chronoDuration;
                    const extraTimeId = (typeof GameRules !== 'undefined' && GameRules.EXTRA_TIME_ID) ? GameRules.EXTRA_TIME_ID : 'boost-time';
                    const extraSec = (typeof GameRules !== 'undefined' && typeof GameRules.getExtraTimeBonusSeconds === 'function')
                        ? GameRules.getExtraTimeBonusSeconds()
                        : ((typeof GameRules !== 'undefined' && GameRules.EXTRA_TIME_BONUS_S) ? GameRules.EXTRA_TIME_BONUS_S : 15);
                    const mapBoostersOn = getSiteConfigSafe().enableBoosters !== false;
                    if (mapBoostersOn && !currentAttempt.usedExtraTime && typeof DB !== 'undefined' && DB.hasBooster && DB.hasBooster(extraTimeId) && DB.useBooster(extraTimeId)) {
                        currentAttempt.usedExtraTime = true;
                        effectiveDuration += extraSec;
                        currentAttempt.chronoDuration = effectiveDuration;
                        showNotification(`Sablier Temporel consommé : +${extraSec}s ajoutées au chrono !`, 'info');
                    }
                    mapTimer.start(effectiveDuration);
                }
            }
        } else if (checking) {
            if (hintSlot) hintSlot.innerHTML = '';
            stopMapTimer();
            QuizEngine.freeze(body, lesson, submitted);
            feedbackEl.innerHTML = `<div class="dash-feedback" role="status" aria-live="polite">Correction en cours…</div>`;
            actionsEl.innerHTML = '';
        } else {
            if (hintSlot) hintSlot.innerHTML = '';
            stopMapTimer();
            QuizEngine.reveal(body, lesson, submitted);
            const multTag = (getSiteConfigSafe().showStreakAndCombo !== false && multiplier > 1.0) ? `<span class="dash-combo-tag">x${multiplier.toFixed(1)}</span> ` : '';
            const showExpMap = getSiteConfigSafe().showExplanationsAfterAnswer !== false;
            const expText = showExpMap ? (currentAttempt.explanation || (lesson ? lesson.exp : '') || '') : '';
            feedbackEl.innerHTML = `
                <div class="dash-feedback ${isCorrect ? 'ok' : 'ko'}">
                    <div class="dash-feedback-badge">${isCorrect ? `${eqIcon('check', 16, 'emerald')} Bonne réponse ! ${multTag}` : `${eqIcon('close', 16, 'danger')} Pas tout à fait... (une nouvelle question te sera proposée)`}</div>
                    ${expText ? `
                        <div class="dash-feedback-exp">
                            <div class="dash-feedback-exp-title">${eqIcon('bookOpen', 15, 'cyan')} Explication &amp; Règle de cours :</div>
                            <div class="dash-feedback-exp-content">${escapeHtml(expText)}</div>
                        </div>
                    ` : ''}
                </div>`;

            if (isCorrect) {
                const starsNow = starsFromAttempts(currentAttempt.attempts, currentAttempt.usedShield);
                actionsEl.innerHTML = `<button type="button" class="dash-btn-primary" id="modal-quiz-continue">Continuer (${eqStars(starsNow, 3, 14)})</button>`;
                document.getElementById('modal-quiz-continue').addEventListener('click', () => {
                    const res = unlockNextAndSave(starsNow, currentAttempt);
                    modal.hidden = true;
                    showNotification(`Niveau réussi (${starsNow}/3 étoiles)${res.isFirstSuccess ? ` · +${res.xpGained} XP ${res.multiplier > 1.0 ? `[x${res.multiplier}] ` : ''}, +${res.coinsGained} pièces, +${res.scoreGained} pts` : ''}`);
                }, { once: true });
            } else {
                actionsEl.innerHTML = `
                    <button type="button" class="dash-btn-ghost" id="modal-quiz-quit">Quitter</button>
                    <button type="button" class="dash-btn-primary" id="modal-quiz-retry">${eqIcon('refresh', 15)} Réessayer (nouvelle question)</button>`;
                document.getElementById('modal-quiz-quit').addEventListener('click', () => {
                    stopMapTimer();
                    modal.hidden = true;
                    positionCharacter(findCurrentLevel(progress), true);
                });
                document.getElementById('modal-quiz-retry').addEventListener('click', async () => {
                    stopMapTimer();
                    delete body.dataset.renderedLessonKey;
                    const prevProviderId = currentAttempt.providerId;
                    const prevPersonaId = currentAttempt.aiAgent ? currentAttempt.aiAgent.id : null;
                    const nextVariant = QuizSession.nextVariant(currentAttempt.variant);
                    QuizSession.resetForRetry(currentAttempt, nextVariant);
                    renderModalQuiz();
                    await loadQuestionForAttempt(currentAttempt, currentModalLevel, { excludeProviderId: prevProviderId, excludePersonaId: prevPersonaId });
                });
            }
        }

        if (reportEl) {
            const allowReport = getSiteConfigSafe().allowQuestionReporting !== false;
            if (lesson && lesson.q && allowReport && !checking) {
                reportEl.innerHTML = `<button type="button" class="dash-quiz-report-btn" id="modal-quiz-report-btn" title="Signaler une erreur sur cette question">🚩 Signaler un problème</button>`;
                const reportBtn = document.getElementById('modal-quiz-report-btn');
                if (reportBtn) reportBtn.addEventListener('click', _mapReportQuestion);
            } else {
                reportEl.innerHTML = '';
            }
        }
    }

    async function _mapReportQuestion() {
        if (!currentAttempt || !currentAttempt.lesson) return;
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
            const lesson = currentAttempt.lesson;
            await window.EduSync.postApi('quiz.php', {
                action: 'report_question',
                questionId: (lesson && lesson.bankId) || currentAttempt.bankId || (Number.isInteger(currentAttempt.questionId) ? currentAttempt.questionId : null),
                matiereId: effectiveSubjectId || '',
                niveau: niveauActuel || '',
                questionText: String(lesson.q || '').slice(0, 300),
                motif,
                commentaire: String(commentaire || '').slice(0, 600),
            });
            showNotification('Merci ! Ton signalement a été transmis aux enseignants.');
        } catch (err) {
            showNotification((err && err.message) || 'Impossible d\'envoyer le signalement.', 'error');
        }
    }

    async function _mapSubmitQuiz(rawAnswer) {
        stopMapTimer();
        const attempt = currentAttempt;
        if (!attempt) return;
        const res = await QuizSession.submit(attempt, rawAnswer, {
            render: renderModalQuiz,
            isStale: () => currentAttempt !== attempt || modal.hidden,
            subjectId: effectiveSubjectId,
            niveau: niveauActuel,
            levelIndex: currentModalLevel - 1,
            chronoDuration: attempt.chronoDuration || (typeof QuizTimer !== 'undefined' ? QuizTimer.getConfiguredDuration() : 45),
        });
        if (res) renderMapHeaderStreak();
    }

    const levelTrackEl = document.getElementById('level-track');
    if (levelTrackEl) {
        levelTrackEl.addEventListener('click', (e) => {
            const btn = e.target.closest('.level-dot');
            if (!btn || btn.classList.contains('locked')) return;
            currentModalLevel = parseInt(btn.dataset.level, 10);
            positionCharacter(currentModalLevel, true);

            const skinPop = document.getElementById('mapSkinPopover');
            if (skinPop && !skinPop.hidden) {
                skinPop.hidden = true;
                const skinTrigger = document.getElementById('mapSkinBtn');
                if (skinTrigger) skinTrigger.setAttribute('aria-expanded', 'false');
            }

            if (!modal) return;
            const openedLesson = (carteSubject && Array.isArray(carteSubject.lessons)) ? carteSubject.lessons[currentModalLevel - 1] : null;
            const seqTotalCount = (carteSubject && Array.isArray(carteSubject.sequences)) ? carteSubject.sequences.length : 0;
            const titleStr = (openedLesson && openedLesson.sequenceTitle)
                ? `Niveau ${currentModalLevel} · Séq. ${openedLesson.sequenceIndex}${seqTotalCount ? '/' + seqTotalCount : ''} — ${_seqLabel(openedLesson.sequenceTitle)}`
                : ('Niveau ' + currentModalLevel);
            document.getElementById('modal-title').textContent = titleStr;
            stopMapTimer();

            if (carteSubject && carteSubject.lessons[currentModalLevel - 1]) {
                const mapBody = document.getElementById('modal-quiz-body');
                if (mapBody) delete mapBody.dataset.renderedLessonKey;
                quizZone.hidden = false;
                starsZone.hidden = true;

                // Recharge l'historique anti-triche persisté pour ce niveau.
                // Migration transparente : si ce niveau était déjà réussi (1★/2★) avec un ancien
                // bloc d'échecs non effacé (schema < 2), on le nettoie pour permettre un réessai à 3★.
                let persisted = (typeof DB !== 'undefined' && typeof DB.getLevelAttempt === 'function')
                    ? DB.getLevelAttempt(effectiveSubjectId, niveauActuel, currentModalLevel - 1)
                    : { fails: 0, usedShield: false, questionSalt: 0, failedSignatures: [] };
                const alreadyCompletedStars = (progress && progress.levels && progress.levels[currentModalLevel])
                    ? (parseInt(progress.levels[currentModalLevel].stars, 10) || 0)
                    : 0;
                if (alreadyCompletedStars > 0 && persisted.fails > 0 && persisted.schema !== 2) {
                    if (typeof DB !== 'undefined' && typeof DB.clearLevelAttempt === 'function') {
                        DB.clearLevelAttempt(effectiveSubjectId, niveauActuel, currentModalLevel - 1);
                    }
                    persisted = { fails: 0, usedShield: false, questionSalt: (persisted.questionSalt || 0) + 1, failedSignatures: persisted.failedSignatures || [] };
                }

                const requestedLevel = currentModalLevel;
                const initialSalt = (alreadyCompletedStars > 0 && !(persisted.questionSalt > 0))
                    ? (1 + Math.floor(Math.random() * 12))
                    : (persisted.questionSalt || 0);
                const initialVariant = initialSalt > 0
                    ? (initialSalt % 3)
                    : Math.floor(Math.random() * 3);

                currentAttempt = QuizSession.createAttempt({
                    attempts: persisted.fails || 0,
                    usedShield: Boolean(persisted.usedShield),
                    variant: initialVariant,
                    salt: initialSalt,
                    failedSignatures: Array.isArray(persisted.failedSignatures) ? persisted.failedSignatures.slice() : [],
                    checking: 'loading',
                    chronoDuration: (typeof QuizTimer !== 'undefined') ? QuizTimer.getConfiguredDuration() : 45,
                });
                const attempt = currentAttempt;
                modal.hidden = false;
                renderModalQuiz();
                loadQuestionForAttempt(attempt, requestedLevel);
            } else {
                quizZone.hidden = true;
                starsZone.hidden = false;
                modal.hidden = false;
            }
        });
    }

    document.querySelectorAll('.star-choice').forEach(btn => {
        btn.addEventListener('click', () => {
            if (!currentModalLevel) return;
            // Anti-triche : interdit la validation libre si ce niveau possède un vrai quiz
            if (carteSubject && Array.isArray(carteSubject.lessons) && carteSubject.lessons[currentModalLevel - 1]) {
                return;
            }
            const stars = Math.min(3, Math.max(0, parseInt(btn.dataset.stars, 10) || 0));
            unlockNextAndSave(stars, null, { skipRewards: true });
            modal.hidden = true;
            showNotification('Progression sauvegardée.');
        });
    });

    const closeBtn = document.getElementById('modal-close');
    if (closeBtn) closeBtn.addEventListener('click', () => {
        commitPendingMapVictoryIfNeeded();
        stopMapTimer();
        modal.hidden = true;
        positionCharacter(findCurrentLevel(progress), true);
    });

    // Synchronisation sur place lorsque les Options sont modifiées depuis la carte
    window.addEventListener('eduquest:options-updated', () => {
        const nextNiv = currentNiveau();
        const nextFil = currentFiliere(nextNiv);
        const gradeChanged = nextNiv !== niveauActuel || nextFil !== filiereActuelle;
        if (!gradeChanged) return;
        niveauActuel = nextNiv;
        filiereActuelle = nextFil;
        updateMapGradeBadge();
        DASH_SUBJECTS = getEffectiveSubjects(niveauActuel, filiereActuelle);
        const refreshedSubject = DASH_SUBJECTS.find(s => (carteSubject && s.id === carteSubject.id) || s.name === subject);
        if (!refreshedSubject) {
            if (typeof window._closeOptionsModal === 'function') window._closeOptionsModal();
            triggerExpulsionToDashboard(`« ${subject} » ne fait pas partie du programme de ${niveauLabel}. Retour vers le tableau de bord…`);
            return;
        }
        carteSubject = refreshedSubject;
        loadProgress().then(loaded => {
            progress = loaded;
            renderLevels(progress);
        }).catch(() => {});
    });

    // Resynchronisation de la progression uniquement lors d'un retour BFCache
    window.addEventListener('pageshow', (e) => {
        if (!e || !e.persisted) return;
        loadProgress().then(loaded => {
            progress = loaded;
            renderLevels(progress);
        }).catch(() => {});
    });

    const backBtn = document.querySelector('.back-button');
    if (backBtn) {
        backBtn.addEventListener('click', (e) => {
            stopMapTimer();
            if (window.history.length > 1 && document.referrer && document.referrer.includes('dashboard.php')) {
                e.preventDefault();
                window.history.back();
            }
        });
    }
}

