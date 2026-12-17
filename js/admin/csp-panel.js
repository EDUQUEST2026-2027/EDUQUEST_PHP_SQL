/* =============================================================================
   JS/ADMIN/CSP-PANEL.JS — EDUQUEST — Rapports CSP (mode observation)
   Lot 8 de sécurité (audit du 17/12/2026, V-14). Affiché sous les journaux de
   l'onglet « Logs & Sécurité » :
   - réglage « CSP stricte en mode observation » (cspReportOnly, activé par défaut) ;
   - nombre de violations par directive et 50 dernières violations agrégées
     (directive, source, page, compteur), lues via api/logs.php (csp_summary).
   Aucune violation n'est bloquée : la CSP effective du site est inchangée.
   ============================================================================= */

(function () {
    'use strict';

    const state = { data: null, error: '', busy: false };

    function api() {
        return window.EduAdminApi;
    }

    function render() {
        const root = document.getElementById('admCspRoot');
        const a = api();
        if (!root || !a) return;
        if (!a.isSqlMode()) {
            root.innerHTML = '';
            return;
        }
        const d = state.data;
        const rows = d && Array.isArray(d.byDirective) ? d.byDirective : [];
        const latest = d && Array.isArray(d.latest) ? d.latest : [];
        root.innerHTML = `
            <div class="adm-card" style="margin-top:14px;">
                <h2>Politique de sécurité du contenu (CSP) — mode observation</h2>
                <p class="adm-hint">Une CSP stricte (scripts du site uniquement, sans code inline) est envoyée en
                <b>Report-Only</b> : le navigateur ne bloque rien et signale seulement ce qui serait bloqué.
                Ces rapports guident la suppression progressive de <code>'unsafe-inline'</code> (voir docs/SECURITE.md).</p>
                <label class="adm-feature-toggle" style="display:flex; gap:8px; align-items:center; margin:8px 0;">
                    <input type="checkbox" id="admCspToggle" ${d && d.enabled ? 'checked' : ''} ${state.busy || !d ? 'disabled' : ''}>
                    Activer la CSP stricte en mode observation (rapports de violations)
                </label>
                ${state.error ? `<div class="adm-error">${a.esc(state.error)}</div>` : ''}
                ${!d ? '<div class="adm-hint">Chargement…</div>' : (!d.ready ? '<div class="adm-note warn">Table <code>csp_rapports</code> absente : lancez la migration (php outils/migrate.php).</div>' : `
                <div class="adm-hint" style="margin:6px 0;">Total : <b>${a.esc(d.total)}</b> violation(s) signalée(s) (conservation : durée des journaux de sécurité).</div>
                ${rows.length ? `<div class="adm-table-wrap"><table class="adm-table" style="width:100%; font-size:13px;">
                    <thead><tr><th style="text-align:left;">Directive</th><th>Violations</th><th>Sources distinctes</th><th>Dernière</th></tr></thead>
                    <tbody>${rows.map(r => `<tr><td><code>${a.esc(r.directive)}</code></td><td style="text-align:center;">${a.esc(r.count)}</td><td style="text-align:center;">${a.esc(r.sources)}</td><td>${a.esc(a.fmtDate(r.last))}</td></tr>`).join('')}</tbody>
                </table></div>` : '<div class="adm-note ok">Aucune violation signalée.</div>'}
                ${latest.length ? `<details style="margin-top:10px;"><summary style="cursor:pointer;">50 dernières violations</summary>
                    <div class="adm-table-wrap" style="max-height:260px; overflow:auto; margin-top:6px;">
                    <table class="adm-table" style="width:100%; font-size:12.5px;">
                        <thead><tr><th style="text-align:left;">Dernière</th><th style="text-align:left;">Directive</th><th style="text-align:left;">Source</th><th style="text-align:left;">Page</th><th>Nombre</th></tr></thead>
                        <tbody>${latest.map(r => `<tr><td>${a.esc(a.fmtDate(r.last))}</td><td><code>${a.esc(r.directive)}</code></td><td style="word-break:break-all;">${a.esc(r.source)}</td><td>${a.esc(r.page)}</td><td style="text-align:center;">${a.esc(r.count)}</td></tr>`).join('')}</tbody>
                    </table></div></details>` : ''}`)}
                <div class="adm-toolbar" style="margin-top:8px;">
                    <button type="button" class="adm-btn adm-btn-ghost" id="admCspRefresh" ${state.busy ? 'disabled' : ''}>Actualiser</button>
                </div>
            </div>`;
        const t = document.getElementById('admCspToggle');
        if (t) t.addEventListener('change', () => toggle(t.checked));
        const r = document.getElementById('admCspRefresh');
        if (r) r.addEventListener('click', () => load());
    }

    async function load() {
        const a = api();
        if (!a || !a.isSqlMode()) { render(); return; }
        state.busy = true;
        render();
        try {
            const res = await a.post('logs.php', { action: 'csp_summary' });
            state.data = res.csp || null;
            state.error = '';
        } catch (err) {
            state.error = (err && err.message) || 'Rapports CSP indisponibles.';
        } finally {
            state.busy = false;
            render();
        }
    }

    async function toggle(enabled) {
        const a = api();
        state.busy = true;
        render();
        try {
            await a.post('catalog.php', { action: 'save_site_config', config: { cspReportOnly: Boolean(enabled) } });
            if (state.data) state.data.enabled = Boolean(enabled);
            a.toast(enabled ? 'CSP stricte en observation activée ✔' : 'CSP stricte en observation désactivée', 'ok');
        } catch (err) {
            state.error = (err && err.message) || 'Réglage non enregistré.';
        } finally {
            state.busy = false;
            render();
        }
    }

    window.EduAdminCspPanel = {
        renderShell() {
            return '<div id="admCspRoot"></div>';
        },
        mount() {
            render();
            load();
        },
    };
})();
