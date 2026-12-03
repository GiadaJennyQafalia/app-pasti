/* App pasti · logica dell'app (passo 1: accesso, casa condivisa, dispensa, lista "da comprare")
   A ogni nuova versione aggiorna VERSIONE_APP qui e VERSIONE in sw.js. */
(function () {
  "use strict";
  const VERSIONE_APP = "0.11.0";

  const LUOGHI = [
    { id: "dispensa", nome: "Dispensa cucina" },
    { id: "frigo", nome: "Frigo" },
    { id: "freezer", nome: "Freezer" },
    { id: "sgabuzzino", nome: "Sgabuzzino" },
    { id: "balcone", nome: "Balcone" }
  ];
  const LIVELLI = ["Finito", "Poco", "Metà", "Pieno"];
  const nomeLuogo = id => (LUOGHI.find(l => l.id === id) || { nome: id }).nome;

  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const view = $("#view");

  let sb = null, store = null, utente = null, casa = null;
  let prodotti = [], extra = [], prep = [], alimenti = [], pasti = {}, prom = [], scheletri = [], varianti = [];
  let scheletroAperto = null;
  let config = {}, routine = {};
  let vistaPasti = "principali";
  let lunediVisto = null;
  let vista = "settimana", filtroLuogo = "tutti", testoCerca = "";

  /* ---------- piccoli aiuti ---------- */
  function toast(msg) {
    document.querySelectorAll(".toast").forEach(x => x.remove());
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }
  function errore(e) { console.error(e); toast("Qualcosa non è andato: " + (e && e.message ? e.message : e)); }

  function apriScheda(html, onReady) {
    const velo = document.createElement("div");
    velo.className = "velo";
    velo.innerHTML = `<div class="scheda" role="dialog" aria-modal="true">${html}</div>`;
    velo.addEventListener("click", e => { if (e.target === velo) chiudi(); });
    function chiudi() { velo.remove(); aggiornaVista(); }
    document.body.appendChild(velo);
    onReady && onReady(velo.firstElementChild, chiudi);
    return chiudi;
  }

  /* Gruppo di pulsanti a scelta singola */
  function scelta(contenitore, valore, onChange) {
    contenitore.querySelectorAll("button").forEach(b => {
      b.setAttribute("aria-pressed", String(b.dataset.v === String(valore)));
      b.onclick = () => {
        contenitore.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", "false"));
        b.setAttribute("aria-pressed", "true");
        onChange(b.dataset.v);
      };
    });
  }

  /* Scheda veloce per scegliere una quantità: restituisce {qta, ricorda} oppure null */
  function chiediQuantita({ titolo, testo = "", valore = 1, unita = "", passo = 1, ricorda = null, conferma = "Conferma" }) {
    return new Promise(res => {
      let fatto = false;
      const chiudiScheda = apriScheda(`
        <h3>${esc(titolo)}</h3>
        ${testo ? `<p class="muted" style="margin:-4px 0 12px">${esc(testo)}</p>` : ""}
        <div class="contatore grande"><button type="button" id="qMeno">−</button>
          <input id="qVal" type="number" inputmode="decimal" min="0" value="${esc(valore)}"><span class="unita">${esc(unita)}</span>
          <button type="button" id="qPiu">+</button></div>
        ${ricorda !== null ? `<label class="spunta" style="margin-top:12px"><input type="checkbox" id="qRicorda" ${ricorda ? "checked" : ""}> Ricordala come quantità abituale</label>` : ""}
        <div class="azioni"><button class="btn" id="qAnnulla">Annulla</button><button class="btn primario" id="qOk">${esc(conferma)}</button></div>`, (s, chiudi) => {
        const inp = $("#qVal", s);
        const val = () => Math.max(0, Number(String(inp.value).replace(",", ".")) || 0);
        $("#qMeno", s).onclick = () => { inp.value = Math.max(0, val() - passo); };
        $("#qPiu", s).onclick = () => { inp.value = val() + passo; };
        $("#qAnnulla", s).onclick = () => { chiudi(); };
        $("#qOk", s).onclick = () => { fatto = true; const r = { qta: val(), ricorda: !!($("#qRicorda", s) || {}).checked }; chiudi(); res(r); };
        setTimeout(() => { inp.focus(); inp.select(); }, 60);
      });
      const oss = new MutationObserver(() => { if (!document.querySelector(".velo")) { oss.disconnect(); if (!fatto) res(null); } });
      oss.observe(document.body, { childList: true });
    });
  }

  /* ---------- regole della dispensa ---------- */
  const haSoglia = p => p.soglia !== null && p.soglia !== undefined && p.soglia !== "";
  function sottoScorta(p) {
    if (p.modo === "livello") return (p.livello ?? 3) <= (haSoglia(p) ? Number(p.soglia) : 1);
    return haSoglia(p) && (Number(p.qta) || 0) <= Number(p.soglia);
  }
  const inSpesa = p => sottoScorta(p) || !!p.inLista;
  function giorniAllaScadenza(p) {
    if (!p.scadenza) return null;
    const oggi = new Date(); oggi.setHours(0, 0, 0, 0);
    const s = new Date(p.scadenza + "T00:00:00");
    return Math.round((s - oggi) / 86400000);
  }
  function tagScadenza(p) {
    const g = giorniAllaScadenza(p);
    if (g === null) return "";
    if (g < 0) return `<span class="tag warn">scaduto</span>`;
    if (g === 0) return `<span class="tag warn">scade oggi</span>`;
    if (g <= 3) return `<span class="tag warn">scade tra ${g} g</span>`;
    return `<span>scade il ${new Date(p.scadenza + "T00:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" })}</span>`;
  }

  /* ---------- navigazione ---------- */
  function vai(v) {
    if (v !== "ricette" || vista === "ricette") scheletroAperto = null;
    vista = v;
    document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-current", b.dataset.view === v ? "page" : "false"));
    render();
  }
  function render() {
    if (vista === "settimana") { $("#fab").hidden = true; return renderSettimana(); }
    const fab = $("#fab");
    fab.hidden = !(vista === "dispensa" || vista === "promemoria" || (vista === "ricette" && !scheletroAperto));
    if (vista === "dispensa") renderDispensa();
    else if (vista === "spesa") renderSpesa();
    else if (vista === "ricette") renderRicette();
    else if (vista === "promemoria") renderPromemoria();
  }
  function renderInArrivo(titolo, testo) {
    view.innerHTML = `<div class="vuoto"><b>${esc(titolo)}</b>${esc(testo)}<br><br><span class="small">Arriva nel prossimo passo.</span></div>`;
  }

  /* ---------- SETTIMANA (home) ---------- */
  const GIORNI = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];
  const isoData = d => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function lunediDi(d) { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  const piuGiorni = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  /* Cosa mostrare se la cella è vuota: il pranzo è l'avanzo della cena prima, il sabato sera c'è la pizza */
  function ipotesi(dataISO, pasto) {
    const d = new Date(dataISO + "T12:00:00");
    if (pasto === "cena" && d.getDay() === 6) return "Pizza";
    if (pasto === "pranzo") {
      const ieri = isoData(piuGiorni(d, -1));
      const ricIeri = (pasti[ieri] || {}).cena_ric;
      if (ricIeri && (!((ricIeri.extraG || 0) + (ricIeri.extraF || 0)) || ricIeri.dest !== "domani")) return "";
      const c = (pasti[ieri] || {}).cena || (new Date(ieri + "T12:00:00").getDay() === 6 ? "Pizza" : "");
      if (c) return "avanzo: " + c;
    }
    return "";
  }

  function renderSettimana() {
    if (!lunediVisto) lunediVisto = lunediDi(new Date());
    const oggi = isoData(new Date());
    const fine = piuGiorni(lunediVisto, 6);
    const fmt = d => d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
    const giorni = [...Array(7)].map((_, i) => piuGiorni(lunediVisto, i));
    const cella = (iso, pasto) => {
      const v = (pasti[iso] || {})[pasto] || "";
      const nota = (pasti[iso] || {})["nota_" + pasto] || "";
      const ip = ipotesi(iso, pasto);
      const ric = (pasti[iso] || {})[pasto + "_ric"];
      const testo = v ? esc(v) + (ric ? `<span class="nota">🍽 G${ric.pG} F${ric.pF}${ric.extraG || ric.extraF ? ` · +${(ric.extraG || 0) + (ric.extraF || 0)} avanzi` : ""}</span>` : "") : ip ? `<span class="ipotesi">${esc(ip)}</span>` : `<span class="vuota">+</span>`;
      return `<div class="cella${iso === oggi ? " oggi" : ""}" data-giorno="${iso}" data-pasto="${pasto}">${testo}${nota ? `<span class="nota">${esc(nota)}</span>` : ""}</div>`;
    };
    const cellaFissa = (iso, slot) => {
      const { voci, daRoutine } = vociDelGiorno(iso, slot);
      const riga = (chi, l) => l.length ? `<span class="riga-fissa"><span class="chi">${chi}</span> ${esc(l.map(nomeBreve).join(" · "))}</span>` : "";
      const g = riga("G", voci.G || []), f = riga("F", voci.F || []);
      const testo = g || f ? `<span class="${daRoutine ? "da-routine" : ""}">${g}${f}${daRoutine ? `<span class="icona-rip" aria-label="si ripete">↻</span>` : ""}</span>` : `<span class="vuota">+</span>`;
      return `<div class="cella fissa${iso === oggi ? " oggi" : ""}" data-giorno="${iso}" data-slot="${slot}">${testo}</div>`;
    };
    const principali = vistaPasti === "principali";
    const nComprare = prodotti.filter(inSpesa).length + extra.filter(x => !x.fatto).length;
    const nRifare = prep.filter(prepBassa).length;
    view.innerHTML = `
      <div class="sett-nav">
        <button id="sPrima" aria-label="Settimana prima">‹</button>
        <b>${fmt(lunediVisto)} – ${fmt(fine)}</b>
        <button id="sDopo" aria-label="Settimana dopo">›</button>
      </div>
      <div class="interruttore" id="sVista"><button data-v="principali">Pranzo · Cena</button><button data-v="fissi">Colazione · Snack</button></div>
      <div class="tabella">
        <div class="th"></div>${principali ? `<div class="th">Pranzo</div><div class="th">Cena</div>` : `<div class="th">Colazione</div><div class="th">Snack</div>`}
        ${giorni.map((d, i) => { const iso = isoData(d); return `
          <div class="giorno${iso === oggi ? " oggi" : ""}">${GIORNI[i]}<small>${d.getDate()}</small></div>${principali ? cella(iso, "pranzo") + cella(iso, "cena") : cellaFissa(iso, "colazione") + cellaFissa(iso, "snack")}`; }).join("")}
      </div>
      ${principali ? "" : `<p class="muted small" style="margin:8px 6px 0">↻ = si ripete ogni settimana. Tocca una cella per cambiarla solo quel giorno o modificare quella che si ripete.</p>`}
      ${lunediVisto.getTime() !== lunediDi(new Date()).getTime() ? `<div class="azioni"><button class="btn" id="sOggi">Torna a questa settimana</button></div>` : ""}
      <div class="riepilogo">
        <button id="rSpesa"><b>${nComprare}</b>da comprare</button>
        <button id="rPrep"><b>${nRifare}</b>da rifare in casa</button>
      </div>`;
    $("#sPrima").onclick = () => { lunediVisto = piuGiorni(lunediVisto, -7); renderSettimana(); };
    $("#sDopo").onclick = () => { lunediVisto = piuGiorni(lunediVisto, 7); renderSettimana(); };
    const so = $("#sOggi"); if (so) so.onclick = () => { lunediVisto = null; renderSettimana(); };
    $("#rSpesa").onclick = () => vai("spesa");
    $("#rPrep").onclick = () => { filtroLuogo = "casa"; vai("dispensa"); };
    view.querySelectorAll(".cella:not(.fissa)").forEach(c => c.onclick = () => formPasto(c.dataset.giorno, c.dataset.pasto));
    view.querySelectorAll(".cella.fissa").forEach(c => c.onclick = () => formFisso(c.dataset.giorno, c.dataset.slot));
    scelta($("#sVista"), vistaPasti, v => { vistaPasti = v; renderSettimana(); });
  }

  /* ---------- COLAZIONE E SNACK (con routine ripetitiva) ---------- */
  const NOMI_SLOT = { colazione: "Colazione", snack: "Snack" };
  const GIORNI_ROUTINE = { tutti: "Tutti i giorni", lunsab: "Lun–Sab", lunven: "Lun–Ven" };
  function routineValeIl(iso, slot) {
    const r = routine[slot]; if (!r) return false;
    const g = new Date(iso + "T12:00:00").getDay(); // 0 = domenica
    if (r.giorni === "lunven") return g >= 1 && g <= 5;
    if (r.giorni === "lunsab") return g >= 1;
    return true;
  }
  function vociDelGiorno(iso, slot) {
    const dDay = (pasti[iso] || {})[slot];
    if (dDay) return { voci: dDay, daRoutine: false };
    if (routineValeIl(iso, slot)) return { voci: { G: routine[slot].G || [], F: routine[slot].F || [] }, daRoutine: true };
    return { voci: { G: [], F: [] }, daRoutine: false };
  }
  /* Nome corto per la cella: senza quantità, con la maiuscola */
  function nomeBreve(x) {
    const v = x.varId ? varianti.find(y => y.id === x.varId) : null;
    const n = String((v ? v.nome : x.testo) || "").trim();
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  function testoVoce(x) {
    const v = x.varId ? varianti.find(y => y.id === x.varId) : null;
    const nome = v ? v.nome : x.testo;
    return x.qta ? `${x.qta} ${nome}` : nome;
  }

  function formFisso(iso, slot) {
    const d = new Date(iso + "T12:00:00");
    const { voci, daRoutine } = vociDelGiorno(iso, slot);
    const lav = { G: JSON.parse(JSON.stringify(voci.G || [])), F: JSON.parse(JSON.stringify(voci.F || [])) };
    const haOverride = !!(pasti[iso] || {})[slot];
    const r = routine[slot] || {};
    apriScheda(`
      <h3 style="text-transform:none">${NOMI_SLOT[slot]} · ${esc(d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" }))}</h3>
      ${daRoutine ? `<p class="muted small" style="margin:-6px 0 10px">Questa è la tua routine (${esc(GIORNI_ROUTINE[r.giorni || "tutti"])}).</p>` : ""}
      ${["G", "F"].map(chi => `
        <div class="persona">
          <b>${chi === "G" ? "Giada" : "Francesco"}</b>
          <div id="lista${chi}"></div>
          <div class="due" style="grid-template-columns:70px 1fr auto;margin-top:6px">
            <input id="q${chi}" placeholder="q.tà" autocomplete="off">
            <input id="t${chi}" placeholder="es. yogurt alla frutta" autocomplete="off">
            <button type="button" class="btn piccolo primario" data-agg="${chi}">+</button>
          </div>
          ${varianti.length ? `<button type="button" class="btn piccolo" data-ric="${chi}" style="margin-top:6px">+ da ricetta (es. muffin)</button>` : ""}
        </div>`).join("")}
      <div class="campo" style="margin-top:12px"><span>Ripeti come routine</span>
        <div class="scelta" id="fGiorni">${Object.entries(GIORNI_ROUTINE).map(([k, n]) => `<button type="button" data-v="${k}">${n}</button>`).join("")}</div></div>
      <button class="btn primario" id="fRoutine" style="width:100%">Salva come routine</button>
      <div class="azioni">
        <button class="btn" id="fGiorno">Solo per questo giorno</button>
        ${haOverride ? `<button class="btn" id="fTorna">Torna alla routine</button>` : ""}
      </div>`, (s, chiudi) => {
      let giorni = r.giorni || (slot === "colazione" ? "lunsab" : "tutti");
      scelta($("#fGiorni", s), giorni, v => giorni = v);
      const disegna = chi => {
        $("#lista" + chi, s).innerHTML = lav[chi].length ? lav[chi].map((x, i) => `<div class="voce"><span>${esc(testoVoce(x))}</span><button type="button" data-via="${chi}|${i}" aria-label="Togli">✕</button></div>`).join("") : `<p class="muted small" style="margin:4px 0">Niente</p>`;
        s.querySelectorAll(`[data-via^="${chi}|"]`).forEach(b => b.onclick = () => { lav[chi].splice(Number(b.dataset.via.split("|")[1]), 1); disegna(chi); });
      };
      disegna("G"); disegna("F");
      s.querySelectorAll("[data-agg]").forEach(b => b.onclick = () => {
        const chi = b.dataset.agg, t = $("#t" + chi, s).value.trim(); if (!t) return;
        lav[chi].push({ testo: t, qta: $("#q" + chi, s).value.trim() });
        $("#t" + chi, s).value = ""; $("#q" + chi, s).value = ""; disegna(chi);
      });
      s.querySelectorAll("[data-ric]").forEach(b => b.onclick = () => {
        const chi = b.dataset.ric;
        const opz = varianti.slice().sort((a, b2) => (a.nome || "").localeCompare(b2.nome || "", "it"));
        const box = document.createElement("div");
        box.className = "lista mini-scelta";
        box.innerHTML = opz.map(v => `<button type="button" class="riga apri" data-v="${v.id}">${esc(v.nome)}</button>`).join("");
        b.replaceWith(box);
        box.querySelectorAll("[data-v]").forEach(x => x.onclick = () => { lav[chi].push({ varId: x.dataset.v, qta: "1" }); box.remove(); disegna(chi); });
      });
      $("#fRoutine", s).onclick = async () => {
        try {
          const dati = Object.assign({}, routine); dati[slot] = { G: lav.G, F: lav.F, giorni };
          await store.collection("config").doc("routine").set(dati);
          if (haOverride) { const p2 = {}; p2[slot] = null; await store.collection("pasti").doc(iso).update(p2); }
          chiudi(); toast("Routine salvata");
        } catch (e) { errore(e); }
      };
      $("#fGiorno", s).onclick = async () => { try { const p2 = {}; p2[slot] = { G: lav.G, F: lav.F }; await store.collection("pasti").doc(iso).update(p2); chiudi(); } catch (e) { errore(e); } };
      const ft = $("#fTorna", s); if (ft) ft.onclick = async () => { try { const p2 = {}; p2[slot] = null; await store.collection("pasti").doc(iso).update(p2); chiudi(); } catch (e) { errore(e); } };
    });
  }

  function formPasto(iso, pasto, forzaTesto = false) {
    const ricAtt = (pasti[iso] || {})[pasto + "_ric"];
    if (ricAtt && !forzaTesto) { const v = varianti.find(x => x.id === ricAtt.varId); if (v) return formRicettaPasto(iso, pasto, v, ricAtt); }
    const d = new Date(iso + "T12:00:00");
    const titolo = `${pasto === "pranzo" ? "Pranzo" : "Cena"} · ${d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}`;
    const att = pasti[iso] || {};
    const ip = ipotesi(iso, pasto);
    apriScheda(`
      <h3 style="text-transform:none">${esc(titolo)}</h3>
      ${varianti.length ? `<button class="btn primario" id="mRicetta" style="width:100%;margin-bottom:12px">🍽 Scegli una ricetta (con porzioni)</button>` : ""}
      <label class="campo"><span>Oppure scrivi il piatto</span><input id="mPiatto" value="${esc(att[pasto] || "")}" placeholder="${esc(ip || "es. Pasta zucca e ceci")}" autocomplete="off"></label>
      <label class="campo"><span>Nota (facoltativa)</span><input id="mNota" value="${esc(att["nota_" + pasto] || "")}" placeholder="es. porzione extra per domani" autocomplete="off"></label>
      ${ip ? `<p class="muted small" style="margin:-4px 0 8px">Se lo lasci vuoto vale: ${esc(ip)}</p>` : ""}
      <div class="campo"><span>Promemoria per questo piatto (alle 20:00)</span>
        <div class="scelta"><button type="button" id="mScong">Scongela la sera prima</button><button type="button" id="mMarina">Marina la sera prima</button><button type="button" id="mAmmollo">Ammollo la sera prima</button></div></div>
      <div class="azioni">
        <button class="btn" id="mSvuota">Svuota</button>
        <button class="btn primario" id="mSalva">Salva</button>
      </div>`, (s, chiudi) => {
      const br = $("#mRicetta", s); if (br) br.onclick = () => { chiudi(); sceltaVariante(v => formRicettaPasto(iso, pasto, v, null)); };
      const salva = async (piatto, nota) => {
        const patch = {}; patch[pasto] = piatto; patch["nota_" + pasto] = nota; patch[pasto + "_ric"] = null;
        try { if (ricAtt) await togliAvanzi(iso, pasto, ricAtt); await store.collection("pasti").doc(iso).update(patch); chiudi(); } catch (e) { errore(e); }
      };
      $("#mSalva", s).onclick = () => salva($("#mPiatto", s).value.trim(), $("#mNota", s).value.trim());
      $("#mPiatto", s).onkeydown = e => { if (e.key === "Enter") $("#mSalva", s).click(); };
      $("#mSvuota", s).onclick = () => salva("", "");
      const piattoOra = () => $("#mPiatto", s).value.trim() || att[pasto] || "il piatto di " + (pasto === "pranzo" ? "pranzo" : "cena");
      const crea = async (lista) => {
        try {
          for (const [tipo, giorniPrima] of lista) {
            const g = new Date(iso + "T20:00:00"); g.setDate(g.getDate() - giorniPrima);
            await salvaPromemoria({ tipo, cosa: piattoOra(), ts: g.getTime(), pasto: iso + "|" + pasto });
          }
          toast(lista.length > 1 ? "Promemoria creati" : "Promemoria creato");
        } catch (e) { errore(e); }
      };
      $("#mScong", s).onclick = () => crea([["scongela", 1]]);
      $("#mMarina", s).onclick = () => crea([["scongela", 2], ["marina", 1]]);
      $("#mAmmollo", s).onclick = () => crea([["ammollo", 1]]);
    });
  }

  /* ---------- PORZIONI E RICETTE NELLA SETTIMANA ---------- */
  const CATEGORIE = { carbo: "carboidrato", proteina: "proteina", grasso: "grasso", altro: "altro" };
  const FATTORI_BASE = { carbo: 1.7, proteina: 1.5, grasso: 1.5, altro: 1.5 };
  const fattori = () => Object.assign({}, FATTORI_BASE, config.fattori || {});
  /* Categoria di uno slot: quella scelta, altrimenti dedotta dal nome */
  function catSlot(x) {
    if (x.cat) return x.cat;
    const n = (x.nome || "").toLowerCase();
    if (/protei|legum|legante|uova/.test(n)) return "proteina";
    if (/grass|formagg|mantec/.test(n)) return "grasso";
    if (/carbo|servizio|accompagn|base|pane|riso|pasta/.test(n)) return "carbo";
    return "altro";
  }
  const arrot = g => g >= 100 ? Math.round(g / 5) * 5 : Math.round(g);

  /* Ingredienti calcolati: per ogni slot pesato, grammi a porzione per Giada e Francesco e totale da cucinare */
  function calcolaIngredienti(v, totG, totF) {
    const sc = scheletri.find(x => x.id === v.scheletroId) || { slot: [] };
    const f = fattori();
    return (sc.slot || []).map(x => {
      const val = (v.ingr || {})[x.id]; if (!val || !(val.testo || val.g)) return null;
      if (x.tipo !== "pesato" || !val.g) return { nome: x.nome, testo: val.testo, occhio: true };
      const fat = f[catSlot(x)] || 1;
      const g = Number(val.g), gF = arrot(g * fat);
      return { nome: x.nome, testo: val.testo, g, gF, tot: arrot(totG * g + totF * gF), cat: catSlot(x) };
    }).filter(Boolean);
  }
  /* Cerca in dispensa un prodotto con parole in comune */
  function trovaInDispensa(testo) {
    const parole = (testo || "").toLowerCase().split(/[^a-zàèéìòù]+/).filter(w => w.length > 3);
    if (!parole.length) return null;
    return tuttiGliElementi().find(p => { const n = (p.nome || "").toLowerCase(); return parole.some(w => n.includes(w) || n.split(/\s+/).some(pn => pn.length > 3 && w.includes(pn))); }) || null;
  }
  const qtaDisp = p => p._prep ? fmtQta(p) : p.modo === "livello" ? LIVELLI[p.livello ?? 3].toLowerCase() : `${Number(p.qta) || 0}${p.unita ? " " + esc(p.unita) : ""}`;

  function sceltaVariante(onScelta) {
    apriScheda(`<h3>Scegli una ricetta</h3>
      <input class="cerca" id="svCerca" type="search" placeholder="Cerca…" autocomplete="off" style="background:#f4f0ff">
      <div id="svLista"></div>`, (s, chiudi) => {
      const disegna = () => {
        const q = $("#svCerca", s).value.trim().toLowerCase();
        const lista = varianti.filter(v => !q || (v.nome || "").toLowerCase().includes(q) || ((scheletri.find(x => x.id === v.scheletroId) || {}).nome || "").toLowerCase().includes(q))
          .sort((a, b) => (b.voto || 0) - (a.voto || 0) || (a.nome || "").localeCompare(b.nome || "", "it"));
        $("#svLista", s).innerHTML = lista.length ? `<div class="lista" style="box-shadow:none;background:#f8f5ff">${lista.map(rigaVariante).join("")}</div>` : `<p class="muted centro">Nessuna ricetta.</p>`;
        s.querySelectorAll("[data-var]").forEach(b => b.onclick = () => { const v = varianti.find(x => x.id === b.dataset.var); chiudi(); setTimeout(() => onScelta(v), 60); });
      };
      $("#svCerca", s).oninput = disegna; disegna();
    });
  }

  const contatoreHtml = (id, val) => `<div class="contatore"><button type="button" data-meno-c="${id}">−</button><span class="val" id="${id}">${val}</span><button type="button" data-piu-c="${id}">+</button></div>`;

  function formRicettaPasto(iso, pasto, v, att) {
    const d = new Date(iso + "T12:00:00");
    const domani = isoData(piuGiorni(d, 1));
    const st = Object.assign({ pG: 1, pF: 1, extraG: pasto === "cena" ? 1 : 0, extraF: pasto === "cena" ? 1 : 0, dest: "domani", destGiorno: domani, destPasto: "pranzo" }, att || {});
    const titolo = `${pasto === "pranzo" ? "Pranzo" : "Cena"} · ${d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}`;
    apriScheda(`
      <h3 style="text-transform:none">${esc(titolo)}</h3>
      <p style="margin:-6px 0 12px;font-weight:700;font-size:1.1rem">🍽 ${esc(v.nome)}</p>
      <div class="porz">
        <div></div><b>Giada</b><b>Francesco</b>
        <span>Per questo pasto</span>${contatoreHtml("cPG", st.pG)}${contatoreHtml("cPF", st.pF)}
        <span>Porzioni extra</span>${contatoreHtml("cEG", st.extraG)}${contatoreHtml("cEF", st.extraF)}
      </div>
      <div class="campo" id="rDest"><span>Gli avanzi vanno</span>
        <div class="scelta" id="rDestScelta"><button type="button" data-v="domani">Pranzo di domani</button><button type="button" data-v="giorno">Un altro giorno</button><button type="button" data-v="freezer">Freezer</button></div>
        <div class="due" id="rGiorno" style="margin-top:8px"><input type="date" id="rGData" value="${esc(st.destGiorno)}"><select id="rGPasto"><option value="pranzo">Pranzo</option><option value="cena">Cena</option></select></div>
      </div>
      <h2 class="gruppo">Ingredienti</h2>
      <div id="rIngr"></div>
      <div class="azioni"><button class="btn" id="rTesto">Scrivi a mano</button><button class="btn primario" id="rOk">Salva</button></div>
      ${att ? `<button class="btn pericolo" id="rTogli" style="width:100%;margin-top:10px">Togli dalla settimana</button>` : ""}`, (s, chiudi) => {
      const num = id => Number($("#" + id, s).textContent) || 0;
      s.querySelectorAll("[data-piu-c]").forEach(b => b.onclick = () => { const e = $("#" + b.dataset.piuC, s); e.textContent = num(b.dataset.piuC) + 1; aggiorna(); });
      s.querySelectorAll("[data-meno-c]").forEach(b => b.onclick = () => { const e = $("#" + b.dataset.menoC, s); e.textContent = Math.max(0, num(b.dataset.menoC) - 1); aggiorna(); });
      let dest = st.dest;
      $("#rGPasto", s).value = st.destPasto;
      scelta($("#rDestScelta", s), dest, x => { dest = x; aggiorna(); });
      const aggiorna = () => {
        const extra = num("cEG") + num("cEF");
        $("#rDest", s).hidden = !extra;
        $("#rGiorno", s).hidden = dest !== "giorno";
        const ingr = calcolaIngredienti(v, num("cPG") + num("cEG"), num("cPF") + num("cEF"));
        $("#rIngr", s).innerHTML = ingr.length ? `<div class="lista" style="box-shadow:none;background:#f8f5ff">${ingr.map((x, i) => {
          const disp = trovaInDispensa(x.testo);
          return `<div class="riga"><div class="info"><div class="nome" style="white-space:normal">${esc(x.testo || x.nome)}${x.occhio ? ` <span class="muted small">a occhio</span>` : ` <span class="tag">${x.tot} g</span>`}</div>
            ${x.occhio ? "" : `<div class="sotto"><span>a porzione: Giada ${x.g} g · Francesco ${x.gF} g</span></div>`}
            <div class="sotto">${disp ? `<span class="tag casa">✓ in dispensa: ${esc(disp.nome)} (${qtaDisp(disp)})</span>` : ""}</div></div>
            <button type="button" class="btn piccolo" data-spesa="${i}">+ spesa</button></div>`;
        }).join("")}</div>` : `<p class="muted">Questa variante non ha ingredienti segnati.</p>`;
        s.querySelectorAll("[data-spesa]").forEach(b => b.onclick = async () => {
          const x = ingr[Number(b.dataset.spesa)];
          try { await store.collection("spesa_extra").add({ nome: `${x.testo || x.nome}${x.occhio ? "" : ` (${x.tot} g)`}`, fatto: false, creato: new Date().toISOString() }); b.textContent = "✓"; b.disabled = true; toast("Aggiunto alla spesa"); } catch (e) { errore(e); }
        });
      };
      aggiorna();
      $("#rTesto", s).onclick = () => { chiudi(); setTimeout(() => formPasto(iso, pasto, true), 60); };
      const rt = $("#rTogli", s);
      if (rt) rt.onclick = async () => {
        try {
          await togliAvanzi(iso, pasto, att);
          const patch = {}; patch[pasto] = ""; patch[pasto + "_ric"] = null;
          await store.collection("pasti").doc(iso).update(patch); chiudi();
        } catch (e) { errore(e); }
      };
      $("#rOk", s).onclick = async () => {
        const ric = { varId: v.id, pG: num("cPG"), pF: num("cPF"), extraG: num("cEG"), extraF: num("cEF"), dest, destGiorno: $("#rGData", s).value || domani, destPasto: $("#rGPasto", s).value };
        const extra = ric.extraG + ric.extraF;
        try {
          await togliAvanzi(iso, pasto, att);   // se cambi idea, tolgo gli avanzi messi prima
          const patch = {}; patch[pasto] = v.nome; patch[pasto + "_ric"] = ric;
          await store.collection("pasti").doc(iso).update(patch);
          if (extra) {
            if (dest === "freezer") {
              const nome = "Pranzo pronto: " + v.nome;
              const p = prep.find(x => x.nome === nome);
              if (p) await store.collection("preparazioni").doc(p.id).update({ qta: (Number(p.qta) || 0) + extra, fatto: oggiISO() });
              else await store.collection("preparazioni").add({ nome, luogo: "freezer", unita: "porzioni", qta: extra, soglia: null, resa: null, fatto: oggiISO(), note: "Avanzi dalla settimana" });
            } else {
              const [gIso, gPasto] = dest === "domani" ? [domani, "pranzo"] : [ric.destGiorno, ric.destPasto];
              const p2 = {}; p2[gPasto] = "Avanzo: " + v.nome; p2["nota_" + gPasto] = `G${ric.extraG} F${ric.extraF}`; p2[gPasto + "_da"] = iso + "|" + pasto;
              await store.collection("pasti").doc(gIso).update(p2);
            }
          }
          chiudi(); toast("Aggiunto alla settimana");
        } catch (e) { errore(e); }
      };
    });
  }

  /* Toglie gli avanzi che una ricetta aveva messo in un'altra cella o nel freezer */
  async function togliAvanzi(iso, pasto, att) {
    if (!att || !((att.extraG || 0) + (att.extraF || 0))) return;
    const extra = (att.extraG || 0) + (att.extraF || 0);
    if (att.dest === "freezer") {
      const v = varianti.find(x => x.id === att.varId); if (!v) return;
      const p = prep.find(x => x.nome === "Pranzo pronto: " + v.nome);
      if (p) await store.collection("preparazioni").doc(p.id).update({ qta: Math.max(0, (Number(p.qta) || 0) - extra) });
      return;
    }
    const d = new Date(iso + "T12:00:00");
    const [gIso, gPasto] = att.dest === "domani" ? [isoData(piuGiorni(d, 1)), "pranzo"] : [att.destGiorno, att.destPasto];
    const cel = pasti[gIso] || {};
    if (cel[gPasto + "_da"] === iso + "|" + pasto) { const p2 = {}; p2[gPasto] = ""; p2["nota_" + gPasto] = ""; p2[gPasto + "_da"] = null; await store.collection("pasti").doc(gIso).update(p2); }
  }

  /* ---------- DISPENSA ---------- */
  function renderDispensa() {
    const conta = id => tuttiGliElementi().filter(p => p.luogo === id).length;
    view.innerHTML = `
      <div class="chips" id="chips">
        <button class="chip" data-v="tutti">Tutti<span class="n">${tuttiGliElementi().length}</span></button>
        <button class="chip casa" data-v="casa">Fatti in casa<span class="n">${prep.length}</span></button>
        <button class="chip alim" data-v="alimenti">Alimenti<span class="n">${alimenti.length}</span></button>
        ${LUOGHI.map(l => `<button class="chip" data-v="${l.id}">${esc(l.nome)}<span class="n">${conta(l.id)}</span></button>`).join("")}
      </div>
      ${filtroLuogo === "casa" ? "" : `<input class="cerca" id="cerca" type="search" placeholder="${filtroLuogo === "alimenti" ? "Cerca un alimento…" : "Cerca un prodotto…"}" value="${esc(testoCerca)}" autocomplete="off">`}
      <div id="elenco"></div>`;
    view.querySelectorAll("#chips .chip").forEach(c => {
      c.setAttribute("aria-pressed", String(c.dataset.v === filtroLuogo));
      c.onclick = () => { filtroLuogo = c.dataset.v; renderDispensa(); };
    });
    const ce = $("#cerca"); if (ce) ce.oninput = e => { testoCerca = e.target.value; renderElenco(); };
    renderElenco();
  }

  /* In dispensa si vedono sia i prodotti comprati sia le preparazioni fatte in casa */
  function tuttiGliElementi() { return prodotti.concat(prep.map(x => Object.assign({ _prep: true }, x))); }
  function ordina(a, b) {
    const ga = giorniAllaScadenza(a), gb = giorniAllaScadenza(b);
    if (ga !== null || gb !== null) {
      if (ga === null) return 1;
      if (gb === null) return -1;
      if (ga !== gb) return ga - gb;
    }
    return (a.nome || "").localeCompare(b.nome || "", "it");
  }
  function renderElenco() {
    const el = $("#elenco");
    if (!el) return;
    if (filtroLuogo === "casa") return renderPreparazioni(el);
    if (filtroLuogo === "alimenti") return renderAlimenti(el);
    const q = testoCerca.trim().toLowerCase();
    const tutti = tuttiGliElementi();
    let lista = tutti.filter(p => (filtroLuogo === "tutti" || p.luogo === filtroLuogo) && (!q || (p.nome || "").toLowerCase().includes(q)));
    if (!tutti.length) {
      el.innerHTML = `<div class="vuoto"><b>La dispensa è vuota</b>Premi + per aggiungere il primo prodotto.</div>`;
      return;
    }
    if (!lista.length) { el.innerHTML = `<div class="vuoto">Nessun prodotto qui.</div>`; return; }
    lista.sort(ordina);
    const gruppi = filtroLuogo === "tutti" ? LUOGHI.map(l => [l, lista.filter(p => p.luogo === l.id)]).filter(([, ps]) => ps.length) : [[{ nome: nomeLuogo(filtroLuogo) }, lista]];
    el.innerHTML = gruppi.map(([l, ps]) => `
      <h2 class="gruppo">${esc(l.nome)}</h2>
      <div class="lista">${ps.map(p => p._prep ? rigaPrep(p) : rigaProdotto(p)).join("")}</div>`).join("");
    el.querySelectorAll("[data-apri-prep]").forEach(b => b.onclick = () => formPrep(prep.find(x => x.id === b.dataset.apriPrep)));
    el.querySelectorAll("[data-ppiu]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.ppiu, +1));
    el.querySelectorAll("[data-pmeno]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.pmeno, -1));
    el.querySelectorAll("[data-apri]").forEach(b => b.onclick = () => formProdotto(prodotti.find(p => p.id === b.dataset.apri)));
    el.querySelectorAll("[data-piu]").forEach(b => b.onclick = () => cambiaQta(b.dataset.piu, +1));
    el.querySelectorAll("[data-meno]").forEach(b => b.onclick = () => cambiaQta(b.dataset.meno, -1));
    el.querySelectorAll("[data-livello]").forEach(b => b.onclick = () => abbassaLivello(b.dataset.livello));
  }

  function rigaProdotto(p) {
    const basso = sottoScorta(p);
    const sotto = [];
    if (basso) sotto.push(`<span class="tag warn">da comprare</span>`);
    else if (p.inLista) sotto.push(`<span class="tag warn">in lista</span>`);
    const ts = tagScadenza(p); if (ts) sotto.push(ts);
    if (p.orto) sotto.push(`<span class="tag">orto</span>`);
    if (p.base) sotto.push(`<span class="tag">base</span>`);
    if (p.modo === "livello") sotto.push(`<span>${LIVELLI[p.livello ?? 3]}</span>`);
    else if (p.unita) sotto.push(`<span>${esc(p.unita)}</span>`);
    const controllo = p.modo === "livello"
      ? `<button class="livello${basso ? " basso" : ""}" data-livello="${p.id}" aria-label="Livello: ${LIVELLI[p.livello ?? 3]}. Tocca per abbassare">${[1, 2, 3].map(i => `<i class="${(p.livello ?? 3) >= i ? "on" : ""}"></i>`).join("")}</button>`
      : `<div class="contatore"><button data-meno="${p.id}" aria-label="Uno in meno">−</button><span class="val">${Number(p.qta) || 0}</span><button data-piu="${p.id}" aria-label="Uno in più">+</button></div>`;
    return `<div class="riga">
      <div class="info"><button class="apri" data-apri="${p.id}"><div class="nome">${esc(p.nome)}</div><div class="sotto">${sotto.join("")}</div></button></div>
      ${controllo}
    </div>`;
  }

  function rigaPrep(x) {
    const basso = prepBassa(x);
    const sotto = [`<span class="tag casa">fatto in casa</span>`];
    if (basso) sotto.push(`<span class="tag warn">da rifare</span>`);
    const qf = quandoFatto(x); if (qf && !basso) sotto.push(`<span>${qf}</span>`);
    return `<div class="riga">
      <div class="info"><button class="apri" data-apri-prep="${x.id}"><div class="nome">${esc(x.nome)}</div><div class="sotto">${sotto.join("")}</div></button></div>
      <div class="contatore"><button data-pmeno="${x.id}" aria-label="Meno">−</button><span class="val" style="min-width:52px">${fmtQta(x)}</span><button data-ppiu="${x.id}" aria-label="Più">+</button></div>
    </div>`;
  }

  async function cambiaQta(id, delta) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    const qta = Math.max(0, (Number(p.qta) || 0) + delta);
    try { await store.collection("prodotti").doc(id).update({ qta, aggiornato: new Date().toISOString() }); } catch (e) { errore(e); }
  }
  async function abbassaLivello(id) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    const att = p.livello ?? 3;
    const livello = att === 0 ? 3 : att - 1;   // Pieno → Metà → Poco → Finito → di nuovo Pieno
    try {
      await store.collection("prodotti").doc(id).update({ livello, aggiornato: new Date().toISOString() });
      toast(`${p.nome}: ${LIVELLI[livello]}`);
    } catch (e) { errore(e); }
  }

  function formProdotto(p) {
    const nuovo = !p;
    const d = Object.assign({ nome: "", luogo: filtroLuogo !== "tutti" ? filtroLuogo : "dispensa", modo: "pezzi", qta: 1, unita: "", soglia: "", livello: 3, scadenza: "", orto: false, base: false, note: "" }, p || {});
    if (d.modo === "livello" && !haSoglia(d)) d.soglia = 1;
    apriScheda(`
      <h3>${nuovo ? "Nuovo prodotto" : "Modifica prodotto"}</h3>
      <label class="campo"><span>Nome</span><input id="fNome" value="${esc(d.nome)}" placeholder="es. Ceci in scatola" autocomplete="off"></label>
      <div class="campo"><span>Valori nutrizionali</span><div id="fValori"></div></div>
      <div class="campo"><span>Dove sta</span><div class="scelta" id="fLuogo">${LUOGHI.map(l => `<button type="button" data-v="${l.id}">${esc(l.nome)}</button>`).join("")}</div></div>
      <div class="campo"><span>Come lo conto</span><div class="scelta" id="fModo"><button type="button" data-v="pezzi">A confezioni</button><button type="button" data-v="livello">A livello</button></div></div>
      <div id="fPezzi">
        <div class="due">
          <label class="campo"><span>Quante ne hai</span><input id="fQta" type="number" inputmode="numeric" min="0" step="1" value="${esc(d.qta)}"></label>
          <label class="campo"><span>Tipo (facoltativo)</span><input id="fUnita" value="${esc(d.unita)}" placeholder="scatole, vasetti…"></label>
        </div>
        <label class="campo"><span>Avvisami quando ne restano (vuoto = mai)</span><input id="fSoglia" type="number" inputmode="numeric" min="0" step="1" value="${d.modo === "pezzi" ? esc(d.soglia) : ""}" placeholder="es. 1"></label>
      </div>
      <div id="fLivello">
        <div class="campo"><span>Quanto ne resta</span><div class="scelta" id="fLiv">${[3, 2, 1, 0].map(i => `<button type="button" data-v="${i}">${LIVELLI[i]}</button>`).join("")}</div></div>
        <div class="campo"><span>Mettilo in "da comprare" quando è</span><div class="scelta" id="fSogliaLiv"><button type="button" data-v="2">Metà</button><button type="button" data-v="1">Poco</button><button type="button" data-v="0">Finito</button><button type="button" data-v="">Mai</button></div></div>
      </div>
      <label class="campo"><span>Scadenza (facoltativa)</span><input id="fScad" type="date" value="${esc(d.scadenza || "")}"></label>
      <label class="spunta"><input type="checkbox" id="fOrto" ${d.orto ? "checked" : ""}> Dall'orto (portato dai genitori)</label>
      <label class="spunta"><input type="checkbox" id="fBase" ${d.base ? "checked" : ""}> Base da avere sempre in casa</label>
      <label class="campo"><span>Note</span><textarea id="fNote" rows="2">${esc(d.note)}</textarea></label>
      ${nuovo ? "" : `<button class="btn" id="fLista" style="width:100%;margin-top:4px">${sottoScorta(d) ? "È già nella spesa (sotto soglia)" : d.inLista ? "Togli dalla lista della spesa" : "Aggiungi alla lista della spesa"}</button>`}
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="fAnnulla">Annulla</button>` : `<button class="btn pericolo" id="fElimina">Elimina</button>`}
        <button class="btn primario" id="fSalva">Salva</button>
      </div>`, (s, chiudi) => {
      let luogo = d.luogo, modo = d.modo, livello = d.livello ?? 3, sogliaLiv = d.modo === "livello" ? String(d.soglia ?? "") : "1";
      let alimentoId = d.alimentoId || null;
      const collega = al => { alimentoId = al ? al.id : null; disegnaValori(); };
      const disegnaValori = () => {
        const al = alimentoId && alimenti.find(x => x.id === alimentoId);
        const box = $("#fValori", s);
        box.innerHTML = al
          ? `<div class="valori-link"><div><b>${esc(al.nome)}</b><div class="small muted">${fmtN(al.kcal)} kcal · P ${fmtN(al.p)} · C ${fmtN(al.c)} · G ${fmtN(al.g)} per 100 g</div></div></div>
             <div class="azioni-valori"><button type="button" class="btn" id="vCambia">Cambia</button><button type="button" class="btn" id="vModifica">Modifica valori</button><button type="button" class="btn" id="vTogli">Togli</button></div>`
          : `<div class="azioni-valori"><button type="button" class="btn" id="vScan">📷 Codice a barre</button><button type="button" class="btn" id="vCatalogo">Dal catalogo</button></div>`;
        const nomeOra = () => $("#fNome", s).value.trim();
        const b = id => $(id, box);
        if (b("#vScan")) b("#vScan").onclick = () => alimentoDaCodice(nomeOra(), collega);
        if (b("#vCatalogo")) b("#vCatalogo").onclick = () => scegliAlimento(nomeOra(), collega);
        if (b("#vCambia")) b("#vCambia").onclick = () => scegliAlimento(nomeOra(), collega);
        if (b("#vModifica")) b("#vModifica").onclick = () => formAlimento(al, { onSalvato: collega });
        if (b("#vTogli")) b("#vTogli").onclick = () => collega(null);
      };
      disegnaValori();
      const mostra = () => { $("#fPezzi", s).hidden = modo !== "pezzi"; $("#fLivello", s).hidden = modo !== "livello"; };
      scelta($("#fLuogo", s), luogo, v => luogo = v);
      scelta($("#fModo", s), modo, v => { modo = v; mostra(); });
      scelta($("#fLiv", s), livello, v => livello = Number(v));
      scelta($("#fSogliaLiv", s), sogliaLiv, v => sogliaLiv = v);
      mostra();
      if (nuovo) setTimeout(() => $("#fNome", s).focus(), 50);

      $("#fSalva", s).onclick = async () => {
        const nome = $("#fNome", s).value.trim();
        if (!nome) { $("#fNome", s).focus(); toast("Scrivi il nome del prodotto"); return; }
        const soglia = modo === "pezzi" ? $("#fSoglia", s).value.trim() : sogliaLiv;
        const dati = {
          nome, luogo, modo,
          qta: modo === "pezzi" ? Math.max(0, parseInt($("#fQta", s).value, 10) || 0) : null,
          unita: modo === "pezzi" ? $("#fUnita", s).value.trim() : "",
          livello: modo === "livello" ? livello : null,
          soglia: soglia === "" ? null : Number(soglia),
          scadenza: $("#fScad", s).value || null,
          orto: $("#fOrto", s).checked,
          base: $("#fBase", s).checked,
          note: $("#fNote", s).value.trim(),
          alimentoId: alimentoId || null,
          aggiornato: new Date().toISOString()
        };
        try {
          if (nuovo) await store.collection("prodotti").add(Object.assign({ creato: dati.aggiornato }, dati));
          else await store.collection("prodotti").doc(p.id).set(Object.assign({}, stripId(p), dati));
          chiudi();
        } catch (e) { errore(e); }
      };
      if (!nuovo) $("#fLista", s).onclick = async () => {
        if (sottoScorta(d)) return;
        try { await store.collection("prodotti").doc(p.id).update({ inLista: !d.inLista }); toast(d.inLista ? "Tolto dalla spesa" : "Aggiunto alla spesa"); chiudi(); } catch (e) { errore(e); }
      };
      if (nuovo) $("#fAnnulla", s).onclick = chiudi;
      else $("#fElimina", s).onclick = async () => {
        if (!confirm(`Eliminare "${p.nome}"?`)) return;
        try { await store.collection("prodotti").doc(p.id).delete(); chiudi(); } catch (e) { errore(e); }
      };
    });
  }
  const stripId = o => { const c = Object.assign({}, o); delete c.id; return c; };

  /* ---------- ALIMENTI (catalogo degli ingredienti, valori per 100 g) ---------- */
  const GRUPPI_ALIM = ["Carboidrati", "Proteine", "Legumi", "Latticini", "Grassi", "Verdure", "Frutta", "Colazione e snack", "Condimenti", "Altro"];
  const numero = v => { const t = String(v ?? "").trim().replace(",", "."); if (t === "") return null; const n = Number(t); return isFinite(n) ? n : NaN; };
  const fmtN = n => n == null ? "–" : (Math.round(n * 10) / 10).toLocaleString("it-IT");
  const kcalDaMacro = (p, c, g) => Math.round(4 * (p || 0) + 4 * (c || 0) + 9 * (g || 0));

  async function caricaAlimentiBase() {
    const btn = $("#caricaAlim"); if (btn) { btn.disabled = true; btn.textContent = "Carico…"; }
    try {
      const gia = new Set(alimenti.map(a => (a.nome || "").toLowerCase()));
      const nuovi = (window.AP_ALIMENTI_BASE || []).filter(r => !gia.has(r[0].toLowerCase()));
      const ora = new Date().toISOString();
      for (let i = 0; i < nuovi.length; i += 12) {
        await Promise.all(nuovi.slice(i, i + 12).map(r => store.collection("alimenti").add({
          nome: r[0], kcal: r[1], p: r[2], c: r[3], g: r[4], gruppo: r[5], stato: r[6], occhio: r[7], note: r[8] || "", origine: "base", creato: ora })));
      }
      toast(`Caricati ${nuovi.length} ingredienti`);
    } catch (e) { errore(e); if (btn) { btn.disabled = false; btn.textContent = "Riprova"; } }
  }

  function renderAlimenti(el) {
    if (!alimenti.length) {
      const n = (window.AP_ALIMENTI_BASE || []).length;
      el.innerHTML = `<div class="vuoto"><b>Nessun alimento</b>Qui ci sono i valori nutrizionali per 100 g degli ingredienti che usate: serviranno per calcolare i macro di ricette e giornate.<br><br>
        <button class="btn primario" id="caricaAlim">Carica i ${n} ingredienti di partenza</button><br><br><span class="small">Oppure premi + per aggiungerne uno tuo.</span></div>`;
      $("#caricaAlim", el).onclick = caricaAlimentiBase;
      return;
    }
    const q = testoCerca.trim().toLowerCase();
    const lista = alimenti.filter(a => !q || (a.nome || "").toLowerCase().includes(q) || (a.note || "").toLowerCase().includes(q))
      .sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    if (!lista.length) { el.innerHTML = `<div class="vuoto">Nessun alimento trovato.<br><br><button class="btn" id="nuovoDaCerca">Aggiungi “${esc(testoCerca.trim())}”</button></div>`; $("#nuovoDaCerca", el).onclick = () => formAlimento(null, testoCerca.trim()); return; }
    const gruppoDi = a => GRUPPI_ALIM.includes(a.gruppo) ? a.gruppo : "Altro";
    el.innerHTML = `<p class="muted small" style="margin:0 6px 4px">Valori per 100 g (crudo, se non è scritto “cotto”) · carboidrati senza fibre</p>` +
      GRUPPI_ALIM.map(gr => [gr, lista.filter(a => gruppoDi(a) === gr)]).filter(([, as]) => as.length).map(([gr, as]) => `
      <h2 class="gruppo">${esc(gr)}</h2>
      <div class="lista">${as.map(rigaAlimento).join("")}</div>`).join("");
    el.querySelectorAll("[data-alim]").forEach(b => b.onclick = () => formAlimento(alimenti.find(a => a.id === b.dataset.alim)));
  }

  function rigaAlimento(a) {
    const tag = [];
    if (a.stato === "cotto") tag.push(`<span class="tag">cotto</span>`);
    if (a.origine !== "base") tag.push(`<span class="tag casa">tuo</span>`);
    return `<div class="riga">
      <div class="info"><button class="apri" data-alim="${a.id}"><div class="nome">${esc(a.nome)}</div>
        <div class="sotto macro-riga">${tag.join("")}<span><b>${fmtN(a.kcal)}</b> kcal</span><span>P ${fmtN(a.p)}</span><span>C ${fmtN(a.c)}</span><span>G ${fmtN(a.g)}</span></div></button></div>
    </div>`;
  }

  /* opz: stringa (nome iniziale) oppure { nome, prefill: {nome,kcal,p,c,g,codice,fonte}, onSalvato(alimento) } */
  function formAlimento(a, opz) {
    if (typeof opz === "string") opz = { nome: opz };
    opz = opz || {};
    const nuovo = !a;
    const pf = opz.prefill || {};
    const d = Object.assign({ nome: opz.nome || "", gruppo: "Altro", stato: "crudo", kcal: null, p: null, c: null, g: null, occhio: null, note: "", codice: "" }, a || {});
    if (pf.nome && !a) d.nome = pf.nome;
    ["kcal", "p", "c", "g"].forEach(k => { if (pf[k] != null) d[k] = pf[k]; });
    if (pf.codice) d.codice = pf.codice;
    if (pf.fonte === "off" && !d.note) d.note = "Valori da Open Food Facts" + (pf.quantita ? ` · confezione ${pf.quantita}` : "");
    if (pf.fonte) d.stato = a ? d.stato : "—";
    const v = x => x == null ? "" : String(x).replace(".", ",");
    apriScheda(`
      <h3>${nuovo ? "Nuovo alimento" : "Modifica alimento"}</h3>
      <label class="campo"><span>Nome</span><input id="aNome" value="${esc(d.nome)}" placeholder="es. Yogurt alla frutta Lidl" autocomplete="off"></label>
      <label class="campo"><span>Gruppo</span><select id="aGruppo">${GRUPPI_ALIM.map(g => `<option${g === d.gruppo ? " selected" : ""}>${esc(g)}</option>`).join("")}</select></label>
      <div class="campo"><span>I valori sono riferiti all'alimento</span><div class="scelta" id="aStato"><button type="button" data-v="crudo">Crudo</button><button type="button" data-v="cotto">Cotto</button><button type="button" data-v="—">Pronto</button></div></div>
      <p class="muted small" style="margin:4px 2px 8px">Valori per 100 g, come nella tabella dell'etichetta. Carboidrati: quelli totali, senza le fibre.</p>
      <div class="azioni-valori">
        <button type="button" class="btn" id="aScan">📷 Codice a barre</button>
        <label class="btn" id="aFotoBtn">🖼 Foto tabella<input type="file" id="aFoto" accept="image/*" capture="environment" hidden></label>
      </div>
      <p class="fonte-valori" id="aFonte"${pf.fonte ? "" : " hidden"}>${pf.fonte === "off" ? (pf.completo === false ? "Trovato su Open Food Facts, ma mancano alcuni valori: completali dall'etichetta." : "Trovato su Open Food Facts: controlla che i numeri corrispondano all'etichetta.") : pf.fonte === "nontrovato" ? "Non l'ho trovato su Open Food Facts: fai una foto della tabella o scrivi i valori." : ""}</p>
      <p class="muted small" id="aCodice"${d.codice ? "" : " hidden"} style="margin:0 2px 8px">Codice a barre: ${esc(d.codice)}</p>
      <div class="due">
        <label class="campo"><span>Proteine (g)</span><input id="aP" inputmode="decimal" value="${esc(v(d.p))}" placeholder="0"></label>
        <label class="campo"><span>Carboidrati (g)</span><input id="aC" inputmode="decimal" value="${esc(v(d.c))}" placeholder="0"></label>
      </div>
      <div class="due">
        <label class="campo"><span>Grassi (g)</span><input id="aG" inputmode="decimal" value="${esc(v(d.g))}" placeholder="0"></label>
        <label class="campo"><span>Energia (kcal)</span><input id="aK" inputmode="decimal" value="${esc(v(d.kcal))}" placeholder="auto"></label>
      </div>
      <p class="muted small" id="aStima" style="margin:-4px 2px 10px"></p>
      <label class="campo"><span>Se lo usi “a occhio”, quanti grammi contare (facoltativo)</span><input id="aOcchio" inputmode="numeric" value="${esc(v(d.occhio))}" placeholder="es. 150 per una porzione di verdura"></label>
      <label class="campo"><span>Note</span><textarea id="aNote" rows="2">${esc(d.note)}</textarea></label>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="aAnnulla">Annulla</button>` : `<button class="btn pericolo" id="aElimina">Elimina</button>`}
        <button class="btn primario" id="aSalva">Salva</button>
      </div>`, (s, chiudi) => {
      let stato = d.stato || "crudo";
      scelta($("#aStato", s), stato, x => stato = x);
      const stima = () => {
        const p = numero($("#aP", s).value), c = numero($("#aC", s).value), g = numero($("#aG", s).value), k = numero($("#aK", s).value);
        const calc = kcalDaMacro(p, c, g);
        let t = (p || c || g) ? `Dai macro risultano circa ${calc} kcal.` : "";
        if (k && calc && Math.abs(k - calc) > Math.max(25, k * 0.15)) t += " Controlla: le kcal scritte sono parecchio diverse.";
        if ((p || 0) + (c || 0) + (g || 0) > 100) t = "Proteine + carboidrati + grassi superano 100 g: controlla i numeri.";
        $("#aStima", s).textContent = t;
      };
      ["#aP", "#aC", "#aG", "#aK"].forEach(id => $(id, s).oninput = stima);
      stima();
      let codice = d.codice || "";
      const fonte = t => { const f = $("#aFonte", s); f.hidden = !t; f.textContent = t || ""; };
      const riempi = (v, sovrascriviNome) => {
        const metti = (id, x) => { if (x != null) $(id, s).value = String(x).replace(".", ","); };
        metti("#aP", v.p); metti("#aC", v.c); metti("#aG", v.g); metti("#aK", v.kcal);
        if (v.nome && (sovrascriviNome || !$("#aNome", s).value.trim())) $("#aNome", s).value = v.nome;
        stima();
      };
      $("#aScan", s).onclick = async () => {
        const c = await window.APValori.scansiona();
        if (!c) return;
        const gia = alimenti.find(x => x.codice === c && (!a || x.id !== a.id));
        if (gia) {
          if (!confirm(`Questo prodotto è già nel catalogo come “${gia.nome}”. Vuoi usare quello?`)) return;
          chiudi();
          if (opz.onSalvato) opz.onSalvato(gia); else formAlimento(gia);
          return;
        }
        codice = c; const ec = $("#aCodice", s); ec.hidden = false; ec.textContent = "Codice a barre: " + c;
        fonte("Cerco su Open Food Facts…");
        try {
          const off = await window.APValori.cercaOFF(c);
          if (!off) { fonte("Non l'ho trovato su Open Food Facts: fai una foto della tabella o scrivi i valori."); return; }
          riempi(off, false);
          if (off.quantita && !$("#aNote", s).value.trim()) $("#aNote", s).value = "Valori da Open Food Facts · confezione " + off.quantita;
          fonte(off.completo ? "Trovato su Open Food Facts: controlla che i numeri corrispondano all'etichetta." : "Trovato su Open Food Facts, ma mancano alcuni valori: completali dall'etichetta.");
        } catch (e) { fonte(e.message); }
      };
      $("#aFoto", s).onchange = async e => {
        const f = e.target.files && e.target.files[0]; e.target.value = "";
        if (!f) return;
        fonte("Leggo la foto… (la prima volta scarica il lettore, ci vuole qualche secondo)");
        try {
          const v = await window.APValori.leggiFoto(f, n => fonte(`Leggo la foto… ${n}%`));
          const trovati = ["kcal", "p", "c", "g"].filter(k => v[k] != null).length;
          if (!trovati) { fonte("Non sono riuscita a leggere i valori: riprova con la tabella dritta e ben illuminata, o scrivili a mano."); return; }
          riempi(v, false);
          fonte(trovati === 4 ? "Valori letti dalla foto: controllali uno per uno, la lettura può sbagliare." : "Ho letto solo alcuni valori dalla foto: controlla e completa gli altri.");
        } catch (err) { fonte(err.message || "Non sono riuscita a leggere la foto"); }
      };
      if (nuovo) setTimeout(() => $("#aNome", s).focus(), 50);
      const an = $("#aAnnulla", s); if (an) an.onclick = chiudi;
      const el = $("#aElimina", s); if (el) el.onclick = async () => {
        if (!confirm(`Eliminare “${d.nome}” dal catalogo?`)) return;
        try { await store.collection("alimenti").doc(a.id).delete(); chiudi(); toast("Eliminato"); } catch (e) { errore(e); }
      };
      $("#aSalva", s).onclick = async () => {
        const nome = $("#aNome", s).value.trim();
        if (!nome) { $("#aNome", s).focus(); toast("Scrivi il nome dell'alimento"); return; }
        const doppio = alimenti.find(x => (x.nome || "").toLowerCase() === nome.toLowerCase() && (!a || x.id !== a.id));
        if (doppio) { toast("C'è già un alimento con questo nome"); return; }
        const p = numero($("#aP", s).value), c = numero($("#aC", s).value), g = numero($("#aG", s).value);
        let kcal = numero($("#aK", s).value), occhio = numero($("#aOcchio", s).value);
        if ([p, c, g, kcal, occhio].some(x => Number.isNaN(x) || (x != null && x < 0))) { toast("Controlla i numeri: solo cifre, con la virgola"); return; }
        if (p == null && c == null && g == null) { toast("Scrivi almeno proteine, carboidrati e grassi"); return; }
        if ((p || 0) + (c || 0) + (g || 0) > 100) { toast("Proteine + carboidrati + grassi non possono superare 100 g"); return; }
        if (kcal == null) kcal = kcalDaMacro(p, c, g);
        const dati = { nome, gruppo: $("#aGruppo", s).value, stato, kcal, p: p || 0, c: c || 0, g: g || 0, occhio, note: $("#aNote", s).value.trim(), codice: codice || "", aggiornato: new Date().toISOString() };
        try {
          let id;
          if (nuovo) id = (await store.collection("alimenti").add(Object.assign({ origine: "mio", creato: dati.aggiornato }, dati))).id;
          else { id = a.id; await store.collection("alimenti").doc(a.id).set(Object.assign({}, stripId(a), dati)); }
          chiudi();
          if (opz.onSalvato) opz.onSalvato(Object.assign({ id }, dati));
        } catch (e) { errore(e); }
      };
    });
  }

  const PAROLE_VUOTE = ["con", "del", "della", "dei", "delle", "allo", "alla", "alle", "per", "senza", "scatola", "vasetto", "confezione", "bio"];
  /* Scegli un alimento dal catalogo (per collegarlo a un prodotto della dispensa) */
  function scegliAlimento(cercaIniziale, onScelta) {
    apriScheda(`
      <h3>Scegli dal catalogo</h3>
      <input class="cerca" id="sCerca" type="search" placeholder="Cerca un alimento…" value="${esc(cercaIniziale || "")}" autocomplete="off">
      <div id="sLista" class="lista" style="margin-top:8px"></div>
      <div class="azioni"><button class="btn" id="sAnnulla">Annulla</button><button class="btn primario" id="sNuovo">+ Nuovo alimento</button></div>`, (s, chiudi) => {
      const disegna = () => {
        const parole = $("#sCerca", s).value.trim().toLowerCase().split(/\s+/).filter(w => w.length > 2 && !PAROLE_VUOTE.includes(w));
        const punti = a => { const n = (a.nome || "").toLowerCase(); return parole.filter(w => n.includes(w)).length; };
        let lista = alimenti.map(a => [a, punti(a)]).filter(([, k]) => !parole.length || k > 0)
          .sort((x, y) => y[1] - x[1] || (x[0].nome || "").localeCompare(y[0].nome || "", "it")).slice(0, 40).map(([a]) => a);
        $("#sLista", s).innerHTML = lista.length ? lista.map(rigaAlimento).join("") : `<div class="vuoto" style="padding:1rem">Nessun alimento trovato.</div>`;
        s.querySelectorAll("[data-alim]").forEach(b => b.onclick = () => { const a = alimenti.find(x => x.id === b.dataset.alim); chiudi(); onScelta(a); });
      };
      $("#sCerca", s).oninput = disegna; disegna();
      $("#sAnnulla", s).onclick = chiudi;
      $("#sNuovo", s).onclick = () => { const n = $("#sCerca", s).value.trim(); chiudi(); formAlimento(null, { nome: n, onSalvato: onScelta }); };
    });
  }

  /* Dal codice a barre: se il prodotto è già nel catalogo lo usa, altrimenti cerca su Open Food Facts e apre la scheda da confermare */
  async function alimentoDaCodice(nomeProdotto, onScelta) {
    const c = await window.APValori.scansiona();
    if (!c) return;
    const gia = alimenti.find(x => x.codice === c);
    if (gia) { toast(`Già nel catalogo: ${gia.nome}`); onScelta(gia); return; }
    toast("Cerco su Open Food Facts…");
    let off = null, fonte = "nontrovato";
    try { off = await window.APValori.cercaOFF(c); if (off) fonte = "off"; } catch (e) { toast(e.message); }
    formAlimento(null, { nome: nomeProdotto, prefill: Object.assign({}, off || {}, { codice: c, fonte, nome: off && off.nome ? off.nome : nomeProdotto }), onSalvato: onScelta });
  }

  /* ---------- PREPARAZIONI DI CASA ---------- */
  const MODELLI_PREP = [
    { nome: "Pane", unita: "pagnotte", resa: 1, luogo: "dispensa" },
    { nome: "Cereali cotti", unita: "g", resa: 750, luogo: "frigo" },
    { nome: "Seitan", unita: "porzioni", resa: null, luogo: "freezer" },
    { nome: "Legumi cotti", unita: "sacchetti", resa: null, luogo: "freezer" },
    { nome: "Verdure cotte", unita: "sacchetti", resa: null, luogo: "freezer" },
    { nome: "Pesto", unita: "vasetti", resa: null, luogo: "freezer" },
    { nome: "Muffin fit", unita: "pezzi", resa: null, luogo: "frigo" }
  ];
  const passoPrep = x => (x.unita || "").trim().toLowerCase() === "g" ? 50 : 1;
  const fmtQta = x => `${Number(x.qta) || 0}${(x.unita || "").trim().toLowerCase() === "g" ? " g" : x.unita ? " " + esc(x.unita) : ""}`;
  const prepBassa = x => haSoglia(x) && (Number(x.qta) || 0) <= Number(x.soglia);
  function quandoFatto(x) {
    if (!x.fatto) return "";
    const oggi = new Date(); oggi.setHours(0, 0, 0, 0);
    const g = Math.round((oggi - new Date(x.fatto + "T00:00:00")) / 86400000);
    return g <= 0 ? "fatto oggi" : g === 1 ? "fatto ieri" : `fatto ${g} giorni fa`;
  }
  const oggiISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

  function renderPreparazioni(view) {
    const mancanti = MODELLI_PREP.filter(m => !prep.some(x => (x.nome || "").toLowerCase() === m.nome.toLowerCase()));
    const lista = prep.slice().sort((a, b) => (prepBassa(b) - prepBassa(a)) || (a.nome || "").localeCompare(b.nome || "", "it"));
    view.innerHTML = `
      ${lista.length ? `<div class="lista">${lista.map(x => {
        const basso = prepBassa(x);
        const sotto = [];
        if (basso) sotto.push(`<span class="tag warn">da rifare</span>`);
        sotto.push(`<span>${esc(nomeLuogo(x.luogo))}</span>`);
        const qf = quandoFatto(x); if (qf) sotto.push(`<span>${qf}</span>`);
        return `<div class="riga">
          <div class="info"><button class="apri" data-apri-prep="${x.id}"><div class="nome">${esc(x.nome)}</div><div class="sotto">${sotto.join("")}</div></button></div>
          <div class="contatore"><button data-pmeno="${x.id}" aria-label="Meno">−</button><span class="val" style="min-width:52px">${fmtQta(x)}</span><button data-ppiu="${x.id}" aria-label="Più">+</button></div>
        </div>`;
      }).join("")}</div>` : `<div class="vuoto"><b>Nessuna preparazione</b>Aggiungi quelle che fai in casa: avrai l'avviso "da rifare" quando scendono sotto la soglia.</div>`}
      ${mancanti.length ? `<h2 class="gruppo">Aggiungi al volo</h2><div class="chips" style="flex-wrap:wrap">${mancanti.map(m => `<button class="chip" data-modello="${esc(m.nome)}">+ ${esc(m.nome)}</button>`).join("")}</div>` : ""}`;
    view.querySelectorAll("[data-apri-prep]").forEach(b => b.onclick = () => formPrep(prep.find(x => x.id === b.dataset.apriPrep)));
    view.querySelectorAll("[data-ppiu]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.ppiu, +1));
    view.querySelectorAll("[data-pmeno]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.pmeno, -1));
    view.querySelectorAll("[data-modello]").forEach(b => b.onclick = () => formPrep(null, MODELLI_PREP.find(m => m.nome === b.dataset.modello)));
  }

  async function cambiaPrep(id, verso) {
    const x = prep.find(p => p.id === id); if (!x) return;
    const qta = Math.max(0, (Number(x.qta) || 0) + verso * passoPrep(x));
    try { await store.collection("preparazioni").doc(id).update({ qta }); } catch (e) { errore(e); }
  }

  /* "Rifatto": torna alla quantità che fai di solito (se l'hai indicata) e segna la data */
  async function rifatto(id) {
    const x = prep.find(p => p.id === id); if (!x) return;
    const r = await chiediQuantita({ titolo: `${x.nome}: rifatto`, testo: "Quanta ne hai fatta?", valore: x.resa || "", unita: (x.unita || "").trim().toLowerCase() === "g" ? "g" : (x.unita || ""), passo: passoPrep(x), ricorda: !x.resa, conferma: "Aggiungi" });
    if (!r) return;
    const patch = { fatto: oggiISO(), qta: (Number(x.qta) || 0) + r.qta };
    if (r.ricorda && r.qta) patch.resa = r.qta;
    try { await store.collection("preparazioni").doc(id).update(patch); toast(`${x.nome}: ora ${fmtQta(Object.assign({}, x, patch))}`); } catch (e) { errore(e); }
  }

  function formPrep(x, modello) {
    const nuovo = !x;
    const d = Object.assign({ nome: "", luogo: "freezer", unita: "porzioni", qta: 0, resa: null, soglia: null, fatto: null, note: "" }, modello || {}, x || {});
    apriScheda(`
      <h3>${nuovo ? "Nuova preparazione" : esc(d.nome)}</h3>
      <label class="campo"><span>Nome</span><input id="pNome" value="${esc(d.nome)}" placeholder="es. Seitan" autocomplete="off"></label>
      <div class="campo"><span>Dove la tieni</span><div class="scelta" id="pLuogo">${LUOGHI.map(l => `<button type="button" data-v="${l.id}">${esc(l.nome)}</button>`).join("")}</div></div>
      <div class="due">
        <label class="campo"><span>Quanta ne hai</span><input id="pQta" type="number" inputmode="numeric" min="0" value="${esc(d.qta ?? 0)}"></label>
        <label class="campo"><span>Unità</span><input id="pUnita" value="${esc(d.unita)}" placeholder="porzioni, g, sacchetti…"></label>
      </div>
      <div class="due">
        <label class="campo"><span>Avvisami sotto (vuoto = mai)</span><input id="pSoglia" type="number" inputmode="numeric" min="0" value="${esc(d.soglia ?? "")}" placeholder="es. 2"></label>
        <label class="campo"><span>Di solito ne faccio</span><input id="pResa" type="number" inputmode="numeric" min="0" value="${esc(d.resa ?? "")}" placeholder="facoltativo"></label>
      </div>
      <label class="campo"><span>Ultima volta che l'hai fatta</span><input id="pFatto" type="date" value="${esc(d.fatto || "")}"></label>
      <label class="campo"><span>Note</span><textarea id="pNote" rows="2" placeholder="es. dura circa 2 settimane">${esc(d.note)}</textarea></label>
      ${nuovo ? "" : `<button class="btn primario" id="pRifatto" style="width:100%;margin-bottom:4px">L'ho appena rifatta</button>`}
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="pAnnulla">Annulla</button>` : `<button class="btn pericolo" id="pElimina">Elimina</button>`}
        <button class="btn${nuovo ? " primario" : ""}" id="pSalva">Salva</button>
      </div>`, (s, chiudi) => {
      let luogo = d.luogo;
      scelta($("#pLuogo", s), luogo, v => luogo = v);
      const num = v => { v = String(v).trim(); return v === "" ? null : Math.max(0, Number(v) || 0); };
      const leggi = () => ({
        nome: $("#pNome", s).value.trim(), luogo,
        qta: num($("#pQta", s).value) ?? 0,
        unita: $("#pUnita", s).value.trim(),
        soglia: num($("#pSoglia", s).value),
        resa: num($("#pResa", s).value),
        fatto: $("#pFatto", s).value || null,
        note: $("#pNote", s).value.trim()
      });
      const salva = async dati => {
        if (!dati.nome) { $("#pNome", s).focus(); toast("Scrivi il nome"); return false; }
        if (nuovo) await store.collection("preparazioni").add(dati);
        else await store.collection("preparazioni").doc(x.id).set(dati);
        return true;
      };
      $("#pSalva", s).onclick = async () => { try { if (await salva(leggi())) chiudi(); } catch (e) { errore(e); } };
      if (nuovo) $("#pAnnulla", s).onclick = chiudi;
      else {
        $("#pRifatto", s).onclick = async () => {
          const dati = leggi();
          try { if (!(await salva(dati))) return; } catch (e) { return errore(e); }
          chiudi();
          setTimeout(() => rifatto(x.id), 80);
        };
        $("#pElimina", s).onclick = async () => {
          if (!confirm(`Eliminare "${x.nome}"?`)) return;
          try { await store.collection("preparazioni").doc(x.id).delete(); chiudi(); } catch (e) { errore(e); }
        };
      }
    });
  }

  /* ---------- RICETTE: scheletri e varianti ---------- */
  const S_ = (nome, tipo, quantita = "", sugg = "", obblig = true) => ({ nome, tipo, quantita, sugg, obblig });
  const SCHELETRI_BASE = [
    { nome: "Pasta", et: "🍱🧊", prom: "scongela sugo/pesto la sera prima", slot: [S_("Carboidrato", "pesato", "~80 g", "formato di pasta"), S_("Base sugo", "occhio", "", "pomodoro, bianca, crema di verdure, pesto, olio"), S_("Proteina", "pesato", "", "tonno, ceci, salsiccia, seitan, ricotta", false), S_("Verdura", "occhio", "", "", false), S_("Grasso", "pesato", "~10 g", "olio EVO, burro"), S_("Extra", "occhio", "", "grana, pangrattato tostato, frutta secca", false)] },
    { nome: "Lasagne", et: "🍱🧊", prom: "scongela ragù la sera prima", slot: [S_("Carboidrato", "pesato", "~70 g", "sfoglia"), S_("Ripieno", "occhio", "", "ragù, verdure, pesto, funghi"), S_("Proteina", "pesato", "", "macinato, seitan, ricotta, mozzarella"), S_("Legante", "occhio", "", "besciamella, ricotta, crema di verdure"), S_("Verdura", "occhio", "", "", false), S_("Extra", "occhio", "", "grana", false)] },
    { nome: "Risotto", et: "🍱", prom: "scongela il brodo", slot: [S_("Carboidrato", "pesato", "~80 g", "riso, orzo, farro"), S_("Base", "occhio", "", "brodo vegetale, di carne, di funghi"), S_("Protagonista", "occhio", "", "zucca, funghi, radicchio, asparagi, zafferano"), S_("Proteina", "pesato", "", "salsiccia, gamberi, formaggio", false), S_("Grasso e mantecatura", "pesato", "~10 g + ~10 g", "burro/olio + grana")] },
    { nome: "Riso con altro", et: "🍱", prom: "marina la proteina la sera prima", slot: [S_("Carboidrato", "pesato", "~80 g crudi", "basmati, integrale, venere, cereali cotti"), S_("Proteina", "pesato", "", "pollo, tofu, uova, seitan, legumi, pesce"), S_("Verdura", "occhio"), S_("Salsa", "occhio", "", "soia, yogurt, curry, teriyaki"), S_("Grasso", "pesato", "", "olio, semi, avocado", false)] },
    { nome: "Purè con altro", et: "🍱🧊", prom: "", slot: [S_("Carboidrato", "pesato", "~250 g patate", "patate, patate dolci, zucca, cavolfiore"), S_("Legante", "occhio", "", "latte, bevanda vegetale, yogurt"), S_("Grasso", "pesato", "~10 g", "burro, olio"), S_("Accompagnamento proteico", "pesato", "", "polpette, brasato, salsiccia, uova, seitan"), S_("Verdura", "occhio", "", "", false)] },
    { nome: "Torta salata", et: "🍱🧊", prom: "scongela spinaci o verdure cotte", slot: [S_("Base", "pesato", "~1/6 di rotolo", "sfoglia, brisée, pasta matta"), S_("Verdura", "occhio", "", "spinaci, zucchine, porri, zucca, funghi"), S_("Legante", "pesato", "", "uova, albumi, ricotta, yogurt greco"), S_("Proteina extra", "pesato", "", "prosciutto, salmone, feta, tofu", false), S_("Formaggio", "pesato", "", "grana, scamorza", false)] },
    { nome: "Gnocchi", et: "🧊", prom: "scongela gnocchi o sugo", slot: [S_("Carboidrato", "pesato", "~200 g freschi", "di patate, di zucca, alla romana"), S_("Condimento", "occhio", "", "pomodoro, burro e salvia, pesto, gorgonzola"), S_("Proteina", "pesato", "", "salsiccia, speck, ricotta", false), S_("Grasso", "pesato", "~10 g"), S_("Extra", "occhio", "", "grana", false)] },
    { nome: "Brasato / stufato", et: "🍱🧊", prom: "scongela 2 sere prima, marina la sera prima", slot: [S_("Proteina", "pesato", "~130 g crudi", "manzo, maiale, pollo, seitan"), S_("Liquido", "occhio", "", "vino, birra, brodo, passata"), S_("Soffritto", "occhio", "", "cipolla, carota, sedano"), S_("Verdura extra", "occhio", "", "patate, funghi, piselli", false), S_("Grasso", "pesato", "~10 g"), S_("Accompagnamento", "pesato", "", "polenta, purè, pane, riso")] },
    { nome: "Carne pulled", et: "🍱🧊", prom: "scongela 2 sere prima, marina la sera prima", slot: [S_("Proteina", "pesato", "~130 g crudi", "pollo, maiale, manzo, jackfruit"), S_("Spezie / marinata", "occhio", "", "BBQ, messicana, agrodolce"), S_("Liquido", "occhio", "", "brodo, birra, salsa"), S_("Servizio", "pesato", "", "panino, tortilla, riso, patate"), S_("Verdura", "occhio", "", "coleslaw, cipolla in agrodolce", false)] },
    { nome: "Tavë kosi", et: "🍱", prom: "scongela la carne la sera prima", slot: [S_("Proteina", "pesato", "~130 g", "agnello, pollo"), S_("Carboidrato", "pesato", "~50 g", "riso, bulgur"), S_("Salsa", "occhio", "", "yogurt + uova + un po' di farina"), S_("Grasso", "pesato", "~10 g", "burro, olio"), S_("Aromi", "occhio", "", "aglio, origano, pepe", false)] },
    { nome: "Hamburger con patate e verdure", et: "🧊", prom: "scongela la sera prima", slot: [S_("Proteina", "pesato", "~120 g", "manzo, pollo, legumi, seitan"), S_("Carboidrato", "pesato", "~250 g patate o 1 panino", "patate al forno, panino"), S_("Verdura", "occhio", "", "al forno, grigliata, insalata"), S_("Grasso", "pesato", "~10 g"), S_("Extra", "occhio", "", "formaggio, salse", false)] },
    { nome: "Minestra / vellutata", et: "🧊", prom: "ammollo legumi la sera prima", slot: [S_("Base", "occhio", "", "brodo o acqua + verdure"), S_("Carboidrato", "pesato", "~50 g", "pastina, orzo, farro, crostini, patate", false), S_("Proteina", "pesato", "", "legumi, uova, grana, pollo", false), S_("Grasso", "pesato", "~10 g", "olio a crudo")] },
    { nome: "Uova alla turca", et: "", prom: "", slot: [S_("Proteina", "pesato", "2 uova", "uova in camicia"), S_("Base", "occhio", "", "yogurt greco all'aglio"), S_("Grasso", "pesato", "~10 g", "burro con paprika/peperoncino"), S_("Carboidrato", "pesato", "~60 g", "pane"), S_("Verdura", "occhio", "", "spinaci, insalata", false)] },
    { nome: "Cous cous", et: "🍱", prom: "", slot: [S_("Carboidrato", "pesato", "~70 g", "cous cous, bulgur, quinoa"), S_("Proteina", "pesato", "", "ceci, pollo, feta, tonno, tofu"), S_("Verdura", "occhio"), S_("Grasso e condimento", "pesato", "~10 g", "olio, limone, erbe"), S_("Extra", "occhio", "", "frutta secca, uvetta, spezie", false)] },
    { nome: "Legumi con condimenti", et: "🍱🧊", prom: "ammollo la sera prima (se secchi)", slot: [S_("Legumi", "pesato", "~200 g cotti", "ceci, lenticchie, fagioli, piselli"), S_("Modo", "occhio", "", "insalatona, in umido, curry, hummus, polpette"), S_("Carboidrato extra", "pesato", "", "pane, riso, crostini", false), S_("Verdura", "occhio", "", "", false), S_("Grasso", "pesato", "~10 g", "olio, tahina")] },
    { nome: "Libero", et: "", prom: "", slot: [S_("Ingrediente", "pesato", "", "", false), S_("Ingrediente", "occhio", "", "", false)] }
  ];
  const COLORI_SCH = ["#ffd3ea", "#d6f56a", "#d8ecff", "#ffe2c4", "#e6defe", "#d7f5ea"];
  const nuovoSlotId = () => Math.random().toString(36).slice(2, 8);

  async function caricaScheletriBase() {
    try {
      let i = 0;
      for (const b of SCHELETRI_BASE) {
        await store.collection("scheletri").add({ nome: b.nome, ordine: i++, etichette: b.et, promemoria: b.prom, slot: b.slot.map(x => Object.assign({ id: nuovoSlotId() }, x)) });
      }
      toast("Scheletri caricati: ora puoi modificarli");
    } catch (e) { errore(e); }
  }

  function stelle(n) { n = Number(n) || 0; return n ? "★".repeat(n) + "☆".repeat(5 - n) : ""; }

  function renderRicette() {
    if (scheletroAperto) { const sc = scheletri.find(x => x.id === scheletroAperto); if (sc) return renderScheletro(sc); scheletroAperto = null; }
    const lista = scheletri.slice().sort((a, b) => (a.ordine ?? 99) - (b.ordine ?? 99) || (a.nome || "").localeCompare(b.nome || "", "it"));
    if (!lista.length) {
      view.innerHTML = `<div class="vuoto"><b>Nessuno scheletro</b>Gli scheletri sono le tue preparazioni base (pasta, torta salata…) con gli ingredienti da riempire.<br><br>
        <button class="btn primario" id="caricaBase">Carica i miei 16 scheletri di partenza</button><br><br><span class="small">Oppure premi + per crearne uno da zero.</span></div>`;
      $("#caricaBase").onclick = caricaScheletriBase;
      return;
    }
    view.innerHTML = `<input class="cerca" id="cercaRic" type="search" placeholder="Cerca una ricetta o un ingrediente…" autocomplete="off">
      <div id="esitoRic"></div>
      <div class="griglia" id="grigliaSch">${lista.map((sc, i) => {
        const n = varianti.filter(v => v.scheletroId === sc.id).length;
        return `<button class="sch-card" data-sch="${sc.id}" style="background:${COLORI_SCH[i % COLORI_SCH.length]}">
          <span class="sch-nome">${esc(sc.nome)}</span>
          <span class="sch-info">${n ? `${n} ${n === 1 ? "variante" : "varianti"}` : "nessuna variante"}${sc.etichette ? ` · ${esc(sc.etichette)}` : ""}</span></button>`;
      }).join("")}</div>`;
    view.querySelectorAll("[data-sch]").forEach(b => b.onclick = () => { scheletroAperto = b.dataset.sch; render(); window.scrollTo(0, 0); });
    $("#cercaRic").oninput = e => {
      const q = e.target.value.trim().toLowerCase();
      $("#grigliaSch").hidden = !!q;
      if (!q) { $("#esitoRic").innerHTML = ""; return; }
      const trov = varianti.filter(v => (v.nome || "").toLowerCase().includes(q) || Object.values(v.ingr || {}).some(x => (x.testo || "").toLowerCase().includes(q)));
      $("#esitoRic").innerHTML = trov.length ? `<div class="lista">${trov.map(rigaVariante).join("")}</div>` : `<div class="vuoto">Nessuna variante trovata.</div>`;
      $("#esitoRic").querySelectorAll("[data-var]").forEach(b => b.onclick = () => vediVariante(varianti.find(v => v.id === b.dataset.var)));
    };
  }

  function rigaVariante(v) {
    const sc = scheletri.find(x => x.id === v.scheletroId);
    return `<div class="riga"><div class="info"><button class="apri" data-var="${v.id}"><div class="nome">${esc(v.nome)}</div>
      <div class="sotto">${v.voto ? `<span class="voto">${stelle(v.voto)}</span>` : ""}${sc ? `<span>${esc(sc.nome)}</span>` : ""}</div></button></div></div>`;
  }

  function renderScheletro(sc) {
    const vs = varianti.filter(v => v.scheletroId === sc.id).sort((a, b) => (b.voto || 0) - (a.voto || 0) || (a.nome || "").localeCompare(b.nome || "", "it"));
    view.innerHTML = `
      <div class="sett-nav" style="justify-content:flex-start;gap:12px"><button id="indietro" aria-label="Indietro">‹</button><b>${esc(sc.nome)}</b></div>
      <div class="lista scheletro">
        ${(sc.slot || []).map(x => `<div class="riga"><div class="info"><div class="nome">${esc(x.nome)}${x.obblig ? "" : ` <span class="muted small">(facoltativo)</span>`}</div>
          <div class="sotto"><span class="tag ${x.tipo === "pesato" ? "" : "casa"}">${x.tipo === "pesato" ? "pesato · " + CATEGORIE[catSlot(x)] : "a occhio"}</span>${x.quantita ? `<span>${esc(x.quantita)}</span>` : ""}${x.sugg ? `<span>${esc(x.sugg)}</span>` : ""}</div></div></div>`).join("")}
      </div>
      ${sc.promemoria ? `<p class="muted small" style="margin:8px 6px 0">⏰ ${esc(sc.promemoria)}</p>` : ""}
      <div class="azioni"><button class="btn" id="modSch">Modifica scheletro</button><button class="btn primario" id="nuovaVar">+ Nuova variante</button></div>
      <h2 class="gruppo">Le tue varianti</h2>
      ${vs.length ? `<div class="lista">${vs.map(rigaVariante).join("")}</div>` : `<div class="vuoto">Ancora nessuna variante. Crea la prima riempiendo gli slot.</div>`}`;
    $("#indietro").onclick = () => { scheletroAperto = null; render(); };
    $("#modSch").onclick = () => formScheletro(sc);
    $("#nuovaVar").onclick = () => formVariante(null, sc);
    view.querySelectorAll("[data-var]").forEach(b => b.onclick = () => vediVariante(varianti.find(v => v.id === b.dataset.var)));
  }

  function vediVariante(v) {
    if (!v) return;
    const sc = scheletri.find(x => x.id === v.scheletroId) || { slot: [] };
    const righe = (sc.slot || []).map(x => ({ x, val: (v.ingr || {})[x.id] })).filter(r => r.val && (r.val.testo || r.val.g));
    const passi = (v.passaggi || "").split("\n").map(t => t.trim()).filter(Boolean);
    apriScheda(`
      <h3>${esc(v.nome)}</h3>
      ${v.voto ? `<p class="voto" style="margin:-6px 0 10px;font-size:1.2rem">${stelle(v.voto)}</p>` : ""}
      <div class="lista" style="box-shadow:none;background:#f8f5ff">${righe.map(r => `<div class="riga"><div class="info"><div class="sotto" style="font-size:.78rem">${esc(r.x.nome)}</div>
        <div class="nome" style="white-space:normal">${esc(r.val.testo || "")}${r.val.g && r.x.tipo === "pesato" ? ` <span class="tag">G ${esc(r.val.g)} g</span> <span class="tag casa">F ${arrot(r.val.g * (fattori()[catSlot(r.x)] || 1))} g</span>` : ""}</div></div></div>`).join("") || `<div class="riga muted">Nessun ingrediente segnato</div>`}</div>
      ${passi.length ? `<h2 class="gruppo">Procedimento</h2><ol class="passi">${passi.map(t => `<li>${esc(t)}</li>`).join("")}</ol>` : ""}
      ${v.note ? `<h2 class="gruppo">Note</h2><p style="white-space:pre-wrap;margin:0">${esc(v.note)}</p>` : ""}
      <div class="azioni"><button class="btn" id="vDup">Duplica</button><button class="btn primario" id="vMod">Modifica</button></div>`, (s, chiudi) => {
      $("#vMod", s).onclick = () => { chiudi(); formVariante(v, sc); };
      $("#vDup", s).onclick = () => { chiudi(); formVariante(Object.assign({}, v, { id: null, nome: v.nome + " (copia)", voto: 0 }), sc, true); };
    });
  }

  function formVariante(v, sc, copia = false) {
    const nuovo = !v || copia;
    const d = Object.assign({ nome: "", ingr: {}, passaggi: "", note: "", voto: 0 }, v || {});
    let voto = Number(d.voto) || 0;
    apriScheda(`
      <h3>${nuovo ? "Nuova variante" : "Modifica variante"}</h3>
      <p class="muted small" style="margin:-6px 0 10px">${esc(sc.nome)} · i grammi sono <b>una porzione di Giada</b>: quelli di Francesco li calcola l'app</p>
      <label class="campo"><span>Nome</span><input id="vNome" value="${esc(d.nome)}" placeholder="es. Pasta zucca e ceci" autocomplete="off"></label>
      ${(sc.slot || []).map(x => { const val = d.ingr[x.id] || {}; return `
        <div class="campo slot-campo"><span>${esc(x.nome)}${x.obblig ? "" : " (facoltativo)"}${x.quantita ? ` · ${esc(x.quantita)}` : ""}</span>
          <div class="${x.tipo === "pesato" ? "due" : ""}" style="${x.tipo === "pesato" ? "grid-template-columns:1fr 92px" : ""}">
            <input data-slot="${x.id}" value="${esc(val.testo || "")}" placeholder="${esc(x.sugg || "")}" autocomplete="off">
            ${x.tipo === "pesato" ? `<input data-slotg="${x.id}" type="number" inputmode="decimal" min="0" value="${esc(val.g || "")}" placeholder="g">` : ""}
          </div></div>`; }).join("")}
      <label class="campo"><span>Procedimento (un passaggio per riga)</span><textarea id="vPassi" rows="4" placeholder="Soffriggi la cipolla&#10;Aggiungi la zucca…">${esc(d.passaggi)}</textarea></label>
      <label class="campo"><span>Note (cosa cambiare la prossima volta)</span><textarea id="vNote" rows="2">${esc(d.note)}</textarea></label>
      <div class="campo"><span>Voto</span><div class="stelle" id="vVoto">${[1, 2, 3, 4, 5].map(i => `<button type="button" data-v="${i}">★</button>`).join("")}</div></div>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="vAnnulla">Annulla</button>` : `<button class="btn pericolo" id="vElimina">Elimina</button>`}
        <button class="btn primario" id="vSalva">Salva</button>
      </div>`, (s, chiudi) => {
      const disegnaStelle = () => s.querySelectorAll("#vVoto button").forEach(b => b.classList.toggle("on", Number(b.dataset.v) <= voto));
      s.querySelectorAll("#vVoto button").forEach(b => b.onclick = () => { voto = voto === Number(b.dataset.v) ? 0 : Number(b.dataset.v); disegnaStelle(); });
      disegnaStelle();
      if (nuovo && !copia) setTimeout(() => $("#vNome", s).focus(), 60);
      $("#vSalva", s).onclick = async () => {
        const nome = $("#vNome", s).value.trim();
        if (!nome) { $("#vNome", s).focus(); toast("Dai un nome alla variante"); return; }
        const ingr = {};
        s.querySelectorAll("[data-slot]").forEach(i => {
          const g = s.querySelector(`[data-slotg="${i.dataset.slot}"]`);
          const testo = i.value.trim(), gr = g ? g.value.trim() : "";
          if (testo || gr) ingr[i.dataset.slot] = { testo, g: gr ? Number(gr.replace(",", ".")) : null };
        });
        const dati = { scheletroId: sc.id, nome, ingr, passaggi: $("#vPassi", s).value.trim(), note: $("#vNote", s).value.trim(), voto, aggiornato: new Date().toISOString() };
        try {
          if (nuovo) await store.collection("varianti").add(Object.assign({ creato: dati.aggiornato }, dati));
          else await store.collection("varianti").doc(v.id).set(Object.assign({}, stripId(v), dati));
          chiudi(); toast("Variante salvata");
        } catch (e) { errore(e); }
      };
      if (nuovo) $("#vAnnulla", s).onclick = chiudi;
      else $("#vElimina", s).onclick = async () => { if (!confirm(`Eliminare "${v.nome}"?`)) return; try { await store.collection("varianti").doc(v.id).delete(); chiudi(); } catch (e) { errore(e); } };
    });
  }

  function formScheletro(sc) {
    const nuovo = !sc;
    const d = Object.assign({ nome: "", etichette: "", promemoria: "", slot: [{ id: nuovoSlotId(), nome: "Carboidrato", tipo: "pesato", quantita: "", sugg: "", obblig: true }] }, sc ? JSON.parse(JSON.stringify(sc)) : {});
    let slot = d.slot || [];
    const rigaSlot = (x, i) => `<div class="slot-ed" data-i="${i}">
        <div class="due" style="grid-template-columns:1fr auto auto auto;align-items:center;gap:6px">
          <input class="sNome" value="${esc(x.nome)}" placeholder="Nome slot (es. Proteina)">
          <button type="button" class="btn piccolo sTipo">${x.tipo === "pesato" ? "pesato" : "a occhio"}</button>
          ${x.tipo === "pesato" ? `<button type="button" class="btn piccolo sCat">${CATEGORIE[catSlot(x)]}</button>` : ""}
          <button type="button" class="btn piccolo pericolo sVia" aria-label="Togli">✕</button>
        </div>
        <div class="due" style="margin-top:6px">
          <input class="sQta" value="${esc(x.quantita || "")}" placeholder="Quantità (es. ~80 g)">
          <input class="sSugg" value="${esc(x.sugg || "")}" placeholder="Idee (es. ceci, tonno)">
        </div>
        <label class="spunta" style="margin:6px 0 0"><input type="checkbox" class="sObb" ${x.obblig ? "checked" : ""}> Obbligatorio</label>
      </div>`;
    apriScheda(`
      <h3>${nuovo ? "Nuovo scheletro" : "Modifica scheletro"}</h3>
      <label class="campo"><span>Nome</span><input id="kNome" value="${esc(d.nome)}" placeholder="es. Frittata" autocomplete="off"></label>
      <div class="campo"><span>Slot (gli ingredienti da riempire)</span><div id="kSlot"></div>
        <button type="button" class="btn" id="kAgg" style="width:100%;margin-top:8px">+ Aggiungi slot</button></div>
      <label class="campo"><span>Etichette (facoltative: 🍱 pranzo, 🧊 si congela)</span><input id="kEt" value="${esc(d.etichette || "")}" placeholder="🍱🧊"></label>
      <label class="campo"><span>Promemoria tipici (facoltativo)</span><input id="kProm" value="${esc(d.promemoria || "")}" placeholder="es. scongela la sera prima"></label>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="kAnnulla">Annulla</button>` : `<button class="btn pericolo" id="kElimina">Elimina</button>`}
        <button class="btn primario" id="kSalva">Salva</button>
      </div>`, (s, chiudi) => {
      const leggiSlot = () => { s.querySelectorAll(".slot-ed").forEach(el => { const x = slot[Number(el.dataset.i)]; x.nome = $(".sNome", el).value.trim(); x.quantita = $(".sQta", el).value.trim(); x.sugg = $(".sSugg", el).value.trim(); x.obblig = $(".sObb", el).checked; }); };
      const disegna = () => {
        $("#kSlot", s).innerHTML = slot.map(rigaSlot).join("");
        s.querySelectorAll(".slot-ed").forEach(el => {
          const i = Number(el.dataset.i);
          $(".sTipo", el).onclick = () => { leggiSlot(); slot[i].tipo = slot[i].tipo === "pesato" ? "occhio" : "pesato"; disegna(); };
          $(".sVia", el).onclick = () => { leggiSlot(); slot.splice(i, 1); disegna(); };
          const bc = $(".sCat", el); if (bc) bc.onclick = () => { leggiSlot(); const k = Object.keys(CATEGORIE); slot[i].cat = k[(k.indexOf(catSlot(slot[i])) + 1) % k.length]; disegna(); };
        });
      };
      disegna();
      $("#kAgg", s).onclick = () => { leggiSlot(); slot.push({ id: nuovoSlotId(), nome: "", tipo: "occhio", quantita: "", sugg: "", obblig: false }); disegna(); const ult = s.querySelectorAll(".sNome"); ult[ult.length - 1].focus(); };
      $("#kSalva", s).onclick = async () => {
        leggiSlot();
        const nome = $("#kNome", s).value.trim();
        if (!nome) { $("#kNome", s).focus(); toast("Dai un nome allo scheletro"); return; }
        const dati = { nome, slot: slot.filter(x => x.nome), etichette: $("#kEt", s).value.trim(), promemoria: $("#kProm", s).value.trim(), ordine: d.ordine ?? 50 };
        try {
          if (nuovo) await store.collection("scheletri").add(dati); else await store.collection("scheletri").doc(sc.id).set(dati);
          chiudi();
        } catch (e) { errore(e); }
      };
      if (nuovo) $("#kAnnulla", s).onclick = chiudi;
      else $("#kElimina", s).onclick = async () => {
        const n = varianti.filter(v => v.scheletroId === sc.id).length;
        if (!confirm(n ? `Eliminare "${sc.nome}" e le sue ${n} varianti?` : `Eliminare "${sc.nome}"?`)) return;
        try {
          for (const v of varianti.filter(v => v.scheletroId === sc.id)) await store.collection("varianti").doc(v.id).delete();
          await store.collection("scheletri").doc(sc.id).delete();
          scheletroAperto = null; chiudi();
        } catch (e) { errore(e); }
      };
    });
  }

  /* ---------- PROMEMORIA ---------- */
  const TIPI = { scongela: "Scongela", marina: "Marina", ammollo: "Metti in ammollo", cuoci: "Metti a cuocere", altro: "Ricorda" };
  const titoloProm = d => d.tipo === "altro" ? (d.cosa || "Promemoria") : `${TIPI[d.tipo] || "Ricorda"}: ${d.cosa || ""}`.trim();
  async function salvaPromemoria({ tipo, cosa, ts, pasto = null }, id = null) {
    const d = { tipo, cosa, ts, pasto, fatto: false, titolo: titoloProm({ tipo, cosa }), testo: quandoTesto(ts, true), creato: new Date().toISOString() };
    if (id) await store.collection("promemoria").doc(id).set(d); else await store.collection("promemoria").add(d);
  }
  function quandoTesto(ts, breve) {
    const d = new Date(ts), oggi = new Date(); oggi.setHours(0, 0, 0, 0);
    const g = Math.round((new Date(d).setHours(0, 0, 0, 0) - oggi) / DAY_MS);
    const ora = d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
    const giorno = g === 0 ? "oggi" : g === 1 ? "domani" : g === -1 ? "ieri" : d.toLocaleDateString("it-IT", { weekday: breve ? "short" : "long", day: "numeric", month: "short" });
    return `${giorno} alle ${ora}`;
  }
  const DAY_MS = 86400000;

  /* Apre il calendario del telefono con l'evento già compilato (su Android l'app Calendario, altrove Google Calendar) */
  function aggiungiAlCalendario({ titolo, ts, durataMin = 15, note = "Dall'App pasti" }) {
    const fine = ts + durataMin * 60000;
    if (/Android/i.test(navigator.userAgent)) {
      const e = encodeURIComponent;
      location.href = `intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.dir/event;S.title=${e(titolo)};S.description=${e(note)};l.beginTime=${ts};l.endTime=${fine};S.browser_fallback_url=${e(urlGoogleCal(titolo, ts, fine, note))};end`;
    } else window.open(urlGoogleCal(titolo, ts, fine, note), "_blank");
  }
  function urlGoogleCal(titolo, ts, fine, note) {
    const f = x => new Date(x).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(titolo)}&dates=${f(ts)}/${f(fine)}&details=${encodeURIComponent(note)}`;
  }

  function renderPromemoria() {
    const ora = Date.now();
    const daFare = prom.filter(p => !p.fatto).sort((a, b) => a.ts - b.ts);
    const fatti = prom.filter(p => p.fatto && ora - (p.fattoTs || p.ts) < 3 * DAY_MS).sort((a, b) => b.ts - a.ts);
    const oggiFine = new Date(); oggiFine.setHours(23, 59, 59, 999);
    const domFine = new Date(oggiFine.getTime() + DAY_MS);
    const gruppi = [
      ["Da fare adesso", daFare.filter(p => p.ts <= ora)],
      ["Oggi", daFare.filter(p => p.ts > ora && p.ts <= oggiFine)],
      ["Domani", daFare.filter(p => p.ts > oggiFine && p.ts <= domFine)],
      ["Più avanti", daFare.filter(p => p.ts > domFine)],
      ["Fatti", fatti]
    ].filter(([, l]) => l.length);
    const riga = p => `<label class="riga${p.fatto ? " fatto" : ""}">
        <input type="checkbox" data-pfatto="${p.id}" ${p.fatto ? "checked" : ""} class="spunta-tonda">
        <div class="info"><button class="apri" data-apri-prom="${p.id}" type="button"><div class="nome">${esc(titoloProm(p))}</div>
          <div class="sotto"><span class="tag tipo-${esc(p.tipo)}">${esc(TIPI[p.tipo] ? p.tipo : "altro")}</span><span>${esc(quandoTesto(p.ts))}</span></div></button></div>
        ${p.fatto ? "" : `<button class="icon-btn cal" type="button" data-cal="${p.id}" aria-label="Aggiungi al calendario">📅</button>`}
      </label>`;
    view.innerHTML = `
      ${notificheAvviso()}
      ${gruppi.length ? gruppi.map(([t, l]) => `<h2 class="gruppo">${t}</h2><div class="lista">${l.map(riga).join("")}</div>`).join("")
        : `<div class="vuoto"><b>Nessun promemoria</b>Premi + per crearne uno, oppure aggiungilo da un piatto nella scheda Settimana.</div>`}`;
    view.querySelectorAll("[data-pfatto]").forEach(c => c.onchange = () => store.collection("promemoria").doc(c.dataset.pfatto).update({ fatto: c.checked, fattoTs: Date.now() }).catch(errore));
    view.querySelectorAll("[data-cal]").forEach(b => b.onclick = e => { e.preventDefault(); const x = prom.find(p => p.id === b.dataset.cal); if (x) aggiungiAlCalendario({ titolo: titoloProm(x), ts: x.ts }); });
    view.querySelectorAll("[data-apri-prom]").forEach(b => b.onclick = e => { e.preventDefault(); formPromemoria(prom.find(p => p.id === b.dataset.apriProm)); });
    const ba = $("#attivaNotifiche"); if (ba) ba.onclick = async () => { try { await pushAttiva(); render(); } catch (e) { errore(e); } };
  }

  function formPromemoria(p) {
    const nuovo = !p;
    const base = new Date(); base.setHours(20, 0, 0, 0); if (base.getTime() < Date.now()) base.setDate(base.getDate() + 1);
    const d = Object.assign({ tipo: "scongela", cosa: "", ts: base.getTime() }, p || {});
    const dt = new Date(d.ts);
    const dataISO = x => new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    apriScheda(`
      <h3>${nuovo ? "Nuovo promemoria" : "Promemoria"}</h3>
      <div class="campo"><span>Cosa devi fare</span><div class="scelta" id="rTipo">${Object.entries(TIPI).map(([k, v]) => `<button type="button" data-v="${k}">${k === "altro" ? "Altro" : v}</button>`).join("")}</div></div>
      <label class="campo"><span id="rCosaLab">Cosa</span><input id="rCosa" value="${esc(d.cosa)}" placeholder="es. il pollo" autocomplete="off"></label>
      <div class="campo"><span>Quando</span><div class="scelta" id="rVeloce"><button type="button" data-v="stasera">Stasera 20:00</button><button type="button" data-v="domattina">Domattina 8:00</button><button type="button" data-v="domsera">Domani 20:00</button></div></div>
      <div class="due">
        <label class="campo"><span>Giorno</span><input id="rData" type="date" value="${dataISO(dt)}"></label>
        <label class="campo"><span>Ora</span><input id="rOra" type="time" value="${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}"></label>
      </div>
      <button class="btn" id="rCal" style="width:100%;margin-top:4px">📅 ${nuovo ? "Salva e aggiungi al calendario" : "Aggiungi al calendario"}</button>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="rAnnulla">Annulla</button>` : `<button class="btn pericolo" id="rElimina">Elimina</button>`}
        <button class="btn primario" id="rSalva">Salva</button>
      </div>`, (s, chiudi) => {
      let tipo = d.tipo;
      const etich = () => { $("#rCosaLab", s).textContent = tipo === "altro" ? "Testo del promemoria" : "Cosa"; $("#rCosa", s).placeholder = tipo === "altro" ? "es. fare il pane" : "es. il pollo"; };
      scelta($("#rTipo", s), tipo, v => { tipo = v; etich(); }); etich();
      s.querySelectorAll("#rVeloce button").forEach(b => b.onclick = () => {
        const x = new Date();
        if (b.dataset.v === "stasera") x.setHours(20, 0, 0, 0);
        if (b.dataset.v === "domattina") { x.setDate(x.getDate() + 1); x.setHours(8, 0, 0, 0); }
        if (b.dataset.v === "domsera") { x.setDate(x.getDate() + 1); x.setHours(20, 0, 0, 0); }
        $("#rData", s).value = dataISO(x); $("#rOra", s).value = String(x.getHours()).padStart(2, "0") + ":00";
      });
      const salvaEChiudi = async (calendario) => {
        const cosa = $("#rCosa", s).value.trim();
        if (!cosa) { $("#rCosa", s).focus(); toast("Scrivi cosa devi fare"); return; }
        const ts = new Date(`${$("#rData", s).value}T${$("#rOra", s).value || "20:00"}:00`).getTime();
        if (!ts) { toast("Scegli giorno e ora"); return; }
        try { await salvaPromemoria({ tipo, cosa, ts, pasto: d.pasto || null }, nuovo ? null : p.id); chiudi(); } catch (e) { return errore(e); }
        if (calendario) aggiungiAlCalendario({ titolo: titoloProm({ tipo, cosa }), ts });
      };
      $("#rSalva", s).onclick = () => salvaEChiudi(false);
      $("#rCal", s).onclick = () => salvaEChiudi(true);
      if (nuovo) $("#rAnnulla", s).onclick = chiudi;
      else $("#rElimina", s).onclick = async () => { try { await store.collection("promemoria").doc(p.id).delete(); chiudi(); } catch (e) { errore(e); } };
    });
  }

  /* ---------- NOTIFICHE PUSH (anche ad app chiusa) ---------- */
  const VAPID_PUB = "BORD63_735B9I55qiCFm1DoyeAiTf2HFbc5MyF24-IOejN7iXlJYGV4LCvLNqMeC1CJzpBe53DeBPKRjY3-KXjI";
  const pushPossibile = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  function idTelefono() { try { let d = localStorage.getItem("ap-dev"); if (!d) { d = Math.random().toString(36).slice(2, 10); localStorage.setItem("ap-dev", d); } return d; } catch (e) { return "tel"; } }
  const pushDocId = () => utente.id.slice(0, 8) + "_" + idTelefono();
  const b64Uint8 = b => { const p = "=".repeat((4 - b.length % 4) % 4), r = atob((b + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...r].map(c => c.charCodeAt(0))); };
  async function notificheAttive() {
    if (!pushPossibile() || Notification.permission !== "granted") return false;
    try { const reg = await navigator.serviceWorker.ready; return !!(await reg.pushManager.getSubscription()) && !!(await store.collection("push").doc(pushDocId()).get()).exists; } catch (e) { return false; }
  }
  async function pushAttiva() {
    if (!pushPossibile()) throw new Error("questo browser non supporta le notifiche. Installa l'app dalla schermata Home.");
    const perm = await Notification.requestPermission();
    if (perm !== "granted") throw new Error("permesso negato. Puoi riattivarlo dalle impostazioni del telefono.");
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const chiave = b64Uint8(VAPID_PUB);
    if (sub) { const k = sub.options && sub.options.applicationServerKey, a = k ? new Uint8Array(k) : null; if (!a || a.length !== chiave.length || a.some((v, i) => v !== chiave[i])) { try { await sub.unsubscribe(); } catch (e) {} sub = null; } }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chiave });
    await store.collection("push").doc(pushDocId()).set({ on: true, utente: utente.id, email: utente.email, sub: sub.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Rome", ts: Date.now() });
    toast("Notifiche attive su questo telefono");
  }
  async function pushSpegni() {
    try { const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) { console.error(e); }
    await store.collection("push").doc(pushDocId()).delete();
    toast("Notifiche spente su questo telefono");
  }
  /* All'apertura rinnova l'indirizzo di notifica (può cambiare nel tempo) */
  async function pushRinnova() {
    if (!pushPossibile() || Notification.permission !== "granted") return;
    try { const d = await store.collection("push").doc(pushDocId()).get(); if (d.exists) { const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (sub) await store.collection("push").doc(pushDocId()).update({ sub: sub.toJSON(), ts: Date.now() }); } } catch (e) { console.error(e); }
  }
  let notifOk = null;
  function notificheAvviso() {
    if (notifOk === null) { notificheAttive().then(v => { notifOk = v; if (!v && vista === "promemoria") render(); }); return ""; }
    return notifOk ? "" : `<div class="avviso"><b>Notifiche spente</b><span>Attivale per ricevere i promemoria anche ad app chiusa.</span><button class="btn primario piccolo" id="attivaNotifiche">Attiva</button></div>`;
  }

  /* ---------- DA COMPRARE ---------- */
  function renderSpesa() {
    const bassi = prodotti.filter(inSpesa).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    const daRifare = prep.filter(prepBassa).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    const aMano = extra.slice().sort((a, b) => (a.fatto === b.fatto ? (a.creato || "").localeCompare(b.creato || "") : a.fatto ? 1 : -1));
    view.innerHTML = `
      <div class="due" style="grid-template-columns:1fr auto;margin-bottom:6px">
        <input class="cerca" id="nuovoExtra" placeholder="Aggiungi qualcosa a mano…" autocomplete="off" style="margin:0">
        <button class="btn primario piccolo" id="addExtra">Aggiungi</button>
      </div>
      ${daRifare.length ? `<h2 class="gruppo">Da rifare in casa</h2><div class="lista">${daRifare.map(x => `
        <div class="riga"><div class="info"><div class="nome">${esc(x.nome)}</div>
          <div class="sotto"><span>ne restano ${fmtQta(x)}</span></div></div>
          <button class="btn piccolo" data-rifatto="${x.id}">Rifatto</button></div>`).join("")}</div>` : ""}
      ${bassi.length ? `<h2 class="gruppo">Dalla dispensa</h2><div class="lista">${bassi.map(p => `
        <div class="riga"><div class="info"><div class="nome">${esc(p.nome)}</div>
          <div class="sotto"><span>${esc(nomeLuogo(p.luogo))}</span><span>· ${p.modo === "livello" ? LIVELLI[p.livello ?? 0] : `ne restano ${Number(p.qta) || 0}`}</span></div></div>
          <button class="btn piccolo" data-preso="${p.id}">Preso</button></div>`).join("")}</div>` : ""}
      ${aMano.length ? `<h2 class="gruppo">Aggiunti a mano</h2><div class="lista">${aMano.map(x => `
        <label class="riga"><input type="checkbox" data-extra="${x.id}" ${x.fatto ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--acc)">
          <div class="info"><div class="nome" style="${x.fatto ? "text-decoration:line-through;opacity:.55" : ""}">${esc(x.nome)}</div></div></label>`).join("")}</div>
        ${aMano.some(x => x.fatto) ? `<div class="azioni"><button class="btn" id="pulisci">Togli quelli spuntati</button></div>` : ""}` : ""}
      ${!bassi.length && !aMano.length && !daRifare.length ? `<div class="vuoto"><b>Niente da comprare</b>Qui finiscono da soli i prodotti sotto la soglia, più quello che aggiungi a mano.</div>` : ""}`;

    const aggiungi = async () => {
      const inp = $("#nuovoExtra"); const nome = inp.value.trim(); if (!nome) return;
      try { await store.collection("spesa_extra").add({ nome, fatto: false, creato: new Date().toISOString() }); } catch (e) { errore(e); }
    };
    $("#addExtra").onclick = aggiungi;
    $("#nuovoExtra").onkeydown = e => { if (e.key === "Enter") aggiungi(); };
    view.querySelectorAll("[data-preso]").forEach(b => b.onclick = () => preso(b.dataset.preso));
    view.querySelectorAll("[data-rifatto]").forEach(b => b.onclick = () => rifatto(b.dataset.rifatto));
    view.querySelectorAll("[data-extra]").forEach(c => c.onchange = () => store.collection("spesa_extra").doc(c.dataset.extra).update({ fatto: c.checked }).catch(errore));
    const pul = $("#pulisci");
    if (pul) pul.onclick = async () => { try { for (const x of extra.filter(x => x.fatto)) await store.collection("spesa_extra").doc(x.id).delete(); } catch (e) { errore(e); } };
  }

  /* "Preso": una confezione in più, oppure livello di nuovo pieno */
  async function preso(id) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    let patch;
    if (p.modo === "livello") patch = { livello: 3 };
    else {
      const r = await chiediQuantita({ titolo: p.nome, testo: "Quante confezioni hai comprato?", valore: 1, unita: p.unita || "conf.", conferma: "Aggiungi" });
      if (!r) return;
      patch = { qta: (Number(p.qta) || 0) + r.qta };
    }
    patch.inLista = false;
    patch.aggiornato = new Date().toISOString();
    try { await store.collection("prodotti").doc(id).update(patch); toast(`${p.nome} aggiornato`); } catch (e) { errore(e); }
  }

  /* ---------- IMPOSTAZIONI ---------- */
  async function impostazioni() {
    let info = { nome: "", codice: "" };
    try { const { data } = await sb.from("casa").select("nome,codice").eq("id", casa).single(); if (data) info = data; } catch (e) { console.error(e); }
    apriScheda(`
      <h3>Impostazioni</h3>
      <p class="muted small" style="margin:0">Casa</p>
      <p style="margin:2px 0 12px;font-weight:600">${esc(info.nome)}</p>
      <p class="muted small" style="margin:0">Codice invito (da dare a chi vive con te)</p>
      <div class="codice">${esc(info.codice || "—")}</div>
      <p class="muted small" style="margin:0 0 4px">Account: ${esc(utente.email)}</p>
      <div class="azioni" style="flex-direction:column">
        <button class="btn" id="iPorz">Porzioni di Francesco (moltiplicatori)</button>
        <button class="btn" id="iNotifiche">Notifiche su questo telefono: …</button>
        <button class="btn" id="iEsporta">Esporta dati (copia di sicurezza)</button>
        <button class="btn pericolo" id="iEsci">Esci</button>
      </div>
      <p class="versione">App pasti · versione ${VERSIONE_APP}</p>`, (s) => {
      $("#iEsporta", s).onclick = esporta;
      $("#iPorz", s).onclick = () => { formFattori(); };
      const bN = $("#iNotifiche", s);
      const aggiornaBN = async () => { bN.textContent = "Notifiche su questo telefono: " + ((await notificheAttive()) ? "attive ✓ (tocca per spegnere)" : "spente (tocca per attivare)"); };
      aggiornaBN();
      bN.onclick = async () => { bN.disabled = true; try { if (await notificheAttive()) await pushSpegni(); else await pushAttiva(); } catch (e) { errore(e); } bN.disabled = false; aggiornaBN(); };
      $("#iEsci", s).onclick = async () => { try { localStorage.removeItem("ap-casa"); } catch (e) {} await sb.auth.signOut(); location.reload(); };
    });
  }

  function formFattori() {
    const f = fattori();
    apriScheda(`<h3>Porzioni di Francesco</h3>
      <p class="muted small" style="margin:-6px 0 12px">Le varianti sono scritte con la porzione di Giada. Per Francesco i grammi vengono moltiplicati così (calcolati dai vostri obiettivi). Le verdure e gli ingredienti a occhio non contano.</p>
      ${Object.entries(CATEGORIE).map(([k, n]) => `<label class="campo"><span>${n[0].toUpperCase() + n.slice(1)}</span><input type="number" step="0.1" min="0" data-f="${k}" value="${f[k]}"></label>`).join("")}
      <div class="azioni"><button class="btn" id="fBase">Valori iniziali</button><button class="btn primario" id="fSalva">Salva</button></div>`, (s, chiudi) => {
      $("#fBase", s).onclick = () => s.querySelectorAll("[data-f]").forEach(i => i.value = FATTORI_BASE[i.dataset.f]);
      $("#fSalva", s).onclick = async () => {
        const nuovi = {}; s.querySelectorAll("[data-f]").forEach(i => nuovi[i.dataset.f] = Number(String(i.value).replace(",", ".")) || 1);
        try { await store.collection("config").doc("porzioni").update({ fattori: nuovi }); config.fattori = nuovi; chiudi(); toast("Moltiplicatori salvati"); } catch (e) { errore(e); }
      };
    });
  }

  async function esporta() {
    try {
      const out = { app: "app-pasti", versione: VERSIONE_APP, esportato: new Date().toISOString(), dati: {} };
      for (const c of ["pasti", "prodotti", "alimenti", "spesa_extra", "preparazioni", "promemoria", "scheletri", "varianti", "config"]) {
        const r = await store.collection(c).get();
        out.dati[c] = r.docs.map(d => Object.assign({ id: d.id }, d.data()));
      }
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `app-pasti-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { errore(e); }
  }

  /* Pulsante "occhio" per mostrare o nascondere la password */
  const OCCHIO = `<button type="button" class="occhio" aria-label="Mostra password" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="barra" d="M4 4l16 16"/></svg></button>`;
  function attivaOcchi(el) {
    el.querySelectorAll(".occhio").forEach(b => b.onclick = e => {
      e.preventDefault();
      const inp = b.parentElement.querySelector("input");
      const vedi = inp.type === "password";
      inp.type = vedi ? "text" : "password";
      b.setAttribute("aria-pressed", String(vedi));
      b.setAttribute("aria-label", vedi ? "Nascondi password" : "Mostra password");
    });
  }

  /* ---------- ACCESSO ---------- */
  function schermataAccesso() {
    $("#tabs").hidden = true; $("#fab").hidden = true; $("#btnImpostazioni").hidden = true;
    view.innerHTML = `<div class="accesso">
      <h2>Benvenuta</h2><p class="muted">Entra con il tuo account. Tu e Francesco avete ognuno il vostro.</p>
      <label class="campo"><span>Email</span><input id="aMail" type="email" autocomplete="email"></label>
      <label class="campo"><span>Password</span><span class="pass"><input id="aPass" type="password" autocomplete="current-password">${OCCHIO}</span></label>
      <div class="errore" id="aErr"></div>
      <div class="azioni" style="flex-direction:column">
        <button class="btn primario" id="aEntra">Entra</button>
        <button class="btn" id="aCrea">Crea un account</button>
        <button class="btn" id="aReset" style="border:0;background:none;font-weight:500">Password dimenticata?</button>
      </div></div>`;
    attivaOcchi(view);
    const mail = () => $("#aMail").value.trim(), pass = () => $("#aPass").value;
    const err = m => $("#aErr").textContent = m || "";
    $("#aEntra").onclick = async () => {
      err();
      const { error } = await sb.auth.signInWithPassword({ email: mail(), password: pass() });
      if (error) err(error.message === "Invalid login credentials" ? "Email o password non corrette." : error.message); else avvia();
    };
    $("#aCrea").onclick = async () => {
      err();
      if (pass().length < 6) return err("La password deve avere almeno 6 caratteri.");
      const { data, error } = await sb.auth.signUp({ email: mail(), password: pass(), options: { emailRedirectTo: location.origin + location.pathname } });
      if (error) return err(error.message);
      if (data.session) avvia(); else err("Ti ho mandato una mail: conferma l'indirizzo e poi entra.");
    };
    $("#aReset").onclick = async () => {
      err();
      if (!mail()) return err("Scrivi prima la tua email.");
      const { error } = await sb.auth.resetPasswordForEmail(mail(), { redirectTo: location.origin + location.pathname });
      err(error ? error.message : "Ti ho mandato una mail per scegliere una nuova password.");
    };
  }

  function chiediNuovaPassword() {
    apriScheda(`<h3>Nuova password</h3>
      <label class="campo"><span>Nuova password</span><span class="pass"><input id="nPass" type="password" autocomplete="new-password">${OCCHIO}</span></label>
      <div class="azioni"><button class="btn primario" id="nSalva">Salva</button></div>`, (s, chiudi) => {
      attivaOcchi(s);
      $("#nSalva", s).onclick = async () => {
        const p = $("#nPass", s).value;
        if (p.length < 6) return toast("Almeno 6 caratteri");
        const { error } = await sb.auth.updateUser({ password: p });
        if (error) toast(error.message); else { toast("Password aggiornata"); chiudi(); }
      };
    });
  }

  function schermataCasa() {
    $("#tabs").hidden = true; $("#fab").hidden = true; $("#btnImpostazioni").hidden = true;
    view.innerHTML = `<div class="accesso">
      <h2>La vostra casa</h2><p class="muted">Chi entra per primo crea la casa e riceve un codice. L'altro entra con quel codice.</p>
      <label class="campo"><span>Nome della casa</span><input id="cNome" placeholder="La nostra cucina"></label>
      <button class="btn primario" id="cCrea" style="width:100%">Crea la casa</button>
      <p class="muted centro" style="padding:1rem 0">oppure</p>
      <label class="campo"><span>Codice ricevuto</span><input id="cCodice" placeholder="es. SALVIA-4821" autocapitalize="characters"></label>
      <button class="btn" id="cEntra" style="width:100%">Entra con il codice</button>
      <div class="errore" id="cErr"></div>
      <button class="btn" id="cEsci" style="width:100%;border:0;background:none;font-weight:500">Esci dall'account</button></div>`;
    const err = m => $("#cErr").textContent = m || "";
    $("#cCrea").onclick = async () => {
      err();
      const { data, error } = await sb.rpc("crea_casa", { p_nome: $("#cNome").value.trim() || "La nostra cucina" });
      if (error) return err(error.message);
      entraInCasa(data.id);
    };
    $("#cEntra").onclick = async () => {
      err();
      const { data, error } = await sb.rpc("entra_con_codice", { p_codice: $("#cCodice").value });
      if (error) return err(error.code === "P0002" ? "Codice non valido." : error.message);
      entraInCasa(data.id);
    };
    $("#cEsci").onclick = async () => { await sb.auth.signOut(); location.reload(); };
  }

  function entraInCasa(id) {
    casa = id;
    try { localStorage.setItem("ap-casa", id); } catch (e) {}
    store = window.APStore.creaStore(sb, casa);
    $("#tabs").hidden = false; $("#btnImpostazioni").hidden = false;
    store.collection("prodotti").onSnapshot(r => { prodotti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("config").onSnapshot(r => { config = {}; routine = {}; r.docs.forEach(d => { if (d.id === "porzioni") config = d.data(); if (d.id === "routine") routine = d.data(); }); aggiornaVista(); }, errore);
    store.collection("scheletri").onSnapshot(r => { scheletri = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("varianti").onSnapshot(r => { varianti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("promemoria").onSnapshot(r => { prom = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("pasti").onSnapshot(r => { pasti = {}; r.docs.forEach(d => pasti[d.id] = d.data()); aggiornaVista(); }, errore);
    store.collection("alimenti").onSnapshot(r => { alimenti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("preparazioni").onSnapshot(r => { prep = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("spesa_extra").onSnapshot(r => { extra = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") store.ricarica(); });
    pushRinnova();
    render();
  }

  /* Aggiorna senza perdere il testo che stai scrivendo nella ricerca */
  function aggiornaVista() {
    if (document.querySelector(".velo")) { if (vista === "dispensa") renderElencoSicuro(); return; }
    if (vista === "dispensa" && $("#elenco")) {
      const chips = $("#chips");
      if (chips) { renderChipsConteggi(); renderElenco(); return; }
    }
    render();
  }
  function renderElencoSicuro() { if ($("#elenco")) renderElenco(); }
  function renderChipsConteggi() {
    document.querySelectorAll("#chips .chip").forEach(c => {
      const tutti = tuttiGliElementi();
      const n = c.dataset.v === "tutti" ? tutti.length : c.dataset.v === "casa" ? prep.length : c.dataset.v === "alimenti" ? alimenti.length : tutti.filter(p => p.luogo === c.dataset.v).length;
      const sp = c.querySelector(".n"); if (sp) sp.textContent = n;
    });
  }

  async function avvia() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return schermataAccesso();
    utente = session.user;
    let salvata = null;
    try { salvata = localStorage.getItem("ap-casa"); } catch (e) {}
    const { data, error } = await sb.from("membri_casa").select("casa_id").eq("user_id", utente.id);
    if (error) { errore(error); return; }
    const mie = (data || []).map(r => r.casa_id);
    if (!mie.length) return schermataCasa();
    entraInCasa(mie.includes(salvata) ? salvata : mie[0]);
  }

  /* ---------- avvio ---------- */
  function init() {
    const cfg = window.AP_CONFIG || {};
    if (!(window.supabase && window.supabase.createClient)) {
      view.innerHTML = `<div class="vuoto"><b>Connessione assente</b>Non riesco a caricare l'app. Controlla internet e riapri.</div>`;
      return;
    }
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange(ev => { if (ev === "PASSWORD_RECOVERY") chiediNuovaPassword(); });
    document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => vai(b.dataset.view));
    $("#fab").onclick = () => vista === "promemoria" ? formPromemoria(null) : vista === "ricette" ? formScheletro(null) : filtroLuogo === "casa" ? formPrep(null) : filtroLuogo === "alimenti" ? formAlimento(null) : formProdotto(null);
    $("#btnImpostazioni").onclick = impostazioni;
    avvia().catch(errore);
  }
  init();
})();
