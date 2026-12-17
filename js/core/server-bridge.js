/* =============================================================================
   JS/CORE/SERVER-BRIDGE.JS — EDUQUEST — Lecture du pont d'état PHP → JS
   Lot 8 de sécurité (audit du 17/12/2026, V-14) : l'état injecté par PHP
   (eq_head_bridge) n'est plus un <script> INLINE exécuté mais un bloc
   <script type="application/json" id="eq-server-bridge"> (données, jamais
   exécutées). Ce fichier, servi par le site ('self'), le lit et expose
   window.EDUQUEST_SERVER exactement comme avant, puis, en mode secours
   (base SQL indisponible), définit window.ensureFallbackQuestionBank.
   Chargé de façon synchrone juste après le bloc JSON et avant server-sync.js.
   ============================================================================= */
(function () {
    'use strict';

    var el = document.getElementById('eq-server-bridge');
    if (!el) return;
    var data = null;
    try {
        data = JSON.parse(el.textContent || 'null');
    } catch (_) {
        data = null;
    }
    if (!data || typeof data !== 'object') return;
    window.EDUQUEST_SERVER = data;

    if (data.dbMode !== 'fallback') return;

    var ver = '?v=' + encodeURIComponent(String(data.version || ''));
    /** Charge à la demande la banque de questions locale (mode secours JS, ~1,17 Mo). */
    window.ensureFallbackQuestionBank = window.ensureFallbackQuestionBank || function () {
        if (window.QuestionBank) return Promise.resolve(window.QuestionBank);
        if (window.__eqFallbackBankP) return window.__eqFallbackBankP;
        var load = function (u) {
            return new Promise(function (ok, ko) {
                var s = document.createElement('script');
                s.src = u + ver;
                s.async = false;
                s.onload = ok;
                s.onerror = ko;
                (document.body || document.head).appendChild(s);
            });
        };
        window.__eqFallbackBankP = (typeof window.QuestionExpander === 'undefined' ? load('js/core/question-expander.js') : Promise.resolve())
            .then(function () { return typeof window.QuestionBank === 'undefined' ? load('js/question-bank.js') : undefined; })
            .then(function () { return window.QuestionBank || null; })
            .catch(function () { window.__eqFallbackBankP = null; return null; });
        return window.__eqFallbackBankP;
    };
    console.warn('[EDUQUEST] Base SQL indisponible : mode secours JS actif (sql/schema.sql).');
})();
