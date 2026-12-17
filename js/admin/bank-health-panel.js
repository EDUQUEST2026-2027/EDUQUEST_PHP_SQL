/* =============================================================================
   JS/ADMIN/BANK-HEALTH-PANEL.JS — EDUQUEST v3.3.0
   Carte « Couverture & qualité de la banque » de l'onglet Banque SQL :
   - Couverture : questions SQL actives par matière × classe, répartition par chapitre
     et par type, classes sans aucune question et chapitres trop dominants ;
   - Contrôle qualité : énoncés vides ou trop courts, « ___ » sans contexte, options en
     double, bonne réponse absente des options, chapitres hérités « · n/m » ;
     actions groupées sur une sélection (désactiver, réactiver, changer de chapitre, supprimer).
   Données : api/admin-tools.php (coverage, quality_scan, quality_bulk). Admin uniquement.
   ============================================================================= */

(function () {
    'use strict';

    const state = {
        view: '', // '' | 'coverage' | 'quality'
        busy: false,
        coverage: null,
        quality: null,
        issue: '',
        matiere: '',
        actif: '1',
        selected: new Set(),
    };

    function api() {
        return window.EduAdminApi;
    }

    function rerender() {
        const host = document.getElementById('admBankHealthRoot');
        if (host) host.outerHTML = renderCard();
        bind();
    }

    async function loadCoverage() {
        state.busy = true;
        state.view = 'coverage';
        rerender();
        try {
            state.coverage = await api().post('admin-tools.php', { action: 'coverage' });
        } catch (err) {
            api().toast((err && err.message) || 'Couverture indisponible.', 'err');
        } finally {
            state.busy = false;
            rerender();
        }
    }

    async function loadQuality() {
        state.busy = true;
        state.view = 'quality';
        state.selected.clear();
        rerender();
        try {
            state.quality = await api().post('admin-tools.php', {
                action: 'quality_scan', issue: state.issue, matiere: state.matiere, actif: state.actif,
            });
        } catch (err) {
            api().toast((err && err.message) || 'Contrôle qualité indisponible.', 'err');
        } finally {
            state.busy = false;
            rerender();
        }
    }

    async function bulk(op) {
        const ids = Array.from(state.selected);
        if (!ids.length) {
            api().toast('Sélectionnez au moins une question.', 'warn');
            return;
        }
        const payload = { action: 'quality_bulk', op, ids };
        if (op === 'chapter') {
            const ch = prompt(`Nouveau chapitre pour ${ids.length} question(s) :`, '');
            if (!ch || !ch.trim()) return;
            payload.chapitre = ch.trim();
        }
        if (op === 'delete' && !confirm(`Supprimer définitivement ${ids.length} question(s) ? Cette action est irréversible (préférez « Désactiver » en cas de doute).`)) return;
        state.busy = true;
        rerender();
        try {
            const res = await api().post('admin-tools.php', payload);
            api().toast(`${Number(res.affected) || 0} question(s) traitée(s) ✔`, 'ok');
        } catch (err) {
            api().toast((err && err.message) || 'Action impossible.', 'err');
        }
        await loadQuality();
    }

    function renderCoverage(esc) {
        const c = state.coverage;
        if (!c) return '';
        const cells = Array.isArray(c.cells) ? c.cells : [];
        const gaps = Array.isArray(c.gaps) ? c.gaps : [];
        const top = (obj, n) => Object.entries(obj || {}).slice(0, n).map(([k, v]) => `${esc(k)} <b>${esc(v)}</b>`).join(' · ');
        return `
            <div class="adm-note" style="margin-top:10px;">
                ${esc(c.totals.questions)} question(s) active(s) sur ${esc(c.totals.cells)} couple(s) matière × classe ·
                <b>${esc(c.totals.gaps)} classe(s) sans aucune question</b>.
            </div>
            ${gaps.length ? `
                <details style="margin-top:8px;" open>
                    <summary><b>Trous de couverture</b> (classes prévues sans question SQL)</summary>
                    <p class="adm-hint">${gaps.map(g => `${esc(g.nom)} · ${esc(g.level)}`).join(' — ')}</p>
                </details>` : ''}
            <div class="adm-table-wrap" style="max-height:480px; overflow:auto; margin-top:10px;">
                <table class="adm-table">
                    <thead><tr><th>Matière</th><th>Classe</th><th>Questions</th><th>Chapitres (principaux)</th><th>Types</th><th>Alerte</th></tr></thead>
                    <tbody>
                        ${cells.map(x => `<tr>
                            <td>${esc(x.matiere)}</td>
                            <td>${esc(x.level)}</td>
                            <td><b>${esc(x.total)}</b></td>
                            <td>${top(x.chapters, 4)}${Object.keys(x.chapters || {}).length > 4 ? ' …' : ''}</td>
                            <td>${top(x.types, 6)}</td>
                            <td>${x.total < 20 ? '⚠️ moins de 20' : ''}${x.imbalanced ? ' ⚖️ un chapitre > 60 %' : ''}${x.chapters && x.chapters['(sans chapitre)'] ? ' 🧭 sans chapitre' : ''}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>`;
    }

    function renderQuality(esc) {
        const q = state.quality;
        if (!q) return '';
        const labels = q.labels || {};
        const items = Array.isArray(q.items) ? q.items : [];
        return `
            <div class="adm-note" style="margin-top:10px;">
                ${esc(q.scanned)} question(s) contrôlée(s) :
                ${Object.entries(q.counts || {}).filter(([, n]) => n > 0).map(([k, n]) => `${esc(labels[k] || k)} <b>${esc(n)}</b>`).join(' · ') || 'aucun problème détecté ✔'}.
                ${items.length >= 300 ? ' (300 premières affichées : filtrez par problème pour voir la suite)' : ''}
            </div>
            ${items.length ? `
            <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px; margin-top:8px;">
                <button type="button" class="adm-btn adm-btn-ghost" data-bh-act="select_all" ${state.busy ? 'disabled' : ''}>☑ Tout sélectionner</button>
                <span class="adm-hint">${esc(state.selected.size)} sélectionnée(s)</span>
                <button type="button" class="adm-btn" data-bh-act="bulk_disable" ${state.busy ? 'disabled' : ''}>⏸ Désactiver</button>
                <button type="button" class="adm-btn adm-btn-ghost" data-bh-act="bulk_enable" ${state.busy ? 'disabled' : ''}>▶ Réactiver</button>
                <button type="button" class="adm-btn adm-btn-ghost" data-bh-act="bulk_chapter" ${state.busy ? 'disabled' : ''}>🧭 Changer de chapitre</button>
                <button type="button" class="adm-btn adm-btn-danger" data-bh-act="bulk_delete" ${state.busy ? 'disabled' : ''}>🗑 Supprimer</button>
            </div>
            <div class="adm-table-wrap" style="max-height:480px; overflow:auto; margin-top:8px;">
                <table class="adm-table">
                    <thead><tr><th></th><th>#</th><th>Matière · classe</th><th>Énoncé</th><th>Chapitre</th><th>Problèmes</th><th>Actif</th></tr></thead>
                    <tbody>
                        ${items.map(it => `<tr>
                            <td><input type="checkbox" data-bh-sel="${esc(it.id)}" ${state.selected.has(it.id) ? 'checked' : ''}></td>
                            <td>${esc(it.id)}</td>
                            <td>${esc(it.matiere)} · ${esc(it.level)}</td>
                            <td>${esc(it.enonce || '(vide)')}</td>
                            <td>${esc(it.chapitre || '—')}</td>
                            <td>${it.issues.map(k => esc(labels[k] || k)).join('<br>')}</td>
                            <td>${it.actif ? '✔' : '⏸'}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>` : ''}`;
    }

    function renderCard() {
        const esc = api().esc;
        const labels = (state.quality && state.quality.labels) || {
            enonce_court: 'Énoncé vide ou trop court', trou_sans_contexte: '« ___ » sans contexte',
            options_insuffisantes: 'Moins de 2 options', options_en_double: 'Options en double',
            reponse_hors_options: 'Bonne réponse absente des options', chapitre_herite: 'Chapitre hérité « · n/m »',
            sans_chapitre: 'Sans chapitre',
        };
        return `
        <div class="adm-card" id="admBankHealthRoot">
            <h2>📊 Couverture &amp; qualité de la banque</h2>
            <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px;">
                <button type="button" class="adm-btn" data-bh-act="coverage" ${state.busy ? 'disabled' : ''}>🗺 Couverture matière × classe</button>
                <select class="adm-select" id="admBhIssue" ${state.busy ? 'disabled' : ''}>
                    <option value="">Tous les problèmes</option>
                    ${Object.entries(labels).map(([k, l]) => `<option value="${esc(k)}" ${k === state.issue ? 'selected' : ''}>${esc(l)}</option>`).join('')}
                </select>
                <select class="adm-select" id="admBhActif" ${state.busy ? 'disabled' : ''}>
                    <option value="1" ${state.actif === '1' ? 'selected' : ''}>Questions actives</option>
                    <option value="0" ${state.actif === '0' ? 'selected' : ''}>Questions désactivées</option>
                    <option value="" ${state.actif === '' ? 'selected' : ''}>Toutes</option>
                </select>
                <button type="button" class="adm-btn adm-btn-ok" data-bh-act="quality" ${state.busy ? 'disabled' : ''}>🔎 Contrôle qualité</button>
            </div>
            ${state.busy ? '<div class="adm-note" style="margin-top:10px;">⏳ Analyse en cours…</div>' : ''}
            ${state.view === 'coverage' ? renderCoverage(esc) : ''}
            ${state.view === 'quality' ? renderQuality(esc) : ''}
        </div>`;
    }

    function bind() {
        const root = document.getElementById('admBankHealthRoot');
        if (!root || root.dataset.bound === '1') return;
        root.dataset.bound = '1';
        root.addEventListener('change', (e) => {
            const t = e.target;
            if (!t) return;
            if (t.id === 'admBhIssue') state.issue = t.value || '';
            else if (t.id === 'admBhActif') state.actif = t.value;
            else if (t.hasAttribute('data-bh-sel')) {
                const id = parseInt(t.getAttribute('data-bh-sel'), 10);
                if (t.checked) state.selected.add(id); else state.selected.delete(id);
                const hint = root.querySelector('.adm-toolbar .adm-hint');
                if (hint) hint.textContent = `${state.selected.size} sélectionnée(s)`;
            }
        });
        root.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-bh-act]');
            if (!btn || btn.disabled) return;
            const act = btn.getAttribute('data-bh-act');
            if (act === 'coverage') loadCoverage();
            else if (act === 'quality') loadQuality();
            else if (act === 'select_all') {
                (state.quality && state.quality.items || []).forEach(it => state.selected.add(it.id));
                rerender();
            } else if (act.startsWith('bulk_')) bulk(act.slice(5));
        });
    }

    window.EduAdminBankHealth = { renderCard, bind };
})();
