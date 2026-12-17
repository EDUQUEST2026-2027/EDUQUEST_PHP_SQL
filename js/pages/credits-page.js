/* =============================================================================
   JS/PAGES/CREDITS-PAGE.JS — EDUQUEST — Rendu dynamique de la page credits.php
   Sorti du bloc <script> inline de credits.php (lot 8, V-14 : préparation
   d'une CSP sans 'unsafe-inline'). Comportement inchangé.
   ============================================================================= */
(function() {
    const grid = document.getElementById('creatorsGrid');
    if (!grid) return;

    // N'afficher les raccourcis d'édition Admin que pour un administrateur vérifié
    const isAdmin = (window.DB && typeof window.DB.verifyAdminSession === 'function') ?
        window.DB.verifyAdminSession().ok :
        Boolean(window.DB && window.DB.getCurrentUser && (window.DB.getCurrentUser() || {}).role === 'admin');
    if (isAdmin) {
        const topBtn = document.getElementById('creditsAdminTopBtn');
        const bannerBtn = document.getElementById('creditsAdminBannerBtn');
        if (topBtn) topBtn.hidden = false;
        if (bannerBtn) bannerBtn.hidden = false;
    }

    const FALLBACK_CREDITS = {
        studioName: 'EDUQUEST',
        tagline: 'Apprendre en s’amusant',
        extraNote: 'Site conçu et développé avec passion pour la réussite scolaire de la 6e au BTS.',
        team: [{
                id: 'clement-amisse',
                name: 'Clément Amisse',
                role: 'Créateur & Développeur',
                bio: 'Conception, développement et architecture globale d’EDUQUEST.',
                avatar: 'Image/team/clement-amisse.jpg',
                github: '',
                links: ''
            },
            {
                id: 'raphael-grados',
                name: 'Raphaël Grados',
                role: 'Créateur & Développeur',
                bio: 'Architecture pédagogique, intégration technique et filières.',
                avatar: '',
                github: '',
                links: ''
            },
            {
                id: 'sacha-siegel',
                name: 'Sacha Siegel',
                role: 'Créateur & Concepteur',
                bio: 'Conception des mécaniques de jeu, logique et parcours.',
                avatar: '',
                github: '',
                links: ''
            },
            {
                id: 'francois-lucas',
                name: 'François Lucas',
                role: 'Créateur & Concepteur',
                bio: 'Conception des contenus, questions et équilibrage.',
                avatar: '',
                github: '',
                links: ''
            },
            {
                id: 'lucas-delferriere',
                name: 'Lucas Delferriere',
                role: 'Créateur & Concepteur',
                bio: 'Design interactif, expérience utilisateur et contenus.',
                avatar: '',
                github: '',
                links: ''
            },
            {
                id: 'theo-piou',
                name: 'Théo Piou',
                role: 'Créateur & Concepteur',
                bio: 'Conception pédagogique, multimédia et immersion.',
                avatar: '',
                github: '',
                links: ''
            },
            {
                id: 'aimane-toure',
                name: 'Aimane Toure',
                role: 'Créateur & Concepteur',
                bio: 'Gestion des banques de données et validation des épreuves.',
                avatar: '',
                github: '',
                links: ''
            }
        ]
    };

    /** Échappe les caractères spéciaux HTML pour prévenir toute injection XSS. */
    function escapeHTML(str) {
        return String(str || '').replace(/[&<>"']/g, m => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[m]);
    }

    /** Valide un lien externe (http/https ou domaine nu) et bloque javascript:/data:/file:. */
    function safeWebUrl(raw) {
        const s = String(raw || '').trim();
        if (!s || /^(javascript|vbscript|data|file):/i.test(s) || s.startsWith('//')) return '';
        if (/^https?:\/\/[^\s]+$/i.test(s)) return s;
        if (!s.includes(':') && /^[a-z0-9.-]+\.[a-z]{2,}(\/[^\s]*)?$/i.test(s)) return 'https://' + s;
        return '';
    }

    /** Autorise uniquement les avatars sûrs (Image/*, media.php?id=N>=1, https:// ou data:image raster). */
    function safeAvatarUrl(raw) {
        const s = String(raw || '').trim();
        if (!s || s.includes('..') || s.startsWith('//') || /^(javascript|vbscript|file):/i.test(s)) return '';
        if (/^data:/i.test(s)) {
            return /^data:image\/(png|webp|jpeg|jpg|gif);base64,[a-z0-9+/=\s]+$/i.test(s) ? s : '';
        }
        if (/^(\/?Image\/|https?:\/\/)/i.test(s)) return s;
        if (/^media\.php\?id=[1-9]\d*$/i.test(s)) return s; // image stockée en base
        return '';
    }

    const fallbackUserSvg = (window.EduIcons && typeof window.EduIcons.svg === 'function') ?
        window.EduIcons.svg('user', {
            size: 42,
            tone: 'gold'
        }) :
        '<span style="font-size:38px;">👤</span>';

    function renderCreditsPage() {
        const credits = (window.AdminStore && typeof window.AdminStore.getCredits === 'function') ?
            window.AdminStore.getCredits() : FALLBACK_CREDITS;
        const team = Array.isArray(credits.team) ? credits.team : [];

        if (credits.studioName) {
            const sbTitle = document.getElementById('studioBannerTitle');
            if (sbTitle) sbTitle.textContent = credits.studioName;
        }
        if (credits.tagline) {
            const sbTagline = document.getElementById('studioBannerTagline');
            if (sbTagline) sbTagline.textContent = credits.tagline + (credits.extraNote ? ' — ' + credits.extraNote : '');
        }

        grid.innerHTML = team.map(m => {
            const name = escapeHTML(m.name);
            const role = escapeHTML(m.role || 'Créateur');
            const bio = escapeHTML(m.bio || 'Co-créateur du projet EDUQUEST.');
            const avatar = safeAvatarUrl(m.avatar);
            const github = safeWebUrl(m.github);
            const links = safeWebUrl(m.links);

            return `
                <article class="creator-card">
                    <div class="creator-avatar-wrap">
                        <div class="creator-avatar-ring"></div>
                        <div class="creator-avatar">
                            ${avatar
                                ? `<img src="${escapeHTML(avatar)}" alt="${name}" loading="lazy" decoding="async">`
                                : fallbackUserSvg}
                        </div>
                    </div>
                    <h2 class="creator-name">${name}</h2>
                    <span class="creator-role">${role}</span>
                    <p class="creator-bio">${bio}</p>
                    ${(github || links) ? `
                        <div class="creator-links">
                            ${github ? `<a class="creator-link-btn" href="${escapeHTML(github)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ''}
                            ${links ? `<a class="creator-link-btn" href="${escapeHTML(links)}" target="_blank" rel="noopener noreferrer">Profil</a>` : ''}
                        </div>
                    ` : ''}
                </article>
            `;
        }).join('');

        // Repli sûr si une image d'avatar échoue au chargement (sans attribut onerror inline)
        grid.querySelectorAll('.creator-avatar img').forEach(img => {
            img.addEventListener('error', () => {
                if (img.parentElement) img.parentElement.innerHTML = fallbackUserSvg;
            }, {
                once: true
            });
        });
    }

    renderCreditsPage();
    // Synchronisation en direct si l'admin met à jour les photos dans un autre onglet
    window.addEventListener('storage', (ev) => {
        if (ev.key === 'eduquest_admin_data') {
            if (window.AdminStore && typeof window.AdminStore.invalidateCache === 'function') {
                window.AdminStore.invalidateCache();
            }
            renderCreditsPage();
        }
    });
})();
