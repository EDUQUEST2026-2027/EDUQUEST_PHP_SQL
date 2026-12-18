/* =============================================================================
   JS/PAGES/LEGAL-PAGE.JS — EDUQUEST — Rendu dynamique de la page legal.php
   Sorti du bloc <script> inline de legal.php (lot 8, V-14 : préparation
   d'une CSP sans 'unsafe-inline'). Comportement inchangé.
   ============================================================================= */
if (window.AudioManager && typeof window.AudioManager.init === 'function') {
    window.AudioManager.init();
}
/**
 * Alimente la page avec les crédits personnalisés (AdminStore) et
 * branche le bouton « Gérer mes cookies » sur le bandeau (cookies.js).
 */
(function initLegalPage() {
    'use strict';

    /** Échappe les entités HTML pour toute insertion dynamique via innerHTML. */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    /** Vérifie qu'une URL saisie dans les crédits n'emploie pas un schéma dangereux. */
    function isSafeUrl(raw) {
        const s = String(raw || '').trim();
        if (!s || /^(javascript|vbscript|data):/i.test(s) || s.startsWith('//')) return false;
        return /^https?:\/\//i.test(s) || !s.includes(':');
    }
    /** Met à jour le texte brut (`textContent`) d'un élément ciblé par son identifiant. */
    function text(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val || el.textContent;
    }
    const ghSvg = (window.EduIcons && typeof window.EduIcons.svg === 'function')
        ? window.EduIcons.svg('github', { size: 14, tone: 'cyan' })
        : '';

    // Crédits effectifs (avec repli si admin-store.js est indisponible)
    let c = null;
    try { c = window.AdminStore ? AdminStore.getCredits() : null; } catch { /* stockage bloqué */ }
    if (c) {
        text('legalEditeur', c.creatorName);
        text('legalDirecteur', c.creatorName);
        text('legalContact', c.contactEmail
            ? c.contactEmail + (c.website ? ' — ' + c.website : '')
            : '');
        text('legalSite', c.website || '—');
        text('legalDroitContact', c.contactEmail
            ? 'Contact pour vos données personnelles : ' + c.contactEmail + '.'
            : '');

        const parts = [];
        if (c.studioName) parts.push('<b>' + esc(c.studioName) + '</b>');
        if (c.creatorName) parts.push('Créé par ' + esc(c.creatorName));
        if (c.website && isSafeUrl(c.website)) {
            const url = /^https?:\/\//i.test(c.website) ? c.website : 'https://' + c.website;
            parts.push('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.website) + '</a>');
        }
        if (c.githubUrl && isSafeUrl(c.githubUrl)) {
            const ghUrl = /^https?:\/\//i.test(c.githubUrl) ? c.githubUrl : 'https://' + c.githubUrl;
            const ghEl = document.getElementById('legalGithub');
            if (ghEl) ghEl.innerHTML = '<a href="' + esc(ghUrl) + '" target="_blank" rel="noopener noreferrer">' + ghSvg + ' ' + esc(c.githubUrl.replace(/^https?:\/\//i, '')) + '</a>';
            parts.push('<a href="' + esc(ghUrl) + '" target="_blank" rel="noopener noreferrer">' + ghSvg + ' GitHub</a>');
        }
        if (c.contactEmail) parts.push('<a href="mailto:' + esc(c.contactEmail) + '">' + esc(c.contactEmail) + '</a>');
        let html = parts.join(' · ');
        if (c.tagline) html += (html ? ' — ' : '') + '<em>' + esc(c.tagline) + '</em>';
        if (html) {
            const el = document.getElementById('legalCredits');
            if (el) el.innerHTML = html;
        }
    }

    // Date de mise à jour de la page
    const upd = document.getElementById('legalUpdated');
    if (upd) {
        const now = new Date();
        upd.textContent = 'Dernière mise à jour : ' + now.toLocaleDateString('fr-FR', { year: 'numeric', month: 'long' })
            + ' — les personnalisations affichées proviennent du panneau d\'administration.';
    }
})();

/** Rouvre le bandeau de consentement (cookies.js écoute cet événement). */
function manageCookies() {
    window.dispatchEvent(new Event('eduquest:cookie-reopen'));
}
// Appelé par le bouton « Gérer mes cookies » (data-on-click, voir js/core/safe-actions.js).
window._manageCookies = manageCookies;
