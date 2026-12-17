/* =============================================================================
   JS/PROF/PROF-API.JS — EDUQUEST v3.2.0
   Utilitaires partagés, client API CSRF, référentiels matières/niveaux/filières
   et notifications de l'Espace Enseignant (prof.php).
   ============================================================================= */
(function () {
    'use strict';

    function esc(val) {
        return String(val ?? '').replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    function isSqlMode() {
        return Boolean(window.EduSync && window.EduSync.isSqlMode && window.EduSync.apiBase);
    }

    async function post(endpoint, payload) {
        if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
            throw new Error('Mode SQL requis : vérifiez la connexion au serveur MySQL.');
        }
        return window.EduSync.postApi(endpoint, payload || {});
    }

    function toast(msg, kind) {
        const el = document.getElementById('prfToast');
        if (!el) return;
        el.textContent = String(msg || '');
        el.className = 'prf-toast show' + (kind === 'ok' ? ' ok' : kind === 'err' ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(function () { el.className = 'prf-toast'; }, 3400);
    }

    function fmtDate(iso, withTime) {
        if (!iso) return '—';
        const norm = String(iso).includes('T') ? String(iso) : String(iso).replace(' ', 'T');
        const d = new Date(norm);
        if (isNaN(d.getTime())) return String(iso);
        return withTime
            ? d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
            : d.toLocaleDateString('fr-FR');
    }

    function getLevels() {
        if (typeof AdminStore !== 'undefined' && AdminStore.getLevels) {
            return AdminStore.getLevels();
        }
        return [
            { id: '6eme', label: '6ème' }, { id: '5eme', label: '5ème' },
            { id: '4eme', label: '4ème' }, { id: '3eme', label: '3ème' },
            { id: '2nde', label: '2nde' }, { id: '1ere', label: '1ère' },
            { id: 'terminale', label: 'Terminale' },
            { id: 'bts1', label: 'BTS 1' }, { id: 'bts2', label: 'BTS 2' },
        ];
    }

    function getFilieres() {
        if (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) {
            return AdminStore.getFilieres();
        }
        return [];
    }

    function getSubjects() {
        if (typeof AdminStore !== 'undefined' && AdminStore.applyOverrides && AdminStore.getDefaultSubjects) {
            return AdminStore.applyOverrides(AdminStore.getDefaultSubjects());
        }
        return [];
    }

    function getAllowedLevelsForSubject(matId) {
        const all = getLevels();
        const sub = getSubjects().find(function (s) { return s && s.id === matId; });
        if (!sub) return all;
        const allowed = (typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
            ? AdminStore.defaultAllowedNiveauxForSubject(sub)
            : (Array.isArray(sub.allowedNiveaux) && sub.allowedNiveaux.length ? sub.allowedNiveaux : null);
        if (!Array.isArray(allowed) || !allowed.length) return all;
        const filtered = all.filter(function (l) { return allowed.includes(l.id); });
        return filtered.length ? filtered : all;
    }

    function getAllowedFilieresForSubject(matId, levelId) {
        const all = getFilieres();
        const sub = getSubjects().find(function (s) { return s && s.id === matId; });
        const subFils = (sub && Array.isArray(sub.allowedFilieres) && sub.allowedFilieres.length) ? sub.allowedFilieres : ['all'];
        return all.filter(function (fi) {
            if (!fi || !fi.id) return false;
            if (!subFils.includes('all') && !subFils.includes(fi.id)) return false;
            if (levelId && Array.isArray(fi.allowedNiveaux) && fi.allowedNiveaux.length && !fi.allowedNiveaux.includes(levelId)) {
                return false;
            }
            return true;
        });
    }

    function levelLabel(id) {
        if (!id) return '—';
        const found = getLevels().find(function (l) { return l.id === id; });
        return found ? (found.label || found.id) : id;
    }

    function filiereLabel(id) {
        if (!id) return '';
        const found = getFilieres().find(function (f) { return f.id === id; });
        return found ? (found.shortLabel || found.label || found.id) : id;
    }

    function subjectLabel(id) {
        if (!id) return '—';
        const found = getSubjects().find(function (s) { return s.id === id; });
        return found ? (found.name || found.id) : id;
    }

    function statusBadgeHtml(status, reasons) {
        const hint = Array.isArray(reasons) && reasons.length ? reasons.join(' · ') : '';
        if (status === 'struggling') {
            return '<span class="prf-pill struggling" title="' + esc(hint) + '">🔴 À aider</span>';
        }
        if (status === 'attention') {
            return '<span class="prf-pill attention" title="' + esc(hint) + '">🟡 À suivre</span>';
        }
        return '<span class="prf-pill ok" title="Progression régulière">🟢 Actif</span>';
    }

    function buildJoinUrl(code) {
        const base = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');
        return base + 'dashboard.php?join=' + encodeURIComponent(String(code || '').trim());
    }

    async function copyText(text, successMsg) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(String(text));
            } else {
                const ta = document.createElement('textarea');
                ta.value = String(text);
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            toast(successMsg || 'Copié dans le presse-papiers ✔', 'ok');
            return true;
        } catch (_) {
            toast('Copie automatique impossible : sélectionnez le texte manuellement.', 'err');
            return false;
        }
    }

    function downloadText(filename, content, mime) {
        const blob = new Blob([content], { type: mime || 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename || 'export.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function searchAttrs(id, placeholder, value) {
        return 'type="search" class="prf-input" id="' + esc(id) + '" value="' + esc(value || '') + '" '
            + 'placeholder="' + esc(placeholder || 'Rechercher…') + '" '
            + 'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" '
            + 'data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other"';
    }

    window.EduProfApi = {
        esc: esc,
        isSqlMode: isSqlMode,
        post: post,
        toast: toast,
        fmtDate: fmtDate,
        getLevels: getLevels,
        getFilieres: getFilieres,
        getSubjects: getSubjects,
        getAllowedLevelsForSubject: getAllowedLevelsForSubject,
        getAllowedFilieresForSubject: getAllowedFilieresForSubject,
        levelLabel: levelLabel,
        filiereLabel: filiereLabel,
        subjectLabel: subjectLabel,
        statusBadgeHtml: statusBadgeHtml,
        buildJoinUrl: buildJoinUrl,
        copyText: copyText,
        downloadText: downloadText,
        searchAttrs: searchAttrs,
    };
})();
