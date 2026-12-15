/* App pasti · logica dell'app (passo 1: accesso, casa condivisa, dispensa, lista "da comprare")
   A ogni nuova versione aggiorna VERSIONE_APP qui e VERSIONE in sw.js. */
(function () {
  "use strict";
  const VERSIONE_APP = "0.38.1";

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
  let prodotti = [], extra = [], prep = [], infornate = [], offerte = [], alimenti = [], pasti = {}, prom = [], varianti = [], ricette = [];
  let catAperta = null, cercaRicette = "", filtroEtichetta = "", configRicette = null, configStime = null, configObiettivi = null;
  let config = {}, routine = {};
  let vistaPasti = "principali";
  let inizioVisto = null;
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
  /* v0.26.0: ogni prodotto ha le sue confezioni, ciascuna con un livello (3 Pieno · 2 Metà · 1 Poco).
     Una confezione finita sparisce; nessuna confezione = prodotto finito.
     Le basi vanno in Spesa quando resta una sola confezione ed è a metà o meno. */
  const ordinaConf = c => c.map(Number).filter(v => v > 0).map(v => Math.min(3, v)).sort((a, b) => b - a);
  function confDi(p) {
    if (Array.isArray(p.conf)) return ordinaConf(p.conf);
    if (p.modo === "livello") return ordinaConf([p.livello ?? 3]);
    return Array(Math.min(30, Math.max(0, Math.round(Number(p.qta) || 0)))).fill(3);
  }
  const PAROLE_CONF = { 3: ["piena", "piene"], 2: ["a metà", "a metà"], 1: ["quasi finita", "quasi finite"] };
  function descrConf(c) {
    c = ordinaConf(c || []);
    if (!c.length) return "finito";
    return [3, 2, 1].map(l => [l, c.filter(v => v === l).length]).filter(([, n]) => n).map(([l, n]) => `${n} ${PAROLE_CONF[l][n === 1 ? 0 : 1]}`).join(" · ");
  }
  const quantConf = c => ordinaConf(c || []).reduce((s, v) => s + (v === 3 ? 1 : v === 2 ? 0.5 : 0.2), 0);
  const finito = p => !confDi(p).length;
  function sottoScorta(p) {
    if (!p.base) return false;
    const c = confDi(p);
    return !c.length || (c.length === 1 && c[0] <= 2);
  }
  /* il vasetto disegnato: riempito secondo il livello */
  const vasetto = (l, basso) => `<span class="vasetto${basso ? " basso" : ""}"><i style="height:${l === 3 ? 100 : l === 2 ? 50 : l === 1 ? 20 : 0}%"></i></span>`;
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
    if (v !== "ricette" || vista === "ricette") { catAperta = null; }
    vista = v;
    document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-current", b.dataset.view === v ? "page" : "false"));
    render();
  }
  function render() {
    if (vista === "settimana") { $("#fab").hidden = true; return renderSettimana(); }
    const fab = $("#fab");
    fab.hidden = !(vista === "dispensa" && filtroLuogo !== "consumi" && filtroLuogo !== "storico" || vista === "promemoria" || vista === "ricette" || vista === "abbinamenti");
    if (vista === "dispensa") renderDispensa();
    else if (vista === "spesa") renderSpesa();
    else if (vista === "ricette") renderRicette();
    else if (vista === "promemoria") renderPromemoria();
    else if (vista === "abbinamenti") renderAbbinamenti();
  }
  function renderInArrivo(titolo, testo) {
    view.innerHTML = `<div class="vuoto"><b>${esc(titolo)}</b>${esc(testo)}<br><br><span class="small">Arriva nel prossimo passo.</span></div>`;
  }

  /* ---------- SETTIMANA (home) ---------- */
  /* La settimana va da domenica a sabato: il sabato si fa la spesa per quella dopo */
  const GIORNI = ["Dom", "Lun", "Mar", "Mer", "Gio", "Ven", "Sab"];
  const isoData = d => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function inizioSettimana(d) { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - x.getDay()); return x; }
  const piuGiorni = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  /* Cosa mostrare se la cella è vuota: il pranzo è l'avanzo della cena prima, il sabato sera c'è la pizza */
  function ipotesi(dataISO, pasto) {
    const d = new Date(dataISO + "T12:00:00");
    if (pasto === "cena" && d.getDay() === 6) return "Pizza";
    if (pasto === "pranzo") {
      const ieri = isoData(piuGiorni(d, -1));
      const pi = piattiDi(ieri, "cena");
      if (pi.some(x => x.tipo === "ric")) return "";   // con le ricette gli avanzi si decidono nella cena
      const c = pi.filter(x => x.tipo === "testo").map(nomePiatto).join(" + ");   // stime (pizza, fuori, asporto): niente avanzi
      if (c) return "avanzo: " + c;
    }
    return "";
  }

  /* ---------- PIATTI DI UN PASTO ----------
     Ogni pasto (pranzo/cena) ha una lista "<pasto>_piatti" di voci:
       {tipo:"ric", ricId, ingr, pG, pF, extraG, extraF}   ricetta con porzioni e copia modificabile
       {tipo:"stima", stima:"pizza"|"fuori"|"asporto", nome, G:{kcal,p,c,g}, F:{…}}
       {tipo:"testo", nome}                                scritto a mano (non conta nei macro)
       {tipo:"avanzo", da:"iso|pasto", ricId, ingr, nome, pG, pF}   avanzo di un altro pasto
     "<pasto>_dest" {dest, destGiorno, destPasto} = dove vanno gli avanzi. "<pasto>" resta il nome da mostrare.
     I pasti salvati prima della 0.17 (<pasto>_ric, <pasto>_da) vengono convertiti al volo. */
  const domaniDi = iso => isoData(piuGiorni(new Date(iso + "T12:00:00"), 1));
  function piattiDi(iso, pasto) {
    const c = pasti[iso] || {};
    if (Array.isArray(c[pasto + "_piatti"])) return c[pasto + "_piatti"];
    const r = c[pasto + "_ric"], da = c[pasto + "_da"];
    if (da) {
      const [sIso, sPasto] = da.split("|");
      const sr = (pasti[sIso] || {})[sPasto + "_ric"];
      const m = /G(\d+)\s*F(\d+)/.exec(c["nota_" + pasto] || "");
      return [{ tipo: "avanzo", da, ricId: sr ? sr.ricId : null, ingr: sr ? sr.ingr || null : null, nome: String(c[pasto] || "").replace(/^Avanzo:\s*/i, ""), pG: sr ? sr.extraG || 0 : m ? Number(m[1]) : 0, pF: sr ? sr.extraF || 0 : m ? Number(m[2]) : 0 }];
    }
    if (r) return [{ tipo: "ric", ricId: r.ricId, ingr: r.ingr || null, pG: r.pG ?? 1, pF: r.pF ?? 1, extraG: r.extraG || 0, extraF: r.extraF || 0 }];
    if (c[pasto]) return [{ tipo: "testo", nome: c[pasto] }];
    return [];
  }
  function destDi(iso, pasto) {
    const c = pasti[iso] || {};
    const d = c[pasto + "_dest"] || c[pasto + "_ric"] || {};
    return { dest: d.dest || "domani", destGiorno: d.destGiorno || domaniDi(iso), destPasto: d.destPasto || "pranzo" };
  }
  function nomeRic(id, riserva) { const r = ricette.find(y => y.id === id); return r ? r.nome : (riserva || "ricetta eliminata"); }
  function nomePiatto(x) {
    if (x.tipo === "ric") return nomeRic(x.ricId, x.nome);
    if (x.tipo === "avanzo") return (x.freezer ? "Dal freezer: " : "Avanzo: ") + (x.freezer ? x.nome : x.ricId ? nomeRic(x.ricId, x.nome) : x.nome);
    return x.nome || "";
  }
  const nomeCella = piatti => piatti.map(nomePiatto).filter(Boolean).join(" + ");
  const extraDi = x => x.tipo === "ric" ? (x.extraG || 0) + (x.extraF || 0) : 0;
  /* Quello che un pasto "manda" come avanzi: se non cambia, non tocco le altre celle né il freezer */
  const firmaAvanzi = (piatti, dest) => {
    const l = piatti.filter(x => extraDi(x)).map(x => [x.ricId, x.extraG || 0, x.extraF || 0, x.ingr || null]);
    return l.length ? JSON.stringify([l, dest.dest, dest.dest === "giorno" ? [dest.destGiorno, dest.destPasto] : null]) : "";
  };
  function cellaAvanzi(iso, pasto, dest) {
    if (dest.dest === "freezer") return null;
    const c = dest.dest === "domani" ? [domaniDi(iso), "pranzo"] : [dest.destGiorno, dest.destPasto];
    return c[0] === iso && c[1] === pasto ? null : c;   // mai in sé stesso
  }
  async function scriviPiatti(iso, pasto, piatti, extraPatch = {}) {
    const patch = Object.assign({ [pasto]: nomeCella(piatti), [pasto + "_piatti"]: piatti, [pasto + "_ric"]: null, [pasto + "_da"]: null }, extraPatch);
    if ((pasti[iso] || {})[pasto + "_da"]) patch["nota_" + pasto] = "";   // nei vecchi avanzi la nota era "G1 F1": ora sta nel piatto
    await store.collection("pasti").doc(iso).update(patch);
  }
  async function cambiaPranzoPronto(nome, delta) {
    const n = "Pranzo pronto: " + nome, p = prep.find(x => x.nome === n);
    if (p) await store.collection("preparazioni").doc(p.id).update(delta > 0 ? { qta: (Number(p.qta) || 0) + delta, fatto: oggiISO() } : { qta: Math.max(0, (Number(p.qta) || 0) + delta) });
    else if (delta > 0) await store.collection("preparazioni").add({ nome: n, luogo: "freezer", unita: "porzioni", qta: delta, soglia: null, resa: null, fatto: oggiISO(), note: "Avanzi dalla settimana" });
  }
  async function togliAvanziDi(iso, pasto, piatti, dest) {
    const conExtra = piatti.filter(extraDi); if (!conExtra.length) return;
    if (dest.dest === "freezer") { for (const x of conExtra) await cambiaPranzoPronto(nomePiatto(x), -extraDi(x)); return; }
    const cel = cellaAvanzi(iso, pasto, dest); if (!cel) return;
    const chiave = iso + "|" + pasto, prima = piattiDi(cel[0], cel[1]);
    if (!prima.some(x => x.tipo === "avanzo" && x.da === chiave)) return;
    await scriviPiatti(cel[0], cel[1], prima.filter(x => !(x.tipo === "avanzo" && x.da === chiave)), { [cel[1] + "_dest"]: destDi(cel[0], cel[1]) });
  }
  async function mettiAvanziDi(iso, pasto, piatti, dest) {
    const conExtra = piatti.filter(extraDi); if (!conExtra.length) return;
    if (dest.dest === "freezer") { for (const x of conExtra) await cambiaPranzoPronto(nomePiatto(x), extraDi(x)); return; }
    const cel = cellaAvanzi(iso, pasto, dest); if (!cel) return;
    const chiave = iso + "|" + pasto;
    const nuovi = conExtra.map(x => ({ tipo: "avanzo", da: chiave, ricId: x.ricId, ingr: x.ingr || null, nome: nomeRic(x.ricId), pG: x.extraG || 0, pF: x.extraF || 0 }));
    const prima = piattiDi(cel[0], cel[1]).filter(x => !(x.tipo === "avanzo" && x.da === chiave));
    await scriviPiatti(cel[0], cel[1], nuovi.concat(prima), { [cel[1] + "_dest"]: destDi(cel[0], cel[1]) });
  }
  /* Salva i piatti di un pasto e sposta gli avanzi solo se sono cambiati */
  async function salvaPasto(iso, pasto, piatti, dest) {
    const primaP = piattiDi(iso, pasto), primaD = destDi(iso, pasto);
    const cambiati = firmaAvanzi(primaP, primaD) !== firmaAvanzi(piatti, dest);
    if (cambiati) await togliAvanziDi(iso, pasto, primaP, primaD);
    await scriviPiatti(iso, pasto, piatti, { [pasto + "_dest"]: dest });
    if (cambiati) await mettiAvanziDi(iso, pasto, piatti, dest);
  }

  function renderSettimana() {
    if (!inizioVisto) inizioVisto = inizioSettimana(new Date());
    const oggi = isoData(new Date());
    const fine = piuGiorni(inizioVisto, 6);
    const fmt = d => d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
    const giorni = [...Array(7)].map((_, i) => piuGiorni(inizioVisto, i));
    const cella = (iso, pasto) => {
      const c = pasti[iso] || {};
      const piatti = piattiDi(iso, pasto);
      const v = nomeCella(piatti);
      const nota = Array.isArray(c[pasto + "_piatti"]) || !c[pasto + "_da"] ? c["nota_" + pasto] || "" : "";
      const ip = ipotesi(iso, pasto);
      const extra = piatti.reduce((t, x) => t + extraDi(x), 0);
      const icone = piatti.map(x => x.tipo === "ric" ? "🍽" + (x.ingr ? "✏️" : "") : x.tipo === "stima" ? (STIME_BASE[x.stima] || { icona: "≈" }).icona : x.tipo === "avanzo" ? (x.freezer ? "❄️" : "↩") : "").join("");
      const unico = piatti.length === 1 && (piatti[0].tipo === "ric" || piatti[0].tipo === "avanzo") ? ` G${piatti[0].pG} F${piatti[0].pF}` : "";
      const sotto = icone || extra ? `<span class="nota">${icone}${unico}${extra ? ` · +${extra} ${extra === 1 ? "avanzo" : "avanzi"}` : ""}</span>` : "";
      const testo = v ? esc(v) + sotto : ip ? `<span class="ipotesi">${esc(ip)}</span>` : `<span class="vuota">+</span>`;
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
    const ob = obiettivi();
    const nComprare = prodotti.filter(inSpesa).length + extra.filter(x => !x.fatto).length;
    const nRifare = prep.filter(prepBassa).length;
    view.innerHTML = `
      <div class="sett-nav">
        <button id="sPrima" aria-label="Settimana prima">‹</button>
        <b>${fmt(inizioVisto)} – ${fmt(fine)}</b>
        <button id="sDopo" aria-label="Settimana dopo">›</button>
      </div>
      <div class="interruttore" id="sVista"><button data-v="principali">Pranzo · Cena</button><button data-v="fissi">Colazione · Snack</button></div>
      <div class="claude-sett"><button class="btn" id="sClaude">🤖 Prepara con Claude</button><button class="btn" id="sImporta">📥 Importa piano</button></div>
      <div class="tabella">
        <div class="th"></div>${principali ? `<div class="th">Pranzo</div><div class="th">Cena</div>` : `<div class="th">Colazione</div><div class="th">Snack</div>`}
        ${giorni.map((d, i) => { const iso = isoData(d); return `
          <div class="giorno${iso === oggi ? " oggi" : ""}" data-gg="${iso}" role="button" aria-label="Giornata di ${GIORNI[i]} ${d.getDate()}">${GIORNI[i]}<small>${d.getDate()}</small>${palliniHtml(iso, ob)}</div>${principali ? cella(iso, "pranzo") + cella(iso, "cena") : cellaFissa(iso, "colazione") + cellaFissa(iso, "snack")}`; }).join("")}
      </div>
      <p class="muted small" style="margin:8px 6px 0">${principali ? "" : "↻ = si ripete ogni settimana. Tocca una cella per cambiarla solo quel giorno o modificare quella che si ripete. "}Pallini G e F: verde tutto nella fascia (±10%), grigio qualcosa sotto, arancio qualcosa sopra, tratteggiato incompleta. Tocca il giorno per i dettagli.</p>
      ${inizioVisto.getTime() !== inizioSettimana(new Date()).getTime() ? `<div class="azioni"><button class="btn" id="sOggi">Torna a questa settimana</button></div>` : ""}
      <div class="riepilogo">
        <button id="rSpesa"><b>${nComprare}</b>da comprare</button>
        <button id="rPrep"><b>${nRifare}</b>da rifare in casa</button>
      </div>`;
    $("#sClaude").onclick = preparaConClaude;
    $("#sImporta").onclick = importaPiano;
    $("#sPrima").onclick = () => { inizioVisto = piuGiorni(inizioVisto, -7); renderSettimana(); };
    $("#sDopo").onclick = () => { inizioVisto = piuGiorni(inizioVisto, 7); renderSettimana(); };
    const so = $("#sOggi"); if (so) so.onclick = () => { inizioVisto = null; renderSettimana(); };
    $("#rSpesa").onclick = () => vai("spesa");
    $("#rPrep").onclick = () => { filtroLuogo = "casa"; vai("dispensa"); };
    view.querySelectorAll(".cella:not(.fissa)").forEach(c => c.onclick = () => formPasto(c.dataset.giorno, c.dataset.pasto));
    view.querySelectorAll(".cella.fissa").forEach(c => c.onclick = () => formFisso(c.dataset.giorno, c.dataset.slot));
    view.querySelectorAll("[data-gg]").forEach(c => c.onclick = () => formGiornata(c.dataset.gg));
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
  /* Nome di una voce: testo scritto, ricetta nuova (ricId) o vecchia variante (varId, solo per il nome) */
  function nomeVoce(x) {
    if (x.alimId) { const al = trovaAlimento(x.alimId); return al ? al.nome : (x.nome || "alimento eliminato"); }
    if (x.ricId) { const r = ricette.find(y => y.id === x.ricId); return r ? r.nome : (x.nome || "ricetta"); }
    if (x.varId) { const v = varianti.find(y => y.id === x.varId); return v ? v.nome : (x.nome || "ricetta"); }
    return x.testo || "";
  }
  function nomeBreve(x) {
    const n = String(nomeVoce(x)).replace(" (fatto in casa)", "").trim();
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  function testoVoce(x) {
    const nome = nomeVoce(x);
    if (x.alimId) return x.q ? `${String(x.q).replace(".", ",")} ${x.pz ? uPz(trovaAlimento(x.alimId)) : "g"} ${nome}` : nome;
    return x.qta ? `${x.qta} ${nome}` : nome;
  }
  /* Macro di una lista di voci (solo quelle scelte dagli alimenti, con quantità) */
  function macroVoci(lista) {
    const righe = (lista || []).filter(x => x.alimId).map(x => ({ al: trovaAlimento(x.alimId), g: Number(x.q) || 0, pz: !!x.pz, occhio: false }));
    const m = macroDi(righe, "G");
    m.testo = (lista || []).filter(x => !x.alimId).length;
    return m;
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
          <p class="small" id="macro${chi}" style="margin:4px 2px 0"></p>
          <button type="button" class="btn piccolo primario" data-alimagg="${chi}" style="margin-top:6px">+ Alimento</button>
          <details class="a-mano"><summary>oppure scrivi a mano (non conta nei macro)</summary>
          <div class="due" style="grid-template-columns:70px 1fr auto;margin-top:6px">
            <input id="q${chi}" placeholder="q.tà" autocomplete="off">
            <input id="t${chi}" placeholder="es. caffè" autocomplete="off">
            <button type="button" class="btn piccolo" data-agg="${chi}">+</button>
          </div></details>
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
      const scriviMacro = chi => {
        const m = macroVoci(lav[chi]);
        $("#macro" + chi, s).innerHTML = lav[chi].some(x => x.alimId) ? `≈ ${macroTesto(m)}${m.mancanti ? ` <span class="muted">(${m.mancanti} senza quantità o valori)</span>` : ""}` : "";
      };
      const disegna = chi => {
        $("#lista" + chi, s).innerHTML = lav[chi].length ? lav[chi].map((x, i) => x.alimId
          ? `<div class="voce voce-q"><span>${esc(nomeVoce(x))}</span><input inputmode="decimal" data-vq="${chi}|${i}" value="${x.q == null ? "" : esc(String(x.q).replace(".", ","))}" placeholder="${x.pz ? uPz(trovaAlimento(x.alimId)) : "g"}">${unitaPossibili(trovaAlimento(x.alimId)).length > 1 ? `<button type="button" class="vu" data-vu="${chi}|${i}">${x.pz ? uPz(trovaAlimento(x.alimId)) : "g"}</button>` : `<small>${x.pz ? uPz(trovaAlimento(x.alimId)) : "g"}</small>`}<button type="button" data-via="${chi}|${i}" aria-label="Togli">✕</button></div>`
          : `<div class="voce"><span>${esc(testoVoce(x))} <small class="muted">· a mano</small></span><button type="button" data-via="${chi}|${i}" aria-label="Togli">✕</button></div>`).join("") : `<p class="muted small" style="margin:4px 0">Niente</p>`;
        s.querySelectorAll(`[data-via^="${chi}|"]`).forEach(b => b.onclick = () => { lav[chi].splice(Number(b.dataset.via.split("|")[1]), 1); disegna(chi); });
        s.querySelectorAll(`[data-vu^="${chi}|"]`).forEach(b => b.onclick = () => { const x = lav[chi][Number(b.dataset.vu.split("|")[1])]; x.pz = !x.pz; x.q = x.pz ? 1 : null; disegna(chi); });
        s.querySelectorAll(`[data-vq^="${chi}|"]`).forEach(inp => inp.oninput = () => {
          const v = inp.value.trim().replace(",", "."), n = Number(v);
          lav[chi][Number(inp.dataset.vq.split("|")[1])].q = v === "" || !isFinite(n) ? null : n;
          scriviMacro(chi);
        });
        scriviMacro(chi);
      };
      disegna("G"); disegna("F");
      s.querySelectorAll("[data-agg]").forEach(b => b.onclick = () => {
        const chi = b.dataset.agg, t = $("#t" + chi, s).value.trim(); if (!t) return;
        lav[chi].push({ testo: t, qta: $("#q" + chi, s).value.trim() });
        $("#t" + chi, s).value = ""; $("#q" + chi, s).value = ""; disegna(chi);
      });
      s.querySelectorAll("[data-alimagg]").forEach(b => b.onclick = () => {
        const chi = b.dataset.alimagg;
        scegliAlimento("", al => {
          if (!al) return;
          const up = unitaPossibili(al), pz = up.includes("pz");
          lav[chi].push({ alimId: al.id, nome: al.nome, q: pz ? 1 : (al.occhio || null), pz });
          disegna(chi);
          if (!pz && !al.occhio) { const c = s.querySelectorAll(`[data-vq^="${chi}|"]`); if (c.length) c[c.length - 1].focus(); }
        });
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

  /* ---------- SCHEDA DEL PASTO: lista dei piatti ---------- */
  const titoloPasto = (iso, pasto) => `${pasto === "pranzo" ? "Pranzo" : "Cena"} · ${new Date(iso + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}`;
  const giornoBreve = iso => new Date(iso + "T12:00:00").toLocaleDateString("it-IT", { weekday: "short", day: "numeric" });
  const riapriPasto = (iso, pasto) => setTimeout(() => formPasto(iso, pasto), 60);
  const destHtml = st => `<div class="campo" id="rDest"><span>Gli avanzi vanno</span>
        <div class="scelta" id="rDestScelta"><button type="button" data-v="domani">Pranzo di domani</button><button type="button" data-v="giorno">Un altro giorno</button><button type="button" data-v="freezer">Freezer</button></div>
        <div class="due" id="rGiorno" style="margin-top:8px"><input type="date" id="rGData" value="${esc(st.destGiorno)}"><select id="rGPasto"><option value="pranzo">Pranzo</option><option value="cena">Cena</option></select></div>
      </div>`;

  function formPasto(iso, pasto) {
    const ip = ipotesi(iso, pasto);
    const att = pasti[iso] || {};
    const S = stimeConfig();
    const notaIniz = Array.isArray(att[pasto + "_piatti"]) || !att[pasto + "_da"] ? att["nota_" + pasto] || "" : "";   // nei vecchi avanzi la nota era "G1 F1"
    apriScheda(`
      <h3 style="text-transform:none">${esc(titoloPasto(iso, pasto))}</h3>
      <div id="pLista"></div>
      <div class="piatti-agg">
        ${ricette.some(r => r.tipo !== "preparazione") ? `<button type="button" class="btn primario" id="pRic">+ Ricetta</button>` : ""}
        <button type="button" class="btn" id="pStima">+ Stima</button>
        <button type="button" class="btn" id="pTesto">+ A mano</button>
      </div>
      <div id="pIp"></div>
      <p class="small muted" id="pBudget" style="margin:0 2px 12px"></p>
      ${destHtml(destDi(iso, pasto))}
      <label class="campo"><span>Nota (facoltativa)</span><input id="mNota" value="${esc(notaIniz)}" placeholder="es. porzione extra per domani" autocomplete="off"></label>
      <div class="campo"><span>Promemoria per questo pasto (alle 20:00)</span>
        <div class="scelta"><button type="button" id="mScong">Scongela la sera prima</button><button type="button" id="mMarina">Marina la sera prima</button><button type="button" id="mAmmollo">Ammollo la sera prima</button></div></div>
      <div class="azioni">
        <button class="btn" id="mSvuota">Svuota</button>
        <button class="btn primario" id="mFatto">Fatto</button>
      </div>`, (s, chiudi) => {
      let occupato = false;
      const salva = async (piatti, dest) => {
        if (occupato) return; occupato = true;
        try { await salvaPasto(iso, pasto, piatti, dest || destDi(iso, pasto)); } catch (e) { errore(e); }
        occupato = false; disegna();
      };
      const copiaPiatti = () => JSON.parse(JSON.stringify(piattiDi(iso, pasto)));
      const disegna = () => {
        const piatti = piattiDi(iso, pasto);
        $("#pLista", s).innerHTML = piatti.length ? `<div class="lista piatti" style="box-shadow:none;background:#F6F1E8">${piatti.map((x, i) => {
          let ic = "", sotto = "", btn = `<button type="button" class="btn piccolo" data-pvia="${i}" aria-label="Togli">✕</button>`;
          if (x.tipo === "ric") {
            const r = ricette.find(y => y.id === x.ricId);
            const rr = r ? (x.ingr ? Object.assign({}, r, { ingr: x.ingr }) : r) : null;
            const kG = rr ? macroDi(righeRicetta(rr), "G").kcal : 0, kF = rr ? macroDi(righeRicetta(rr), "F").kcal : 0;
            ic = "🍽"; sotto = `<span>Giada ${x.pG} · Francesco ${x.pF}</span>${extraDi(x) ? `<span class="tag">+${extraDi(x)} ${extraDi(x) === 1 ? "avanzo" : "avanzi"}</span>` : ""}${x.ingr ? `<span class="tag casa">✏️ modificata</span>` : ""}${kG ? `<span>≈ ${Math.round(kG)} · ${Math.round(kF)} kcal a porzione</span>` : ""}`;
          } else if (x.tipo === "stima") {
            ic = (S[x.stima] || {}).icona || "≈"; sotto = `<span>stima ≈ Giada ${Math.round((x.G || {}).kcal || 0)} · Francesco ${Math.round((x.F || {}).kcal || 0)} kcal</span>`;
          } else if (x.tipo === "avanzo" && x.freezer) {
            ic = "❄️"; sotto = `<span>Giada ${x.pG} · Francesco ${x.pF}</span><span>dal freezer: se lo togli, le porzioni tornano nel freezer</span>`;
          } else if (x.tipo === "avanzo") {
            const [dIso, dPasto] = String(x.da || "").split("|");
            ic = "↩"; sotto = `<span>Giada ${x.pG} · Francesco ${x.pF}</span>${dIso ? `<span>${dPasto === "pranzo" ? "dal pranzo" : "dalla cena"} di ${esc(giornoBreve(dIso))}</span>` : ""}`;
            btn = dIso ? `<button type="button" class="btn piccolo" data-pda="${i}">Apri</button>` : "";
          } else { ic = "✍️"; sotto = `<span>a mano · non conta nei macro</span>`; }
          /* v0.38.1 · "Ricetta ›": apre subito la ricetta (quella normale), anche per gli avanzi */
          const ricBtn = (x.tipo === "ric" || x.tipo === "avanzo") && ricette.some(y => y.id === x.ricId) ? `<button type="button" class="btn piccolo" data-pric="${x.ricId}">Ricetta ›</button>` : "";
          return `<div class="riga"><div class="info"><button class="apri" data-pi="${i}"><div class="nome" style="white-space:normal">${ic} ${esc(nomePiatto(x))}</div><div class="sotto">${sotto}</div></button></div><div class="riga-btn">${ricBtn}${btn}</div></div>`;
        }).join("")}</div>` : `<p class="muted small" style="margin:0 2px 4px">Ancora niente in questo pasto.</p>`;
        const mgp = macroGiorno(iso), obp = obiettivi();
        const rig = ["G", "F"].map(chi => { const b = budgetPasti(mgp[chi], obp[chi])[pasto], ha = !mgp[chi].mancano.includes(pasto); return `${chi === "G" ? "Giada" : "Francesco"} ≈ ${nInt(b.kcal)} kcal${ha ? ` (segnati ${nInt(mgp[chi].parti[pasto].kcal)})` : ""}`; });
        $("#pBudget", s).innerHTML = `Budget ${pasto === "pranzo" ? "del pranzo" : "della cena"}: ${rig.join(" · ")}`;
        $("#pIp", s).innerHTML = !piatti.length && ip ? `<p class="muted small" style="margin:0 2px 8px">Se lo lasci vuoto vale: ${esc(ip)}</p>${ip === "Pizza" ? `<button type="button" class="btn" id="pPizza" style="width:100%;margin-bottom:10px">🍕 Segna la pizza (stima)</button>` : ""}` : "";
        const pp = $("#pPizza", s); if (pp) pp.onclick = () => { const p = S.pizza; salva([{ tipo: "stima", stima: "pizza", nome: p.nome, G: Object.assign({}, p.G), F: Object.assign({}, p.F) }]); };
        $("#rDest", s).hidden = !piatti.some(extraDi);
        $("#rGiorno", s).hidden = destDi(iso, pasto).dest !== "giorno";
        s.querySelectorAll("[data-pric]").forEach(b => b.onclick = () => { const r = ricette.find(y => y.id === b.dataset.pric); if (r) vediRicetta(r); });
        s.querySelectorAll("[data-pi]").forEach(b => b.onclick = () => {
          const i = Number(b.dataset.pi), x = piatti[i];
          if (x.tipo === "avanzo") { if (x.freezer) return; const [dIso, dPasto] = String(x.da || "").split("|"); if (dIso) { chiudi(); riapriPasto(dIso, dPasto); } return; }
          chiudi();
          setTimeout(() => {
            if (x.tipo === "ric") { const r = ricette.find(y => y.id === x.ricId); if (r) formRicettaPasto(iso, pasto, r, i); else formTestoPasto(iso, pasto, null); }
            else if (x.tipo === "stima") formStima(iso, pasto, i);
            else formTestoPasto(iso, pasto, i);
          }, 60);
        });
        s.querySelectorAll("[data-pda]").forEach(b => b.onclick = () => { const [dIso, dPasto] = String(piatti[Number(b.dataset.pda)].da).split("|"); chiudi(); riapriPasto(dIso, dPasto); });
        s.querySelectorAll("[data-pvia]").forEach(b => b.onclick = async () => {
          const l = copiaPiatti(), via = l.splice(Number(b.dataset.pvia), 1)[0];
          if (via && via.tipo === "avanzo" && via.freezer) {   // le porzioni tornano nel freezer
            const pr = prep.find(y => y.id === via.prepId);
            if (pr) { const prima = Number(pr.qta) || 0, dopo = prima + (Number(via.pG) || 0) + (Number(via.pF) || 0); try { await store.collection("preparazioni").doc(pr.id).update({ qta: dopo }); registra({ tipo: "aggiunto", separato: true, prodId: pr.id, prep: true, nome: pr.nome, da: prima, a: dopo, unita: pr.unita || "" }); toast("Porzioni rimesse nel freezer"); } catch (e) { errore(e); } }
          }
          salva(l);
        });
      };
      disegna();
      const st = destDi(iso, pasto);
      $("#rGPasto", s).value = st.destPasto;
      const leggiDest = dest => ({ dest, destGiorno: $("#rGData", s).value || domaniDi(iso), destPasto: $("#rGPasto", s).value });
      let destOra = st.dest;
      scelta($("#rDestScelta", s), destOra, v => { destOra = v; salva(copiaPiatti(), leggiDest(v)); });
      $("#rGData", s).onchange = $("#rGPasto", s).onchange = () => salva(copiaPiatti(), leggiDest(destOra));
      const br = $("#pRic", s); if (br) br.onclick = () => { chiudi(); sceltaRicetta(r => formRicettaPasto(iso, pasto, r, null)); };
      $("#pStima", s).onclick = () => { chiudi(); setTimeout(() => formStima(iso, pasto, null), 60); };
      $("#pTesto", s).onclick = () => { chiudi(); setTimeout(() => formTestoPasto(iso, pasto, null), 60); };
      $("#mNota", s).onchange = async e => { try { await store.collection("pasti").doc(iso).update({ ["nota_" + pasto]: e.target.value.trim() }); } catch (er) { errore(er); } };
      $("#mFatto", s).onclick = async () => { const n = $("#mNota", s); if (n.value.trim() !== notaIniz) await n.onchange({ target: n }); chiudi(); };
      $("#mSvuota", s).onclick = async () => {
        const restano = piattiDi(iso, pasto).filter(x => x.tipo === "avanzo");
        if (!confirm(restano.length ? "Svuotare questo pasto? Gli avanzi che arrivano da altri pasti restano." : "Svuotare questo pasto?")) return;
        try { await salvaPasto(iso, pasto, JSON.parse(JSON.stringify(restano)), destDi(iso, pasto)); await store.collection("pasti").doc(iso).update({ ["nota_" + pasto]: "" }); chiudi(); } catch (e) { errore(e); }
      };
      const piattoOra = () => nomeCella(piattiDi(iso, pasto)) || "il piatto di " + (pasto === "pranzo" ? "pranzo" : "cena");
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

  /* Piatto scritto a mano */
  function formTestoPasto(iso, pasto, idx) {
    const piatti = JSON.parse(JSON.stringify(piattiDi(iso, pasto)));
    const att = idx != null ? piatti[idx] : null;
    apriScheda(`<h3 style="text-transform:none">${esc(titoloPasto(iso, pasto))}</h3>
      <label class="campo"><span>Piatto scritto a mano</span><input id="tNome" value="${esc(att ? att.nome || "" : "")}" placeholder="es. Pasta zucca e ceci" autocomplete="off"></label>
      <p class="muted small" style="margin:-4px 0 8px">Non conta nei macro: se vuoi contarlo usa una ricetta o una stima.</p>
      <div class="azioni"><button class="btn" id="tIndietro">Indietro</button><button class="btn primario" id="tOk">Salva</button></div>
      ${att ? `<button class="btn pericolo" id="tTogli" style="width:100%;margin-top:10px">Togli dal pasto</button>` : ""}`, (s, chiudi) => {
      const inp = $("#tNome", s); inp.focus();
      const fine = async l => { try { await salvaPasto(iso, pasto, l, destDi(iso, pasto)); chiudi(); riapriPasto(iso, pasto); } catch (e) { errore(e); } };
      $("#tOk", s).onclick = () => { const n = inp.value.trim(); if (!n) return inp.focus(); if (att) att.nome = n; else piatti.push({ tipo: "testo", nome: n }); fine(piatti); };
      inp.onkeydown = e => { if (e.key === "Enter") $("#tOk", s).click(); };
      $("#tIndietro", s).onclick = () => { chiudi(); riapriPasto(iso, pasto); };
      const tt = $("#tTogli", s); if (tt) tt.onclick = () => { piatti.splice(idx, 1); fine(piatti); };
    });
  }

  /* ---------- STIME VELOCI (pizza, cena fuori, asporto) ---------- */
  const STIME_BASE = {
    pizza: { nome: "Pizza", icona: "🍕", G: { kcal: 840, p: 32, c: 115, g: 28 }, F: { kcal: 1232, p: 48, c: 170, g: 40 } },
    fuori: { nome: "Cena fuori", icona: "🍴", G: { kcal: 882, p: 40, c: 95, g: 38 }, F: { kcal: 1268, p: 60, c: 140, g: 52 } },
    asporto: { nome: "Asporto", icona: "🥡", G: { kcal: 835, p: 35, c: 95, g: 35 }, F: { kcal: 1230, p: 55, c: 140, g: 50 } },
    libero: { nome: "Pasto libero", icona: "🥪", G: { kcal: 580, p: 25, c: 75, g: 20 }, F: { kcal: 870, p: 40, c: 110, g: 30 } }
  };
  function stimeConfig() {
    const s = JSON.parse(JSON.stringify(STIME_BASE)), c = configStime || {};
    for (const k in s) if (c[k]) { if (c[k].G) s[k].G = Object.assign({}, c[k].G); if (c[k].F) s[k].F = Object.assign({}, c[k].F); }
    return s;
  }
  const MACRO_K = ["kcal", "p", "c", "g"];
  const campiMacroHtml = (pre, st) => ["G", "F"].map(chi => `<div class="persona"><b>${chi === "G" ? "Giada" : "Francesco"}</b>
      <div class="quattro">${MACRO_K.map(k => `<label><span>${k === "kcal" ? "kcal" : k.toUpperCase() + " g"}</span><input inputmode="decimal" data-mk="${pre}|${chi}|${k}" value="${Math.round(st[chi][k] || 0)}"></label>`).join("")}</div></div>`).join("");
  /* kcal ⇄ P/C/G: scrivi le kcal e P/C/G si adattano in proporzione; cambi P/C/G e le kcal si ricalcolano */
  function collegaCampiMacro(s, oggetti) {
    const leggi = v => { const n = Number(String(v).replace(",", ".")); return isFinite(n) && n >= 0 ? n : 0; };
    const campo = (pre, chi, k) => s.querySelector(`[data-mk="${pre}|${chi}|${k}"]`);
    s.querySelectorAll("[data-mk]").forEach(inp => {
      const [pre, chi, k] = inp.dataset.mk.split("|"), o = oggetti[pre][chi];
      if (k === "kcal") inp.onfocus = () => { inp._rif = { p: o.p, c: o.c, g: o.g, kcal: 4 * o.p + 4 * o.c + 9 * o.g }; };
      inp.oninput = () => {
        const n = leggi(inp.value);
        if (k === "kcal") {
          const rif = inp._rif || { p: o.p, c: o.c, g: o.g, kcal: 4 * o.p + 4 * o.c + 9 * o.g };
          if (rif.kcal > 0) ["p", "c", "g"].forEach(m => { o[m] = Math.round(rif[m] * n / rif.kcal); campo(pre, chi, m).value = o[m]; });
          o.kcal = n;
        } else { o[k] = n; o.kcal = Math.round(4 * o.p + 4 * o.c + 9 * o.g); campo(pre, chi, "kcal").value = o.kcal; }
      };
    });
  }

  function formStima(iso, pasto, idx) {
    const piatti = JSON.parse(JSON.stringify(piattiDi(iso, pasto)));
    const att = idx != null ? piatti[idx] : null;
    const S = stimeConfig();
    let tipo = att && S[att.stima] ? att.stima : "pizza";
    const st = { x: { G: Object.assign({}, att ? att.G : S[tipo].G), F: Object.assign({}, att ? att.F : S[tipo].F) } };
    apriScheda(`<h3 style="text-transform:none">${esc(titoloPasto(iso, pasto))}</h3>
      <p style="margin:-6px 0 10px;font-weight:700;font-size:1.1rem">Stima veloce</p>
      <div class="scelta" id="eTipo">${Object.entries(S).map(([k, v]) => `<button type="button" data-v="${k}">${v.icona} ${esc(v.nome)}</button>`).join("")}</div>
      <label class="campo" style="margin-top:10px"><span>Nome</span><input id="eNome" value="${esc(att ? att.nome || "" : S[tipo].nome)}" autocomplete="off"></label>
      <div id="eCampi"></div>
      <p class="muted small" style="margin:0 2px 8px">Scrivi solo le kcal e P/C/G si adattano in proporzione; se cambi P/C/G le kcal si ricalcolano.</p>
      <label class="spunta"><input type="checkbox" id="eRicorda"> <span>Usa questi valori come partenza per <b id="eTipoNome"></b></span></label>
      <div class="azioni"><button class="btn" id="eIndietro">Indietro</button><button class="btn primario" id="eOk">Salva</button></div>
      ${att ? `<button class="btn pericolo" id="eTogli" style="width:100%;margin-top:10px">Togli dal pasto</button>` : ""}`, (s, chiudi) => {
      const campi = () => { $("#eCampi", s).innerHTML = campiMacroHtml("x", st.x); collegaCampiMacro(s, st); $("#eTipoNome", s).textContent = S[tipo].nome.toLowerCase(); };
      campi();
      scelta($("#eTipo", s), tipo, v => {
        const nomeEra = $("#eNome", s).value.trim();
        if (!nomeEra || Object.values(S).some(x => x.nome === nomeEra)) $("#eNome", s).value = S[v].nome;
        tipo = v; st.x = { G: Object.assign({}, S[v].G), F: Object.assign({}, S[v].F) }; campi();
      });
      const fine = async l => { try { await salvaPasto(iso, pasto, l, destDi(iso, pasto)); chiudi(); riapriPasto(iso, pasto); } catch (e) { errore(e); } };
      $("#eOk", s).onclick = async () => {
        const pulisci = o => ({ kcal: Math.round(o.kcal || 0), p: Math.round(o.p || 0), c: Math.round(o.c || 0), g: Math.round(o.g || 0) });
        const voce = { tipo: "stima", stima: tipo, nome: $("#eNome", s).value.trim() || S[tipo].nome, G: pulisci(st.x.G), F: pulisci(st.x.F) };
        if (att) piatti[idx] = voce; else piatti.push(voce);
        if ($("#eRicorda", s).checked) { try { await store.collection("config").doc("stime").update({ [tipo]: { G: voce.G, F: voce.F } }); } catch (e) { errore(e); } }
        fine(piatti);
      };
      $("#eIndietro", s).onclick = () => { chiudi(); riapriPasto(iso, pasto); };
      const et = $("#eTogli", s); if (et) et.onclick = () => { piatti.splice(idx, 1); fine(piatti); };
    });
  }

  /* Impostazioni: valori di partenza delle stime */
  function formStimeBase() {
    const S = stimeConfig();
    const st = {}; for (const k in S) st[k] = { G: Object.assign({}, S[k].G), F: Object.assign({}, S[k].F) };
    apriScheda(`<h3>Stime veloci</h3>
      <p class="muted small" style="margin:-6px 0 12px">Valori di partenza a persona quando segni pizza, cena fuori o asporto. Nel pasto puoi sempre cambiarli.</p>
      <div id="sbCampi"></div>
      <div class="azioni"><button class="btn" id="sbBase">Valori iniziali</button><button class="btn primario" id="sbSalva">Salva</button></div>`, (s, chiudi) => {
      const disegna = () => { $("#sbCampi", s).innerHTML = Object.entries(S).map(([k, v]) => `<h2 class="gruppo">${v.icona} ${esc(v.nome)}</h2>${campiMacroHtml(k, st[k])}`).join(""); collegaCampiMacro(s, st); };
      disegna();
      $("#sbBase", s).onclick = () => { for (const k in STIME_BASE) st[k] = { G: Object.assign({}, STIME_BASE[k].G), F: Object.assign({}, STIME_BASE[k].F) }; disegna(); };
      $("#sbSalva", s).onclick = async () => {
        const dati = {}; for (const k in st) dati[k] = { G: st[k].G, F: st[k].F };
        try { await store.collection("config").doc("stime").set(dati); configStime = dati; chiudi(); toast("Stime salvate"); } catch (e) { errore(e); }
      };
    });
  }

  /* ---------- OBIETTIVI E MACRO DEL GIORNO ---------- */
  const OBIETTIVI_BASE = {
    G: { kcal: [1850, 1950], p: [90, 100], c: [210, 240], g: [55, 60] },
    F: { kcal: [2950, 3050], p: [145, 155], c: [380, 420], g: [80, 90] }
  };
  function obiettivi() {
    const o = JSON.parse(JSON.stringify(OBIETTIVI_BASE)), c = configObiettivi || {};
    ["G", "F"].forEach(chi => { if (c[chi]) MACRO_K.forEach(k => { const v = c[chi][k]; if (Array.isArray(v) && v.length === 2) o[chi][k] = v.map(Number); }); });
    return o;
  }
  const SLOT_GIORNO = ["colazione", "snack", "pranzo", "cena"];
  const NOMI_SLOT_G = { colazione: "Colazione", snack: "Snack", pranzo: "Pranzo", cena: "Cena" };
  const zeroM = () => ({ kcal: 0, p: 0, c: 0, g: 0 });
  const sommaM = (a, b, f = 1) => { MACRO_K.forEach(k => a[k] += (Number(b[k]) || 0) * f); return a; };
  const mediaRange = r => (r[0] + r[1]) / 2;

  /* Valori di un piatto per una persona (null = per quella persona non conta) */
  function macroPiatto(x, chi) {
    if (x.tipo === "stima") { const v = x[chi] || {}; return (Number(v.kcal) || 0) > 0 ? sommaM(zeroM(), v) : null; }
    if (x.tipo === "ric" || x.tipo === "avanzo") {
      const n = Number(chi === "G" ? x.pG : x.pF) || 0; if (!n) return null;
      const r = ricette.find(y => y.id === x.ricId); if (!r) return null;
      const rr = Array.isArray(x.ingr) ? Object.assign({}, r, { ingr: x.ingr }) : r;
      return sommaM(zeroM(), macroDi(righeRicetta(rr), chi), n);
    }
    return null;
  }
  /* Il sabato sera vuoto conta come la stima della pizza */
  function piattiPerConto(iso, pasto) {
    const l = piattiDi(iso, pasto);
    if (!l.length && ipotesi(iso, pasto) === "Pizza") { const p = stimeConfig().pizza; return [{ tipo: "stima", stima: "pizza", nome: "Pizza", G: p.G, F: p.F, ipotesi: true }]; }
    return l;
  }
  function valoriSlot(iso, slot, chi) {
    if (slot === "colazione" || slot === "snack") {
      const l = vociDelGiorno(iso, slot).voci[chi] || [];
      if (!l.some(x => x.alimId && x.q)) return null;
      const m = macroVoci(l); return { kcal: m.kcal, p: m.p, c: m.c, g: m.g };
    }
    let v = null;
    piattiPerConto(iso, slot).forEach(x => { const m = macroPiatto(x, chi); if (m) v = sommaM(v || zeroM(), m); });
    return v;
  }
  function macroGiorno(iso) {
    const out = {};
    ["G", "F"].forEach(chi => {
      const parti = {}, mancano = [];
      SLOT_GIORNO.forEach(s => { const v = valoriSlot(iso, s, chi); parti[s] = v || zeroM(); if (!v) mancano.push(s); });
      out[chi] = { parti, mancano, tot: SLOT_GIORNO.reduce((t, s) => sommaM(t, parti[s]), zeroM()) };
    });
    return out;
  }
  /* v0.35.0 · Giornata e pallini: gli obiettivi sono una fascia indicativa, uguale per tutti e 4 i macro.
     ok (verde) dentro la fascia o fuori di poco (±10%); sotto (grigio) o sopra (arancio) oltre il 10%. */
  function fasciaMacro(val, [min, max]) {
    if (val > max * 1.1) return "sopra";
    if (val < min * 0.9) return "sotto";
    return "ok";
  }
  function fasciaGiorno(g, ob) {
    if (g.mancano.length) return "incompleta";
    const s = MACRO_K.map(k => fasciaMacro(g.tot[k], ob[k]));
    return s.every(x => x === "ok") ? "ok" : s.includes("sopra") ? "sopra" : "sotto";
  }
  const TESTI_FASCIA = { ok: "tutto nella fascia", sotto: "qualcosa sotto", sopra: "qualcosa sopra", incompleta: "incompleta" };
  function scartoFascia(val, [min, max], k) {
    const u = k === "kcal" ? " kcal" : " g";
    if (val > max) return `${nInt(val - max)}${u} in più`;
    if (val < min) return `mancano ${nInt(min - val)}${u}`;
    return "nella fascia";
  }
  /* Budget dei pasti: (obiettivo medio − colazione − snack) diviso pranzo 45% / cena 55% */
  function budgetPasti(g, ob) {
    const resto = k => mediaRange(ob[k]) - g.parti.colazione[k] - g.parti.snack[k];
    return { pranzo: { kcal: resto("kcal") * 0.45, p: resto("p") * 0.45 }, cena: { kcal: resto("kcal") * 0.55, p: resto("p") * 0.55 } };
  }
  const nInt = n => Math.round(n).toLocaleString("it-IT");
  const palliniHtml = (iso, ob) => { const mg = macroGiorno(iso); return `<span class="pallini">${["G", "F"].map(chi => { const st = fasciaGiorno(mg[chi], ob[chi]); return `<i class="pal f-${st}" aria-label="${chi === "G" ? "Giada" : "Francesco"}: ${TESTI_FASCIA[st]}">${chi}</i>`; }).join("")}</span>`; };

  function formGiornata(iso) {
    const mg = macroGiorno(iso), ob = obiettivi();
    const d = new Date(iso + "T12:00:00");
    const pizza = !piattiDi(iso, "cena").length && ipotesi(iso, "cena") === "Pizza";
    const mancanti = SLOT_GIORNO.filter(s => mg.G.mancano.includes(s) || mg.F.mancano.includes(s));
    const chiManca = s => ["G", "F"].filter(chi => mg[chi].mancano.includes(s)).map(chi => chi === "G" ? "Giada" : "Francesco").join(" e ");
    const fmtN0 = (v, k) => nInt(v) + (k === "kcal" ? "" : " g");
    const barra = (g, chi, k) => {
      const [min, max] = ob[chi][k], tot = g.tot[k], scala = Math.max(tot, max * 1.15) || 1;
      const st = g.mancano.length ? "incompleta" : fasciaMacro(tot, [min, max]);
      const seg = SLOT_GIORNO.filter(s => g.parti[s][k] > 0).map(s => `<span class="seg seg-${s}" style="width:${(g.parti[s][k] / scala * 100).toFixed(2)}%" title="${NOMI_SLOT_G[s]} ${nInt(g.parti[s][k])}"></span>`).join("");
      return `<div class="barra-m">
        <div class="barra-et"><span><b>${k === "kcal" ? "kcal" : k.toUpperCase()}</b> <b class="tot-m">${fmtN0(tot, k)}</b> <small>su ${min === max ? fmtN0(min, k) : nInt(min) + "–" + fmtN0(max, k)}</small></span><span class="scarto f-${st}">${g.mancano.length ? "incompleta" : scartoFascia(tot, [min, max], k)}</span></div>
        <div class="traccia">${seg}</div>
        <div class="fascia-riga"><span style="left:${(min / scala * 100).toFixed(2)}%;width:${Math.max(1.5, (max - min) / scala * 100).toFixed(2)}%"></span></div></div>`;
    };
    const persona = chi => {
      const g = mg[chi], o = ob[chi], st = fasciaGiorno(g, o);
      return `<div class="persona giornata">
        <div class="gt"><b>${chi === "G" ? "Giada" : "Francesco"}</b><span class="stato"><i class="pal f-${st}" aria-hidden="true">${chi}</i> ${st === "ok" || st === "incompleta" ? TESTI_FASCIA[st] : ["ok", "sotto", "sopra"].map(f => [f, MACRO_K.filter(k => fasciaMacro(g.tot[k], o[k]) === f).length]).filter(([, n]) => n).map(([f, n]) => `${n} ${f === "ok" ? "nella fascia" : f}`).join(" · ")}</span></div>
        ${MACRO_K.map(k => barra(g, chi, k)).join("")}
        <p class="small legenda">${SLOT_GIORNO.map(s => `<span><i class="leg seg-${s}"></i>${NOMI_SLOT_G[s]} <b>${g.mancano.includes(s) ? "—" : nInt(g.parti[s].kcal)}</b></span>`).join("")} <span class="muted">kcal</span></p>
      </div>`;
    };
    apriScheda(`<h3 style="text-transform:none">Giornata · ${esc(d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" }))}</h3>
      ${mancanti.length ? `<div class="avviso-giorno"><p class="small" style="margin:0 0 6px">Giornata incompleta: mancano i valori di ${mancanti.map(s => `<b>${NOMI_SLOT_G[s].toLowerCase()}</b> (${chiManca(s)})`).join(", ")}.</p>
        <div class="azioni-valori" style="margin:0">${mancanti.map(s => `<button type="button" class="btn piccolo" data-gm="${s}">${s === "pranzo" || s === "cena" ? "+ stima " + NOMI_SLOT_G[s].toLowerCase() : "Apri " + NOMI_SLOT_G[s].toLowerCase()}</button>`).join("")}</div></div>` : ""}
      ${pizza ? `<p class="muted small" style="margin:0 2px 8px">Sabato sera vuoto: conto la pizza (stima).</p>` : ""}
      ${persona("G")}${persona("F")}
      <p class="muted small" style="margin:4px 2px 0">La riga sotto ogni barra segna la fascia dell'obiettivo: è indicativa, quindi è verde anche se sei fuori di poco (fino al 10%). Grigio = sotto, arancio = sopra. I piatti scritti a mano non contano.</p>
      <div class="azioni"><button class="btn primario" id="gChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#gChiudi", s).onclick = chiudi;
      s.querySelectorAll("[data-gm]").forEach(b => b.onclick = () => {
        const sl = b.dataset.gm; chiudi();
        setTimeout(() => sl === "pranzo" || sl === "cena" ? formStima(iso, sl, null) : formFisso(iso, sl), 60);
      });
    });
  }

  function formObiettivi() {
    const ob = obiettivi();
    apriScheda(`<h3>Obiettivi giornalieri</h3>
      <p class="muted small" style="margin:-6px 0 12px">Da – a, per persona. Servono per i pallini della settimana e la scheda Giornata.</p>
      ${["G", "F"].map(chi => `<div class="persona"><b>${chi === "G" ? "Giada" : "Francesco"}</b>
        ${MACRO_K.map(k => `<div class="riga-ob"><span>${k === "kcal" ? "kcal" : k.toUpperCase() + " (g)"}</span><input inputmode="decimal" data-ob="${chi}|${k}|0" value="${ob[chi][k][0]}"><span>–</span><input inputmode="decimal" data-ob="${chi}|${k}|1" value="${ob[chi][k][1]}"></div>`).join("")}</div>`).join("")}
      <div class="azioni"><button class="btn" id="oBase">Valori iniziali</button><button class="btn primario" id="oSalva">Salva</button></div>`, (s, chiudi) => {
      $("#oBase", s).onclick = () => s.querySelectorAll("[data-ob]").forEach(i => { const [chi, k, j] = i.dataset.ob.split("|"); i.value = OBIETTIVI_BASE[chi][k][j]; });
      $("#oSalva", s).onclick = async () => {
        const dati = { G: {}, F: {} };
        let ok = true;
        s.querySelectorAll("[data-ob]").forEach(i => { const [chi, k, j] = i.dataset.ob.split("|"), n = Number(String(i.value).replace(",", ".")); if (!isFinite(n) || n < 0 || i.value.trim() === "") ok = false; (dati[chi][k] = dati[chi][k] || [])[j] = n; });
        if (!ok) return toast("Controlla i numeri");
        ["G", "F"].forEach(chi => MACRO_K.forEach(k => dati[chi][k].sort((a, b) => a - b)));
        try { await store.collection("config").doc("obiettivi").set(dati); configObiettivi = dati; chiudi(); toast("Obiettivi salvati"); } catch (e) { errore(e); }
      };
    });
  }

  /* ---------- PORZIONI E RICETTE NELLA SETTIMANA ---------- */
  const CATEGORIE = { carbo: "carboidrato", proteina: "proteina", grasso: "grasso", altro: "altro" };
  /* Porzione di Francesco (passo 6): i fattori sono il rapporto tra quello che resta per pranzo e cena
     (obiettivo medio − colazione e snack della routine) di Francesco e quello di Giada, per carboidrati, proteine e grassi.
     Un fattore si può ritoccare a mano (config porzioni → fattoriMano); vuoto = automatico. */
  const NOMI_FATTORI = { carbo: ["Carboidrati", "c"], proteina: ["Proteine", "p"], grasso: ["Grassi", "g"] };
  let calcolandoFattori = false, cacheFattori = null;
  function routineMacro(chi) {
    const t = zeroM(); let trovata = false;
    ["colazione", "snack"].forEach(sl => { const l = (routine[sl] || {})[chi] || []; if (l.some(x => x.alimId && x.q)) { trovata = true; sommaM(t, macroVoci(l)); } });
    return { t, trovata };
  }
  function fattoriCalcolati() {
    if (cacheFattori) return cacheFattori;
    calcolandoFattori = true;   // mentre calcolo la routine (che può contenere preparazioni) i fattori non servono
    let rG, rF;
    try { rG = routineMacro("G"); rF = routineMacro("F"); } finally { calcolandoFattori = false; }
    const ob = obiettivi(), usaRoutine = rG.trovata && rF.trovata;
    const resto = (chi, r, k) => mediaRange(ob[chi][k]) - (usaRoutine ? r.t[k] : 0);
    const out = { usaRoutine, resti: {} };
    const rapp = (nome, k) => {
      const g = resto("G", rG, k), f = resto("F", rF, k), ok = g > 0 && f > 0;
      out.resti[nome] = { G: g, F: f, ok };
      out[nome] = ok ? f / g : mediaRange(ob.F[k]) / mediaRange(ob.G[k]);
    };
    rapp("carbo", "c"); rapp("proteina", "p"); rapp("grasso", "g"); rapp("kcal", "kcal");
    cacheFattori = out; setTimeout(() => { cacheFattori = null; }, 0);   // vale per il disegno in corso
    return out;
  }
  function fattori() {
    const a = fattoriCalcolati(), m = config.fattoriMano || {}, out = { kcal: a.kcal };
    Object.keys(NOMI_FATTORI).forEach(k => { out[k] = Number(m[k]) > 0 ? Number(m[k]) : a[k]; });
    return out;
  }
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
  const arrotF = g => g >= 20 ? Math.round(g / 5) * 5 : Math.round(g);   // grammi di Francesco: a 5 g sopra i 20 g

  /* Ingredienti calcolati: grammi a porzione per Giada e Francesco e totale da cucinare */
  function calcolaIngredienti(r, totG, totF) {
    return righeRicetta(r).map(x => x.occhio
      ? { nome: x.nome, testo: x.nome, occhio: true, g: x.g }
      : { nome: x.nome, testo: x.nome, g: x.g, gF: x.gF, pz: x.pz, al: x.al, tot: x.pz ? Math.round((totG * x.g + totF * x.gF) * 2) / 2 : arrot(totG * x.g + totF * x.gF) });
  }
  /* Cerca in dispensa un prodotto con parole in comune */
  function trovaInDispensa(testo) {
    const parole = (testo || "").toLowerCase().split(/[^a-zàèéìòù]+/).filter(w => w.length > 3);
    if (!parole.length) return null;
    return tuttiGliElementi().filter(p => p._prep || !finito(p)).find(p => { const n = (p.nome || "").toLowerCase(); return parole.some(w => n.includes(w) || n.split(/\s+/).some(pn => pn.length > 3 && w.includes(pn))); }) || null;
  }
  const qtaDisp = p => p._prep ? fmtQta(p) : descrConf(confDi(p));

  function sceltaRicetta(onScelta) {
    apriScheda(`<h3>Scegli una ricetta</h3>
      <input class="cerca" id="svCerca" type="search" placeholder="Cerca…" autocomplete="off" style="background:#F1EBDF">
      <div id="svLista"></div>`, (s, chiudi) => {
      const disegna = () => {
        const q = $("#svCerca", s).value.trim().toLowerCase();
        const lista = ricette.filter(r => r.tipo !== "preparazione").filter(r => !q || (r.nome || "").toLowerCase().includes(q) || righeRicetta(r).some(x => x.nome.toLowerCase().includes(q)))
          .sort((a, b) => (b.voto || 0) - (a.voto || 0) || (a.nome || "").localeCompare(b.nome || "", "it"));
        $("#svLista", s).innerHTML = lista.length ? `<div class="lista" style="box-shadow:none;background:#F6F1E8">${lista.map(rigaRicetta).join("")}</div>` : `<p class="muted centro">Nessuna ricetta.</p>`;
        s.querySelectorAll("[data-ric]").forEach(b => b.onclick = () => { const r = ricette.find(x => x.id === b.dataset.ric); chiudi(); setTimeout(() => onScelta(r), 60); });
      };
      $("#svCerca", s).oninput = disegna; disegna();
    });
  }

  const contatoreHtml = (id, val) => `<div class="contatore"><button type="button" data-meno-c="${id}">−</button><span class="val" id="${id}">${val}</span><button type="button" data-piu-c="${id}">+</button></div>`;

  function formRicettaPasto(iso, pasto, v, idx) {
    const piatti = JSON.parse(JSON.stringify(piattiDi(iso, pasto)));
    const att = idx != null ? piatti[idx] : null;
    const altreRic = piatti.some((x, i) => x.tipo === "ric" && i !== idx);
    const st = Object.assign({ pG: 1, pF: 1, extraG: pasto === "cena" ? 1 : 0, extraF: pasto === "cena" ? 1 : 0 }, att || {}, destDi(iso, pasto));
    /* Copia modificabile: se per questo giorno gli ingredienti sono stati cambiati, valgono quelli (la ricetta salvata non cambia) */
    let ingrGiorno = att && Array.isArray(att.ingr) ? JSON.parse(JSON.stringify(att.ingr)) : null;
    const ricOra = () => ingrGiorno ? Object.assign({}, v, { ingr: ingrGiorno }) : v;
    apriScheda(`
      <h3 style="text-transform:none">${esc(titoloPasto(iso, pasto))}</h3>
      <p style="margin:-6px 0 4px;font-weight:700;font-size:1.1rem">🍽 ${esc(v.nome)}</p>
      <p class="small" id="rModInfo" style="margin:0 0 10px"></p>
      <div class="porz">
        <div></div><b>Giada</b><b>Francesco</b>
        <span>Per questo pasto</span>${contatoreHtml("cPG", st.pG)}${contatoreHtml("cPF", st.pF)}
        <span>Porzioni extra</span>${contatoreHtml("cEG", st.extraG)}${contatoreHtml("cEF", st.extraF)}
      </div>
      ${destHtml(st)}
      ${altreRic ? `<p class="muted small" id="rDestNota" style="margin:-4px 2px 10px">La destinazione degli avanzi vale per tutto il pasto.</p>` : ""}
      <div class="macro-box" id="rMacroP"></div>
      <p class="small" id="rQuota" style="margin:-4px 2px 12px"></p>
      <h2 class="gruppo">Ingredienti</h2>
      <div class="azioni-valori"><button type="button" class="btn primario" id="rModGiorno">✏️ Modifica per questo giorno</button><button type="button" class="btn" id="rApri">Apri ricetta</button></div>
      <div id="rIngr"></div>
      <div class="azioni"><button class="btn" id="rIndietro">Indietro</button><button class="btn primario" id="rOk">Salva</button></div>
      ${att ? `<button class="btn pericolo" id="rTogli" style="width:100%;margin-top:10px">Togli dal pasto</button>` : ""}`, (s, chiudi) => {
      const num = id => Number($("#" + id, s).textContent) || 0;
      s.querySelectorAll("[data-piu-c]").forEach(b => b.onclick = () => { const e = $("#" + b.dataset.piuC, s); e.textContent = num(b.dataset.piuC) + 1; aggiorna(); });
      s.querySelectorAll("[data-meno-c]").forEach(b => b.onclick = () => { const e = $("#" + b.dataset.menoC, s); e.textContent = Math.max(0, num(b.dataset.menoC) - 1); aggiorna(); });
      let dest = st.dest;
      $("#rGPasto", s).value = st.destPasto;
      scelta($("#rDestScelta", s), dest, x => { dest = x; aggiorna(); });
      const aggiorna = () => {
        const extra = num("cEG") + num("cEF");
        $("#rDest", s).hidden = !extra;
        const dn = $("#rDestNota", s); if (dn) dn.hidden = !extra;
        $("#rGiorno", s).hidden = dest !== "giorno";
        const ingr = calcolaIngredienti(ricOra(), num("cPG") + num("cEG"), num("cPF") + num("cEF"));
        const mG = macroDi(righeRicetta(ricOra()), "G"), mF = macroDi(righeRicetta(ricOra()), "F");
        $("#rModInfo", s).innerHTML = ingrGiorno ? `<span class="tag casa">✏️ modificata per questo giorno</span> <button type="button" class="link" id="rOriginale">torna alla ricetta originale</button>` : "";
        const ro = $("#rOriginale", s); if (ro) ro.onclick = () => { ingrGiorno = null; aggiorna(); toast("Tornata alla ricetta originale (salva per confermare)"); };
        $("#rMacroP", s).innerHTML = `<div><span>Giada</span>${macroTesto(mG)}</div><div><span>Francesco</span>${macroTesto(mF)}</div><p class="muted small" style="margin:4px 0 0">a porzione</p>`;
        const mgq = macroGiorno(iso), obq = obiettivi();
        const quota = (chi, m, n) => { if (!n || !m.kcal) return ""; const b = budgetPasti(mgq[chi], obq[chi])[pasto]; return `<span><b>${chi === "G" ? "Giada" : "Francesco"}</b> ${b.kcal > 0 ? Math.round(m.kcal * n / b.kcal * 100) + "% del budget " + (pasto === "pranzo" ? "del pranzo" : "della cena") + " · " : ""}${Math.round(m.p * n / mediaRange(obq[chi].p) * 100)}% delle proteine del giorno</span>`; };
        const qG = quota("G", mG, num("cPG")), qF = quota("F", mF, num("cPF"));
        $("#rQuota", s).innerHTML = qG || qF ? `<span class="muted">Sulla giornata</span><br>${[qG, qF].filter(Boolean).join("<br>")}` : "";
        $("#rIngr", s).innerHTML = ingr.length ? `<div class="lista" style="box-shadow:none;background:#F6F1E8">${ingr.map((x, i) => {
          const disp = trovaInDispensa(x.testo);
          return `<div class="riga"><div class="info"><div class="nome" style="white-space:normal">${esc(x.testo || x.nome)}${x.occhio ? ` <span class="muted small">a occhio${x.g ? ` (~${x.g} g a porzione)` : ""}</span>` : ` <span class="tag">${String(x.tot).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"}${circaPz(x.al, x.tot, x.pz)}</span>`}</div>
            ${x.occhio ? "" : `<div class="sotto"><span>a porzione: Giada ${String(x.g).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"} · Francesco ${String(x.gF).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"}</span></div>`}
            <div class="sotto">${disp ? `<span class="tag casa">✓ in dispensa: ${esc(disp.nome)} (${qtaDisp(disp)})</span>` : ""}</div></div>
            <button type="button" class="btn piccolo" data-spesa="${i}">+ spesa</button></div>`;
        }).join("")}</div>` : `<p class="muted">Questa ricetta non ha ingredienti segnati.</p>`;
        s.querySelectorAll("[data-spesa]").forEach(b => b.onclick = async () => {
          const x = ingr[Number(b.dataset.spesa)];
          try { await store.collection("spesa_extra").add({ nome: `${x.testo || x.nome}${x.occhio ? "" : ` (${String(x.tot).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"})`}`, fatto: false, creato: new Date().toISOString() }); b.textContent = "✓"; b.disabled = true; toast("Aggiunto alla spesa"); } catch (e) { errore(e); }
        });
      };
      aggiorna();
      $("#rModGiorno", s).onclick = () => modificaPerGiorno(v, ingrGiorno || v.ingr || [], (nuovi, ancheRicetta) => {
        if (ancheRicetta) { v = Object.assign({}, v, { ingr: nuovi }); ingrGiorno = null; } else ingrGiorno = nuovi;
        aggiorna();
      }, { nG: num("cPG") + num("cEG"), nF: num("cPF") + num("cEF") });
      $("#rApri", s).onclick = () => vediRicetta(v);
      $("#rIndietro", s).onclick = () => { chiudi(); riapriPasto(iso, pasto); };
      const fine = async (l, d) => { try { await salvaPasto(iso, pasto, l, d); chiudi(); riapriPasto(iso, pasto); } catch (e) { errore(e); } };
      const rt = $("#rTogli", s);
      if (rt) rt.onclick = () => { piatti.splice(idx, 1); fine(piatti, destDi(iso, pasto)); };
      $("#rOk", s).onclick = () => {
        const voce = { tipo: "ric", ricId: v.id, ingr: ingrGiorno || null, pG: num("cPG"), pF: num("cPF"), extraG: num("cEG"), extraF: num("cEF") };
        if (att) piatti[idx] = voce; else piatti.push(voce);
        const d = voce.extraG + voce.extraF ? { dest, destGiorno: $("#rGData", s).value || domaniDi(iso), destPasto: $("#rGPasto", s).value } : destDi(iso, pasto);
        fine(piatti, d);
      };
    });
  }

  /* Scheda per cambiare gli ingredienti solo per un giorno (copia della ricetta) */
  function modificaPerGiorno(v, ingrPartenza, onFatto, porzioni) {
    const ingr = JSON.parse(JSON.stringify(ingrPartenza));
    apriScheda(`<h3>Modifica per questo giorno</h3>
      <p class="muted small" style="margin:-6px 0 8px">${esc(v.nome)}. Puoi scrivere la porzione di Giada o le quantità di tutto il piatto. Tocca il nome di un ingrediente per sostituirlo. Con "Fatto" scegli se vale solo per questo giorno o anche per la ricetta.</p>
      <div id="mgEd"></div>
      <button type="button" class="btn" id="mgAgg" style="width:100%;margin-top:8px">+ Ingrediente</button>
      <div class="macro-box" id="mgMacro" style="margin-top:10px"></div>
      <button type="button" class="btn" id="mgNuova" style="width:100%">Salva come nuova ricetta</button>
      <div class="azioni"><button class="btn" id="mgAnnulla">Annulla</button><button class="btn primario" id="mgOk">Fatto</button></div>`, (s, chiudi) => {
      const ed = editorIngredienti(s, ingr, { lista: "#mgEd", macro: "#mgMacro", agg: "#mgAgg", totali: true, porzioni: porzioni || { nG: 2, nF: 2 } });
      const valido = () => { ed.leggi(); if (ingr.some(x => x.g != null && (Number.isNaN(x.g) || x.g < 0))) { toast("Controlla i grammi: solo numeri"); return false; } return true; };
      $("#mgAnnulla", s).onclick = chiudi;
      $("#mgOk", s).onclick = () => {
        if (!valido()) return;
        const nuovi = ingr.map(x => Object.assign({ alimId: x.alimId, g: x.g, occhio: !!x.occhio }, x.pz ? { pz: true } : {}, x.gF != null && !x.occhio ? { gF: x.gF } : {}));
        /* v0.38.0 · ogni volta: solo per questo giorno o anche nella ricetta */
        apriScheda(`<h3>Dove salvo le modifiche?</h3>
          <div class="menu-voci">
            <button type="button" class="menu-voce" id="mgSoloGiorno"><b>Solo per questo giorno</b><span class="small muted">La ricetta resta com'è</span></button>
            <button type="button" class="menu-voce" id="mgAncheRic"><b>Anche nella ricetta</b><span class="small muted">“${esc(v.nome)}” cambia per sempre</span></button>
          </div>
          <div class="azioni"><button class="btn" id="mgIndietro">Indietro</button></div>`, (s2, chiudi2) => {
          $("#mgIndietro", s2).onclick = chiudi2;
          $("#mgSoloGiorno", s2).onclick = () => { chiudi2(); chiudi(); onFatto(nuovi, false); };
          $("#mgAncheRic", s2).onclick = async () => {
            try { await store.collection("ricette").doc(v.id).update({ ingr: nuovi, aggiornato: new Date().toISOString() }); } catch (e) { errore(e); return; }
            chiudi2(); chiudi(); onFatto(nuovi, true); toast("Ricetta aggiornata");
          };
        });
      };
      $("#mgNuova", s).onclick = () => {
        if (!valido()) return;
        const copia = Object.assign(JSON.parse(JSON.stringify(stripId(v))), { nome: v.nome + " (variante)", voto: 0, ingr: ingr.map(x => Object.assign({ alimId: x.alimId, g: x.g, occhio: !!x.occhio }, x.pz ? { pz: true } : {}, x.gF != null && !x.occhio ? { gF: x.gF } : {})) });
        formRicetta(copia, true);
      };
    });
  }

  /* ---------- DISPENSA ---------- */
  function renderDispensa() {
    if (filtroLuogo === "alimenti") filtroLuogo = "tutti";   // dalla v0.26.0 gli alimenti stanno in Ricette → Ingredienti
    const conta = id => tuttiGliElementi().filter(p => p.luogo === id).length;
    view.innerHTML = `
      <div class="chips" id="chips">
        <button class="chip" data-v="tutti">Tutti<span class="n">${tuttiGliElementi().length}</span></button>
        <button class="chip casa" data-v="casa">Fatti in casa<span class="n">${prep.length}</span></button>
        <button class="chip cons" data-v="consumi">📊 Consumi</button>
        <button class="chip cons" data-v="storico">🕓 Storico</button>
        ${LUOGHI.map(l => `<button class="chip" data-v="${l.id}">${esc(l.nome)}<span class="n">${conta(l.id)}</span></button>`).join("")}
      </div>
      ${filtroLuogo === "casa" || filtroLuogo === "consumi" || filtroLuogo === "storico" ? "" : `<div class="cerca-altro"><input class="cerca" id="cerca" type="search" placeholder="Cerca un prodotto…" value="${esc(testoCerca)}" autocomplete="off"><button type="button" class="btn piccolo" id="dAltro">⋯ Altro</button></div>`}
      <div id="elenco"></div>`;
    view.querySelectorAll("#chips .chip").forEach(c => {
      c.setAttribute("aria-pressed", String(c.dataset.v === filtroLuogo));
      c.onclick = () => { filtroLuogo = c.dataset.v; $("#fab").hidden = filtroLuogo === "consumi" || filtroLuogo === "storico"; renderDispensa(); };
    });
    const ce = $("#cerca"); if (ce) ce.oninput = e => { testoCerca = e.target.value; renderElenco(); };
    const da = $("#dAltro"); if (da) da.onclick = menuDispensa;
    renderElenco();
  }

  /* Una volta sola (v0.24.2): le uova del catalogo diventano usabili a pezzi, 1 uovo ≈ 50 g */
  let caricatiAlimenti = false, caricataConfig = false, configMigrazioni = null, migrazioneUova = false, configPiano = null;
  async function migraUova() {
    if (!caricatiAlimenti || !caricataConfig || migrazioneUova || (configMigrazioni || {}).uovaPezzo) return;
    migrazioneUova = true;
    try {
      for (const a of alimenti.filter(x => /^uov[ao]\b/i.test(x.nome || "") && !(Number(x.pesoPezzo) > 0))) await store.collection("alimenti").doc(a.id).update({ pesoPezzo: 50 });
      await store.collection("config").doc("migrazioni").update({ uovaPezzo: true });
    } catch (e) { console.warn("migrazione uova", e); migrazioneUova = false; }
  }
  /* Una volta sola (v0.26.0): "a confezioni" e "a livello" diventano confezioni con il loro livello */
  let caricatiProdotti = false, migrazioneConf = false;
  async function migraConfezioni() {
    if (!caricatiProdotti || !caricataConfig || migrazioneConf || (configMigrazioni || {}).confezioni) return;
    migrazioneConf = true;
    try {
      for (const p of prodotti.filter(x => !Array.isArray(x.conf))) await store.collection("prodotti").doc(p.id).update({ conf: confDi(p), modo: "conf" });
      await store.collection("config").doc("migrazioni").update({ confezioni: true });
    } catch (e) { console.warn("migrazione confezioni", e); migrazioneConf = false; }
  }

  /* ---------- REGISTRO DEI CAMBIAMENTI (Storico) ----------
     Ogni −/+, cambio di livello, "Preso", prodotto nuovo/eliminato, preparazione rifatta viene segnato in "movimenti".
     I tocchi ripetuti sullo stesso prodotto, della stessa persona, entro 2 minuti diventano un solo movimento. */
  let movimenti = [], configPersone = null, settStorico = 0;
  const ultimoMov = {};
  function chiSono() {
    const m = (configPersone || {})[utente && utente.id]; if (m) return m;
    const e = (utente && utente.email) || ""; return e ? e.split("@")[0] : "?";
  }
  const siglaChi = c => c === "Giada" ? "G" : c === "Francesco" ? "F" : String(c || "?").slice(0, 1).toUpperCase();
  function tipoCambio(da, a, livello) {
    if (Array.isArray(da) || Array.isArray(a)) {
      const cd = ordinaConf(da || []), ca = ordinaConf(a || []);
      if (cd.join() === ca.join()) return null;
      if (!ca.length) return "finito";
      return quantConf(ca) < quantConf(cd) ? "usato" : "comprato";
    }
    da = Number(da) || 0; a = Number(a) || 0;
    if (a === da) return null;
    if (a === 0) return "finito";
    if (a < da) return "usato";
    return livello ? "comprato" : "aggiunto";
  }
  async function registra(m) {
    const ora = Date.now(), chi = chiSono(), k = (m.prep ? "prep:" : "") + m.prodId, u = ultimoMov[k];
    const unibili = ["usato", "aggiunto", "finito", "comprato"];
    try {
      /* si uniscono solo i tocchi (−/+ e livello); "Preso", modifiche dalla scheda, nuovo, eliminato e rifatto restano separati */
      const vicino = u && u.id && !u.separato && !m.separato && u.chi === chi && ora - u.ts < 120000 && !!u.livello === !!m.livello && unibili.includes(m.tipo) && unibili.includes(u.tipo);
      if (vicino) {
        const tipo = tipoCambio(u.da, m.a, m.livello);
        if (!tipo) { await store.collection("movimenti").doc(u.id).delete(); delete ultimoMov[k]; return; }   // tornato com'era
        await store.collection("movimenti").doc(u.id).update({ a: m.a, tipo, ts: ora, giorno: oggiISO() });
        Object.assign(u, { a: m.a, tipo, ts: ora });
        return;
      }
      const dati = { ts: ora, giorno: oggiISO(), tipo: m.tipo, prodId: m.prodId, prep: !!m.prep, nome: m.nome || "", da: m.da ?? null, a: m.a ?? null, unita: m.unita || "", livello: !!m.livello, chi, uid: utente ? utente.id : null };
      const ref = await store.collection("movimenti").add(dati);
      ultimoMov[k] = Object.assign({ id: ref && ref.id, separato: !!m.separato }, dati);
    } catch (e) { console.warn("registro", e); }   // il registro non deve mai bloccare l'app
  }
  const TIPI_MOV = { finito: "finito", usato: "usato", aggiunto: "aggiunto", comprato: "comprato", nuovo: "nuovo", eliminato: "eliminato", rifatto: "rifatto" };
  const valMov = (m, v) => v == null ? "—" : Array.isArray(v) ? descrConf(v) : m.livello ? LIVELLI[v] : `${(Math.round(Number(v) * 10) / 10).toLocaleString("it-IT")}${m.unita ? " " + m.unita : ""}`;
  const oraMov = m => new Date(m.ts).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
  function testoMov(m) {
    if (m.tipo === "nuovo") return `aggiunto alla dispensa${m.a != null ? " (" + valMov(m, m.a) + ")" : ""}`;
    if (m.tipo === "eliminato") return "eliminato";
    return `${valMov(m, m.da)} → ${valMov(m, m.a)}`;
  }

  function renderStorico(el) {
    const [da, a] = settimanaDa(settStorico);
    const lista = movimenti.filter(m => m.giorno >= da && m.giorno <= a).sort((x, y) => y.ts - x.ts);
    const etich = `${new Date(da + "T12:00:00").getDate()} – ${new Date(a + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" })}`;
    const voce = m => `<span class="mov-voce">${esc(m.nome)} <span class="muted small">${esc(giornoBreve(m.giorno))} · ${esc(siglaChi(m.chi))}</span></span>`;
    const blocco = (titolo, tipi) => { const l = lista.filter(m => tipi.includes(m.tipo)); return l.length ? `<p class="sotto-gruppo">${titolo} (${l.length})</p><div class="mov-blocco">${l.map(voce).join("")}</div>` : ""; };
    const giorni = [...new Set(lista.map(m => m.giorno))];
    const tutti = giorni.map(g => `<p class="sotto-gruppo">${esc(new Date(g + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "short" }))}</p><div class="lista">${lista.filter(m => m.giorno === g).map(m => `<div class="riga"><div class="info"><div class="nome" style="white-space:normal">${esc(m.nome)}${m.prep ? ` <span class="tag casa">fatto in casa</span>` : ""}</div>
      <div class="sotto"><span class="muted">${oraMov(m)}</span><span class="tag${m.tipo === "finito" ? " warn" : ""}">${TIPI_MOV[m.tipo] || m.tipo}</span><span>${esc(testoMov(m))}</span><span class="muted">${esc(siglaChi(m.chi))}</span></div></div></div>`).join("")}</div>`).join("");
    el.innerHTML = `
      <div class="sett-nav"><button class="freccia" id="stPrima" aria-label="Settimana prima">‹</button><b>${esc(etich)}</b><button class="freccia" id="stDopo" aria-label="Settimana dopo">›</button></div>
      <p class="muted small" style="margin:6px 4px 10px">Si segna da solo quando cambi il livello di una confezione, ne aggiungi una, premi "Preso" in Spesa, aggiungi, elimini o rifai qualcosa. G = Giada, F = Francesco.</p>
      ${lista.length ? `<div class="storico-riassunto">${blocco("Finiti", ["finito"])}${blocco("Comprati", ["comprato", "nuovo"])}${blocco("Rifatti in casa", ["rifatto"])}${!lista.some(m => ["finito", "comprato", "nuovo", "rifatto"].includes(m.tipo)) ? `<p class="muted small" style="margin:4px">Niente di finito o comprato: solo piccoli cambiamenti.</p>` : ""}</div>
        ${sezioneHtml("storico:tutti", "Tutti i cambiamenti", tutti, sezioneAperta("storico:tutti", false, false), `<span class="sez-info"><span class="n">${lista.length}</span></span>`)}`
      : `<div class="vuoto"><b>Nessun cambiamento in questa settimana</b>Il registro parte dalla versione 0.23.0.</div>`}`;
    $("#stPrima", el).onclick = () => { settStorico--; renderStorico(el); };
    $("#stDopo", el).onclick = () => { settStorico++; renderStorico(el); };
    collegaSezioni(el, false);
  }

  /* Nella scheda di un prodotto o di una preparazione: quante volte è finito e ogni quanto */
  function storicoElementoHtml(id, prep) {
    const l = movimenti.filter(m => m.prodId === id && !!m.prep === !!prep).sort((x, y) => x.ts - y.ts);
    if (!l.length) return `<p class="muted small storico-el">Storico: ancora nessun cambiamento registrato.</p>`;
    const ora = Date.now(), giorno = 86400000;
    const finiti = l.filter(m => m.tipo === "finito");
    const nMese = finiti.filter(m => ora - m.ts <= 30 * giorno).length;
    const recenti = finiti.filter(m => ora - m.ts <= 120 * giorno);
    let ogni = "";
    if (recenti.length >= 2) { const d = (recenti[recenti.length - 1].ts - recenti[0].ts) / (recenti.length - 1) / giorno; ogni = ` · circa ogni ${Math.max(1, Math.round(d))} ${Math.round(d) === 1 ? "giorno" : "giorni"}`; }
    const ult = l[l.length - 1];
    return `<p class="small storico-el"><b>Storico:</b> ${nMese ? `finito ${nMese} ${nMese === 1 ? "volta" : "volte"} negli ultimi 30 giorni${ogni}` : finiti.length ? `ultima volta finito ${esc(giornoBreve(finiti[finiti.length - 1].giorno))}${ogni}` : "mai finito finora"} · ultimo cambiamento ${esc(giornoBreve(ult.giorno))}: ${esc(TIPI_MOV[ult.tipo] || ult.tipo)} (${esc(siglaChi(ult.chi))})</p>`;
  }

  function formChiSono() {
    let scelto = (configPersone || {})[utente.id] || "";
    apriScheda(`<h3>Chi sei</h3>
      <p class="muted small" style="margin:-6px 0 10px">Serve per lo Storico della dispensa: accanto a ogni cambiamento c'è chi l'ha fatto. Vale per questo account (${esc(utente.email || "")}).</p>
      <div class="scelta" id="csScelta"><button type="button" data-v="Giada">Giada</button><button type="button" data-v="Francesco">Francesco</button></div>
      <div class="azioni"><button class="btn" id="csAnnulla">Annulla</button><button class="btn primario" id="csOk">Salva</button></div>`, (s, chiudi) => {
      scelta($("#csScelta", s), scelto, v => { scelto = v; });
      $("#csAnnulla", s).onclick = chiudi;
      $("#csOk", s).onclick = async () => {
        if (!scelto) return toast("Scegli Giada o Francesco");
        try { await store.collection("config").doc("persone").update({ [utente.id]: scelto }); configPersone = Object.assign({}, configPersone, { [utente.id]: scelto }); chiudi(); toast("Salvato"); } catch (e) { errore(e); }
      };
    });
  }

  /* ---------- SEZIONI RICHIUDIBILI (Dispensa e Alimenti) ----------
     Lo stato aperto/chiuso si ricorda su questo telefono. Senza scelta salvata: aperta solo se ha avvisi.
     Con la ricerca attiva si aprono le sezioni con risultati (senza salvare). */
  function statoSezioni() { try { return JSON.parse(localStorage.getItem("ap-sezioni") || "{}"); } catch (e) { return {}; } }
  function salvaSezione(chiave, aperta) { const s = statoSezioni(); s[chiave] = aperta; try { localStorage.setItem("ap-sezioni", JSON.stringify(s)); } catch (e) { /* niente memoria: pazienza */ } }
  function sezioneAperta(chiave, predefinita, cercando) { if (cercando) return true; const s = statoSezioni(); return chiave in s ? !!s[chiave] : !!predefinita; }
  function sezioneHtml(chiave, titolo, contenuto, aperta, extra = "") {
    return `<details class="sezione" data-sez="${esc(chiave)}"${aperta ? " open" : ""}><summary><span class="sez-titolo">${titolo}</span>${extra}</summary>${contenuto}</details>`;
  }
  function collegaSezioni(root, cercando) {
    root.querySelectorAll("details.sezione > summary").forEach(s => s.addEventListener("click", () => {
      if (cercando) return;
      const d = s.parentElement; setTimeout(() => salvaSezione(d.dataset.sez, d.open), 0);
    }));
  }
  function apriChiudiTutto(root, aperta) { root.querySelectorAll("details.sezione").forEach(d => { d.open = aperta; salvaSezione(d.dataset.sez, aperta); }); }
  const categoriaProdotto = p => {
    if (p._prep) return "Fatti in casa";
    if (p.categoria && GRUPPI_ALIM.includes(p.categoria)) return p.categoria;
    const al = p.alimentoId && alimenti.find(a => a.id === p.alimentoId);
    return al && GRUPPI_ALIM.includes(al.gruppo) ? al.gruppo : "Altro";
  };
  const daComprare = p => p._prep ? prepBassa(p) : sottoScorta(p) || !!p.inLista;
  const inScadenza = p => { const g = giorniAllaScadenza(p); return g !== null && g <= 3; };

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
    if (filtroLuogo === "consumi") return renderConsumi(el);
    if (filtroLuogo === "storico") return renderStorico(el);
    const q = testoCerca.trim().toLowerCase();
    const tutti = tuttiGliElementi();
    let lista = tutti.filter(p => (filtroLuogo === "tutti" || p.luogo === filtroLuogo) && (!q || (p.nome || "").toLowerCase().includes(q)));
    if (!tutti.length) {
      el.innerHTML = `<div class="vuoto"><b>La dispensa è vuota</b>Premi + per aggiungere il primo prodotto.</div>`;
      return;
    }
    if (!lista.length) { el.innerHTML = `<div class="vuoto">Nessun prodotto qui.</div>`; return; }
    lista.sort(ordina);
    const cercando = !!q;
    /* dentro un luogo: titoletti per categoria (Fatti in casa prima, poi i gruppi degli alimenti) */
    const perCategoria = ps => ["Fatti in casa"].concat(GRUPPI_ALIM).map(c => [c, ps.filter(p => categoriaProdotto(p) === c)]).filter(([, l]) => l.length)
      .map(([c, l]) => `<p class="sotto-gruppo">${esc(c)}</p><div class="lista">${l.map(p => p._prep ? rigaPrep(p) : rigaProdotto(p)).join("")}</div>`).join("");
    /* i prodotti finiti vanno in fondo, nel gruppo "Finiti" */
    const finiti = lista.filter(p => !p._prep && finito(p));
    lista = lista.filter(p => p._prep || !finito(p));
    const ncF = finiti.filter(daComprare).length;
    const gruppoFiniti = finiti.length ? sezioneHtml("finiti", "Finiti", `<div class="lista">${finiti.map(rigaProdotto).join("")}</div>`, sezioneAperta("finiti", false, cercando),
      `<span class="sez-info"><span class="n">${finiti.length}</span>${ncF ? `<span class="tag warn">${ncF} da comprare</span>` : ""}</span>`) : "";
    if (filtroLuogo === "tutti") {
      const gruppi = LUOGHI.map(l => [l, lista.filter(p => p.luogo === l.id)]).filter(([, ps]) => ps.length);
      el.innerHTML = `<div class="apri-chiudi"><button type="button" class="link" id="sezApri">Apri tutto</button> · <button type="button" class="link" id="sezChiudi">Chiudi tutto</button></div>` +
        gruppi.map(([l, ps]) => {
          const nc = ps.filter(daComprare).length, ns = ps.filter(inScadenza).length;
          const extra = `<span class="sez-info"><span class="n">${ps.length}</span>${nc ? `<span class="tag warn">${nc} da comprare</span>` : ""}${ns ? `<span class="tag warn">${ns} in scadenza</span>` : ""}</span>`;
          return sezioneHtml("luogo:" + l.id, esc(l.nome), perCategoria(ps), sezioneAperta("luogo:" + l.id, nc || ns, cercando), extra);
        }).join("") + gruppoFiniti;
      collegaSezioni(el, cercando);
      $("#sezApri", el).onclick = () => apriChiudiTutto(el, true);
      $("#sezChiudi", el).onclick = () => apriChiudiTutto(el, false);
    } else { el.innerHTML = `<h2 class="gruppo">${esc(nomeLuogo(filtroLuogo))}</h2>` + perCategoria(lista) + gruppoFiniti; collegaSezioni(el, cercando); }
    el.querySelectorAll("[data-apri-prep]").forEach(b => b.onclick = () => formPrep(prep.find(x => x.id === b.dataset.apriPrep)));
    el.querySelectorAll("[data-ppiu]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.ppiu, +1));
    el.querySelectorAll("[data-pmeno]").forEach(b => b.onclick = () => cambiaPrep(b.dataset.pmeno, -1));
    el.querySelectorAll("[data-apri]").forEach(b => b.onclick = () => formProdotto(prodotti.find(p => p.id === b.dataset.apri)));
    el.querySelectorAll("[data-vaso]").forEach(b => b.onclick = () => { const [id, i] = b.dataset.vaso.split(":"); sceltaLivello(id, Number(i)); });
    el.querySelectorAll("[data-piuconf]").forEach(b => b.onclick = () => aggiungiConfezione(b.dataset.piuconf));
  }

  function rigaProdotto(p) {
    const basso = sottoScorta(p), c = confDi(p);
    const sotto = [];
    if (basso) sotto.push(`<span class="tag warn">da comprare</span>`);
    else if (p.inLista) sotto.push(`<span class="tag warn">in lista</span>`);
    const ts = tagScadenza(p); if (ts) sotto.push(ts);
    if (p.base) sotto.push(`<span class="tag base">base</span>`);
    if (p.orto) sotto.push(`<span class="tag">orto</span>`);
    sotto.push(`<span>${descrConf(c)}</span>`);
    if (p.marca) sotto.push(`<span class="muted">${esc(p.marca)}</span>`);
    /* vasetti: con più di 5 confezioni le piene si riassumono in "N×" */
    const piene = c.filter(v => v === 3).length;
    let vasi;
    if (!c.length) vasi = `<span class="vaso-btn spento" aria-hidden="true">${vasetto(0)}</span>`;
    else if (c.length > 5 && piene > 1) vasi = `<span class="nconf">${piene}×</span>` + c.slice(piene - 1).map((v, k) => `<button class="vaso-btn" data-vaso="${p.id}:${piene - 1 + k}" aria-label="Confezione: ${LIVELLI[v]}. Tocca per cambiare">${vasetto(v, basso)}</button>`).join("");
    else vasi = c.map((v, k) => `<button class="vaso-btn" data-vaso="${p.id}:${k}" aria-label="Confezione ${k + 1}: ${LIVELLI[v]}. Tocca per cambiare">${vasetto(v, basso)}</button>`).join("");
    return `<div class="riga${!c.length ? " finita" : ""}">
      <div class="info"><button class="apri" data-apri="${p.id}"><div class="nome">${esc(p.nome)}</div><div class="sotto">${sotto.join("")}</div></button></div>
      <div class="vasi">${vasi}<button class="piu-conf" data-piuconf="${p.id}" aria-label="Aggiungi una confezione piena">+</button></div>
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

  async function salvaConf(p, nuove, opz = {}) {
    const prima = confDi(p), dopo = ordinaConf(nuove);
    const patch = Object.assign({ conf: dopo, modo: "conf", aggiornato: new Date().toISOString() }, opz.patch || {});
    try { await store.collection("prodotti").doc(p.id).update(patch); } catch (e) { errore(e); return false; }
    const tipo = opz.tipo || tipoCambio(prima, dopo, true);
    if (tipo) registra({ tipo, separato: !!opz.separato, prodId: p.id, nome: p.nome, da: prima, a: dopo, livello: true });
    return true;
  }
  /* tocco su un vasetto: piccola scelta dei 4 livelli */
  function sceltaLivello(id, i, poi) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    const c = confDi(p); if (i < 0 || i >= c.length) return;
    apriScheda(`<h3>${esc(p.nome)}</h3>
      <p class="muted small" style="margin:-6px 0 10px">${c.length > 1 ? `Confezione ${i + 1} di ${c.length} · ` : ""}quanto ne resta?</p>
      <div class="scelta-liv">${[3, 2, 1, 0].map(l => `<button type="button" data-l="${l}"${c[i] === l ? ' aria-pressed="true"' : ""}>${vasetto(l)}<span>${LIVELLI[l]}</span></button>`).join("")}</div>
      <div class="azioni"><button class="btn" id="slAnnulla">Annulla</button></div>`, (s, chiudi) => {
      $("#slAnnulla", s).onclick = chiudi;
      s.querySelectorAll("[data-l]").forEach(b => b.onclick = async () => {
        const l = Number(b.dataset.l), nuove = c.slice(); nuove[i] = l;
        chiudi();
        if (l === c[i]) return;
        const ok = await salvaConf(p, nuove);
        if (poi) poi();
        if (ok) toast(l === 0 ? (c.length > 1 ? `${p.nome}: una confezione finita` : `${p.nome}: finito`) : `${p.nome}: ${LIVELLI[l].toLowerCase()}`);
      });
    });
  }
  /* confezioni nella scheda: una riga per confezione con il suo livello; ✕ = finita */
  function editorConfezioni(box, iniziali, onCambio) {
    let conf = ordinaConf(iniziali);
    const disegna = () => {
      box.innerHTML = (conf.length ? conf.map((l, k) => `<div class="conf-riga">${vasetto(l)}<span class="conf-n">${k + 1}</span>
          <div class="scelta piccola" data-ci="${k}">${[3, 2, 1].map(v => `<button type="button" data-v="${v}"${l === v ? ' aria-pressed="true"' : ""}>${LIVELLI[v]}</button>`).join("")}<button type="button" data-v="0" aria-label="Finita: togli la confezione">✕</button></div></div>`).join("")
        : `<p class="muted small" style="margin:2px 4px 6px">Finito: nessuna confezione in casa.</p>`) +
        `<button type="button" class="btn" id="fAggConf" style="width:100%;margin-top:6px">+ Confezione piena</button>`;
      box.querySelectorAll("[data-ci] button").forEach(b => b.onclick = () => {
        const k = Number(b.parentElement.dataset.ci), v = Number(b.dataset.v);
        if (v === 0) conf.splice(k, 1); else conf[k] = v;
        conf = ordinaConf(conf); onCambio(conf); disegna();
      });
      $("#fAggConf", box).onclick = () => { conf = ordinaConf(conf.concat(3)); onCambio(conf); disegna(); };
    };
    disegna();
  }
  async function aggiungiConfezione(id) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    if (await salvaConf(p, confDi(p).concat(3), { patch: { inLista: false } })) toast(`${p.nome}: una confezione in più`);
  }

  /* ---------- GIRO DEL SABATO (v0.29.0) ----------
     Luogo per luogo (con "Salta"): si tocca solo quello che è cambiato (vasetti, +, porzioni dei fatti in casa), 🛒 mette in Spesa.
     Alla fine il riepilogo con i quasi finiti da mettere in Spesa con un tocco.
     Promemoria fisso ogni sabato (config "giro": attivo, ora): ce n'è sempre uno, il prossimo, tipo "giro". */
  let configGiro = null, caricatiProm = false, creandoGiro = false;
  const giroCfg = () => Object.assign({ attivo: true, ora: "09:30" }, configGiro || {});
  function prossimoSabato(ora) {
    const [h, m] = String(ora || "09:30").split(":").map(Number), d = new Date();
    d.setHours(h || 0, m || 0, 0, 0); d.setDate(d.getDate() + (6 - d.getDay() + 7) % 7);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 7);
    return d.getTime();
  }
  async function assicuraPromGiro() {
    if (!caricatiProm || !caricataConfig || creandoGiro) return;
    const c = giroCfg(), aperti = prom.filter(p => p.tipo === "giro" && !p.fatto);
    creandoGiro = true;
    try {
      if (!c.attivo) { for (const p of aperti) await store.collection("promemoria").doc(p.id).delete(); }
      else if (!aperti.length) {
        /* se il giro di quella settimana è già fatto (anche in anticipo), il promemoria va al sabato dopo */
        let ts = prossimoSabato(c.ora);
        const inizioSett = t => isoData(new Date(t - 3 * DAY_MS));   // un giro conta per il sabato se fatto nei 3 giorni prima (come in completaGiro)
        if ((c.ultimo && c.ultimo >= inizioSett(ts)) || prom.some(p => p.tipo === "giro" && p.ts === ts)) { const d = new Date(ts); d.setDate(d.getDate() + 7); ts = d.getTime(); }   // setDate tiene l'ora giusta anche al cambio dell'ora legale
        await salvaPromemoria({ tipo: "giro", cosa: "controlla la dispensa", ts });
      }
    } catch (e) { console.warn("promemoria giro", e); }
    creandoGiro = false;
  }
  function luoghiGiro() {
    return LUOGHI.filter(l => prodotti.some(p => p.luogo === l.id) || prep.some(x => x.luogo === l.id));
  }
  function avviaGiro() {
    const luoghi = luoghiGiro();
    if (!luoghi.length) return toast("La dispensa è vuota: caricala prima (⋯ Altro → Carica con Claude)");
    let passo = 0;
    const saltati = new Set();
    apriScheda(`<div id="giroCorpo"></div>`, (s, chiudi) => {
      const disegna = () => {
        if (!document.body.contains(s)) return;
        if (passo >= luoghi.length) return riepilogo();
        const l = luoghi[passo];
        const ps = prodotti.filter(p => p.luogo === l.id).sort((a, b) => (finito(a) ? 1 : 0) - (finito(b) ? 1 : 0) || (a.nome || "").localeCompare(b.nome || "", "it"));
        const xs = prep.filter(x => x.luogo === l.id).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
        const rigaP = p => {
          const c = confDi(p), basso = sottoScorta(p), inSp = basso || !!p.inLista;
          const vasi = c.length ? c.map((v, k) => `<button class="vaso-btn" data-gv="${p.id}:${k}" aria-label="Confezione ${k + 1}: ${LIVELLI[v]}">${vasetto(v, basso)}</button>`).join("") : `<span class="vaso-btn spento" aria-hidden="true">${vasetto(0)}</span>`;
          return `<div class="riga${!c.length ? " finita" : ""}"><div class="info"><div class="nome">${esc(p.nome)}</div><div class="sotto">${p.base ? `<span class="tag base">base</span>` : ""}<span>${esc(descrConf(c))}</span></div></div>
            <div class="vasi giro-vasi">${vasi}<button class="piu-conf" data-gp="${p.id}" aria-label="Aggiungi una confezione piena">+</button>
            <button class="spesa-btn${inSp ? " on" : ""}" data-gs="${p.id}" aria-pressed="${inSp}" aria-label="${inSp ? "In Spesa" : "Metti in Spesa"}"${basso ? " disabled" : ""}>🛒</button></div></div>`;
        };
        const rigaX = x => `<div class="riga"><div class="info"><div class="nome">${esc(x.nome)}</div><div class="sotto"><span class="tag casa">fatto in casa</span>${prepBassa(x) ? `<span class="tag warn">da rifare</span>` : ""}</div></div>
            <div class="contatore"><button data-gxm="${x.id}" aria-label="Meno">−</button><span class="val" style="min-width:52px">${fmtQta(x)}</span><button data-gxp="${x.id}" aria-label="Più">+</button></div></div>`;
        $("#giroCorpo", s).innerHTML = `
          <div class="giro-testa"><h3>🧺 ${esc(l.nome)}</h3><span class="small muted">${passo + 1} di ${luoghi.length}</span></div>
          <div class="giro-barra" aria-hidden="true"><i style="width:${Math.round(passo / luoghi.length * 100)}%"></i></div>
          <p class="muted small" style="margin:6px 2px 8px">Tocca solo quello che è cambiato: un vasetto per il livello, + per una confezione in più, 🛒 per metterlo in Spesa.</p>
          ${ps.length ? `<div class="lista">${ps.map(rigaP).join("")}</div>` : ""}
          ${xs.length ? `<p class="sotto-gruppo">Fatti in casa</p><div class="lista">${xs.map(rigaX).join("")}</div>` : ""}
          <div class="azioni giro-azioni">${passo ? `<button class="btn" id="gIndietro">‹ Indietro</button>` : `<button class="btn" id="gEsci">Esci</button>`}<button class="btn" id="gSalta">Salta</button><button class="btn primario" id="gAvanti">${passo === luoghi.length - 1 ? "Fine" : "Avanti →"}</button></div>`;
        s.querySelectorAll("[data-gv]").forEach(b => b.onclick = () => { const [id, i] = b.dataset.gv.split(":"); sceltaLivello(id, Number(i), disegna); });
        s.querySelectorAll("[data-gp]").forEach(b => b.onclick = async () => { await aggiungiConfezione(b.dataset.gp); disegna(); });
        s.querySelectorAll("[data-gs]").forEach(b => b.onclick = async () => { const p = prodotti.find(x => x.id === b.dataset.gs); if (!p || sottoScorta(p)) return; try { await store.collection("prodotti").doc(p.id).update({ inLista: !p.inLista }); p.inLista = !p.inLista; toast(p.inLista ? `${p.nome}: in Spesa` : `${p.nome}: tolto dalla Spesa`); } catch (e) { errore(e); } disegna(); });
        s.querySelectorAll("[data-gxm]").forEach(b => b.onclick = async () => { await cambiaPrep(b.dataset.gxm, -1); disegna(); });
        s.querySelectorAll("[data-gxp]").forEach(b => b.onclick = async () => { await cambiaPrep(b.dataset.gxp, +1); disegna(); });
        const vai = d => { passo += d; s.scrollTop = 0; disegna(); };
        if ($("#gEsci", s)) $("#gEsci", s).onclick = chiudi;
        if ($("#gIndietro", s)) $("#gIndietro", s).onclick = () => vai(-1);
        $("#gSalta", s).onclick = () => { saltati.add(l.id); vai(1); };
        $("#gAvanti", s).onclick = () => { saltati.delete(l.id); vai(1); };
      };
      const riepilogo = () => {
        completaGiro();
        const inSpesa = prodotti.filter(inSpesa_).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
        const rifare = prep.filter(prepBassa);
        const quasi = prodotti.filter(p => !inSpesa_(p) && (finito(p) || (confDi(p).length === 1 && confDi(p)[0] <= 1))).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
        $("#giroCorpo", s).innerHTML = `
          <div class="giro-testa"><h3>🧺 Giro fatto</h3>${saltati.size ? `<span class="small muted">saltati: ${[...saltati].map(id => esc(nomeLuogo(id))).join(", ")}</span>` : ""}</div>
          <div class="giro-barra" aria-hidden="true"><i style="width:100%"></i></div>
          <p class="sotto-gruppo">In Spesa (${inSpesa.length + rifare.length})</p>
          ${inSpesa.length || rifare.length ? `<div class="lista">${inSpesa.map(p => `<div class="riga"><div class="info"><div class="nome">${esc(p.nome)}</div><div class="sotto"><span>${esc(nomeLuogo(p.luogo))} · ${esc(descrConf(confDi(p)))}</span>${sottoScorta(p) ? `<span class="tag base">base</span>` : ""}</div></div>${sottoScorta(p) ? "" : `<button class="btn piccolo" data-gt="${p.id}">Togli</button>`}</div>`).join("")}${rifare.map(x => `<div class="riga"><div class="info"><div class="nome">${esc(x.nome)}</div><div class="sotto"><span class="tag casa">da rifare</span><span>ne restano ${fmtQta(x)}</span></div></div></div>`).join("")}</div>` : `<p class="muted small" style="margin:0 4px">Niente per ora.</p>`}
          ${quasi.length ? `<p class="sotto-gruppo">Quasi finiti o finiti, non in Spesa</p><div class="lista">${quasi.map(p => `<div class="riga"><div class="info"><div class="nome">${esc(p.nome)}</div><div class="sotto"><span>${esc(nomeLuogo(p.luogo))} · ${esc(descrConf(confDi(p)))}</span></div></div><button class="btn piccolo" data-gm="${p.id}">🛒 Metti</button></div>`).join("")}</div>` : ""}
          <div class="azioni"><button class="btn" id="gChiudi">Chiudi</button><button class="btn primario" id="gSpesa">Vai alla Spesa</button></div>`;
        const segna = async (id, v) => { const p = prodotti.find(x => x.id === id); if (!p) return; try { await store.collection("prodotti").doc(id).update({ inLista: v }); p.inLista = v; } catch (e) { errore(e); } riepilogo(); };
        s.querySelectorAll("[data-gm]").forEach(b => b.onclick = () => segna(b.dataset.gm, true));
        s.querySelectorAll("[data-gt]").forEach(b => b.onclick = () => segna(b.dataset.gt, false));
        $("#gChiudi", s).onclick = chiudi;
        $("#gSpesa", s).onclick = () => { chiudi(); vai("spesa"); };
      };
      disegna();
    });
  }
  const inSpesa_ = p => sottoScorta(p) || !!p.inLista;
  let giroCompletato = null;
  async function completaGiro() {
    if (giroCompletato === oggiISO()) return;
    giroCompletato = oggiISO();
    configGiro = Object.assign({}, configGiro, { ultimo: oggiISO() });
    try {
      await store.collection("config").doc("giro").update({ ultimo: oggiISO() });
      const entro = Date.now() + 3 * DAY_MS;
      for (const p of prom.filter(x => x.tipo === "giro" && !x.fatto && x.ts <= entro)) await store.collection("promemoria").doc(p.id).update({ fatto: true, fattoTs: Date.now() });
    } catch (e) { console.warn("giro", e); }
  }
  function formGiroPromemoria() {
    const c = giroCfg();
    let attivo = c.attivo;
    apriScheda(`<h3>Promemoria del giro</h3>
      <p class="muted small" style="margin:-6px 0 10px">Ogni sabato un promemoria che apre il giro della dispensa. Sul tuo telefono le notifiche non sempre arrivano: il calendario è più sicuro.</p>
      <div class="campo"><span>Promemoria</span><div class="scelta" id="gpAttivo"><button type="button" data-v="1">Ogni sabato</button><button type="button" data-v="0">Spento</button></div></div>
      <label class="campo"><span>Ora</span><input id="gpOra" type="time" value="${esc(c.ora)}"></label>
      <button class="btn" id="gpCal" style="width:100%">📅 Aggiungi al calendario, ogni sabato</button>
      <div class="azioni"><button class="btn" id="gpAnnulla">Annulla</button><button class="btn primario" id="gpOk">Salva</button></div>`, (s, chiudi) => {
      scelta($("#gpAttivo", s), attivo ? "1" : "0", v => { attivo = v === "1"; });
      $("#gpAnnulla", s).onclick = chiudi;
      $("#gpCal", s).onclick = () => aggiungiAlCalendario({ titolo: "🧺 Giro del sabato: controlla la dispensa", ts: prossimoSabato($("#gpOra", s).value || "09:30"), rrule: "FREQ=WEEKLY;BYDAY=SA" });
      $("#gpOk", s).onclick = async () => {
        const ora = $("#gpOra", s).value || "09:30";
        try {
          await store.collection("config").doc("giro").update({ attivo, ora });
          configGiro = Object.assign({}, configGiro, { attivo, ora });
          for (const p of prom.filter(x => x.tipo === "giro" && !x.fatto)) await store.collection("promemoria").doc(p.id).delete();   // si rifà con l'ora nuova
          await assicuraPromGiro();
          chiudi(); toast(attivo ? `Promemoria ogni sabato alle ${ora}` : "Promemoria spento");
        } catch (e) { errore(e); }
      };
    });
  }

  /* ---------- CARICO DELLA DISPENSA CON CLAUDE (v0.27.0) ----------
     Menu "⋯ Altro" in Dispensa → copia le istruzioni per Claude (foto degli scaffali o lista) → incolla la risposta #DISPENSA →
     anteprima per luogo: prodotti nuovi o da aggiornare (le confezioni della foto sostituiscono quelle segnate),
     basi scelte da Giada, alimento collegato da solo (catalogo, oppure Open Food Facts se c'è la marca). */
  function menuDispensa() {
    apriScheda(`<h3>Altro</h3>
      <div class="menu-voci">
        <button type="button" class="menu-voce" id="mdGiro"><b>🧺 Giro del sabato</b><span class="small muted">Luogo per luogo: tocchi solo quello che è cambiato, poi cosa va in Spesa</span></button>
        <button type="button" class="menu-voce" id="mdGiroProm"><b>⏰ Promemoria del giro</b><span class="small muted">${giroCfg().attivo ? `Ogni sabato alle ${esc(giroCfg().ora)}` : "Spento"}</span></button>
        <button type="button" class="menu-voce" id="mdCopia"><b>🤖 Carica con Claude</b><span class="small muted">Copia le istruzioni, poi incollale in una chat del Project con le foto degli scaffali o una lista</span></button>
        <button type="button" class="menu-voce" id="mdImporta"><b>📥 Importa dispensa</b><span class="small muted">Incolla la risposta di Claude (#DISPENSA) e controlla l'anteprima</span></button>
      </div>
      <div class="azioni"><button class="btn" id="mdChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#mdChiudi", s).onclick = chiudi;
      $("#mdGiro", s).onclick = () => { chiudi(); setTimeout(avviaGiro, 60); };
      $("#mdGiroProm", s).onclick = () => { chiudi(); setTimeout(formGiroPromemoria, 60); };
      $("#mdCopia", s).onclick = () => { chiudi(); copiaTestoClaude(testoDispensaPerClaude(), "Copiato: incollalo nella chat con Claude insieme alle foto o alla lista"); };
      $("#mdImporta", s).onclick = () => { chiudi(); setTimeout(importaDispensa, 60); };
    });
  }
  function testoDispensaPerClaude() {
    const gia = LUOGHI.map(l => [l.nome, prodotti.filter(p => p.luogo === l.id).map(p => p.nome).sort((x, y) => x.localeCompare(y, "it"))]).filter(([, l]) => l.length);
    return `APP PASTI · dispensa per Claude (${new Date().toLocaleDateString("it-IT")})

Ti mando le foto degli scaffali (oppure una lista scritta da me). Trascrivi i prodotti alimentari, una riga per prodotto, tra #DISPENSA e #FINE:

#DISPENSA
- Dispensa cucina | Passata di pomodoro | Mutti | 2 piene, 1 a metà | Condimenti
- Frigo | Yogurt greco 0% | Fage | 3 piene | Latticini
- Freezer | Piselli | | 1 quasi finita | Verdure
#FINE

Campi separati da "|":
1. luogo, uno di: ${LUOGHI.map(l => l.nome).join(", ")}
2. nome generico del prodotto, senza marca (es. "Ceci in scatola", "Pasta integrale")
3. marca, se si legge o se te la scrivo io; altrimenti lascia il campo vuoto
4. confezioni: quante e quanto sono piene (piene, a metà, quasi finite). Una confezione chiusa o di cui non si vede il contenuto è piena. Confezioni uguali dello stesso prodotto vanno in una riga sola (es. "3 piene").
5. categoria, una di: ${GRUPPI_ALIM.join(", ")}

Non inventare prodotti che non si vedono e non mettere le cose fatte in casa (sughi, muffin, legumi cotti in barattolo): quelle si segnano a parte nell'app.
Per un prodotto che ho già, usa lo stesso nome qui sotto, così lo aggiorno invece di crearne uno nuovo.
${gia.length ? `\nPRODOTTI GIÀ NELL'APP:\n${gia.map(([n, l]) => `${n}: ${l.join("; ")}`).join("\n")}` : "\nNell'app la dispensa è ancora vuota."}`;
  }
  /* "2 piene, 1 a metà, 1 quasi finita" → [3, 3, 2, 1] */
  function confDaTesto(t) {
    const x = normNome(t);
    if (/^(finit[oaie]|vuot[oaie]|0)$/.test(x)) return [];
    const out = [];
    const re = /(\d+)?\s*(piene|piena|pieni|pieno|nuov[aeio]|chius[aeio]|a meta|meta|quasi finit[aeio]|poc[ao]|poche|pochi)/g;
    let m, trovato = false;
    while ((m = re.exec(x))) {
      trovato = true;
      const n = Math.min(30, Number(m[1] || 1)), w = m[2];
      const l = /^(pien|nuov|chius)/.test(w) ? 3 : /meta/.test(w) ? 2 : 1;
      for (let i = 0; i < n; i++) out.push(l);
    }
    if (!trovato) { const n = x.match(/^(\d+)/); return n ? Array(Math.min(30, Number(n[1]))).fill(3) : null; }
    return ordinaConf(out);
  }
  const luogoDaTesto = t => { const x = normNome(t); if (!x) return null; const l = LUOGHI.find(l => normNome(l.nome) === x) || LUOGHI.find(l => normNome(l.nome).includes(x) || x.includes(normNome(l.nome))) || LUOGHI.find(l => normNome(l.nome).split(" ")[0] === x.split(" ")[0]); return l ? l.id : null; };
  const gruppoDaTesto = t => GRUPPI_ALIM.find(g => normNome(g) === normNome(t)) || null;
  function leggiDispensaClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`]/g, "");
    const blocchi = /#\s*DISPENSA/i.test(t) ? t.split(/#\s*DISPENSA/i).slice(1).map(b => b.split(/#\s*FINE/i)[0]) : [t];
    const out = [];
    blocchi.forEach(b => b.split("\n").forEach(riga => {
      const r = riga.trim();
      if (!/^[-•–]\s*/.test(r) || !r.includes("|")) return;
      const campi = r.replace(/^[-•–]\s*/, "").split("|").map(x => x.trim());
      let luogo = luogoDaTesto(campi[0]), i0 = 1;
      if (!luogo) { luogo = "dispensa"; i0 = 0; }   // manca il luogo: il primo campo è il nome
      const nome = campi[i0]; if (!nome) return;
      const o = { luogo, nome, marca: "", conf: null, categoria: null };
      campi.slice(i0 + 1).forEach(c => {
        if (!c) return;
        const cat = gruppoDaTesto(c); if (cat && !o.categoria) { o.categoria = cat; return; }
        const k = confDaTesto(c); if (k && o.conf === null) { o.conf = k; return; }
        if (!o.marca) o.marca = c;
      });
      if (o.conf === null) o.conf = [3];
      /* stessa riga ripetuta (stesso nome e luogo): le confezioni si sommano */
      const gia = out.find(x => normNome(x.nome) === normNome(o.nome) && x.luogo === o.luogo && normNome(x.marca) === normNome(o.marca));
      if (gia) gia.conf = ordinaConf(gia.conf.concat(o.conf)); else out.push(o);
    }));
    return out;
  }
  function importaDispensa() {
    apriScheda(`<h3>Importa dispensa</h3>
      <p class="muted small" style="margin:-6px 0 8px">1. "Copia istruzioni per Claude" e incollale in una chat del Project con le foto degli scaffali o una lista. 2. Incolla qui la risposta.</p>
      <textarea id="idTesto" rows="10" placeholder="#DISPENSA&#10;- Frigo | Yogurt greco | Fage | 2 piene | Latticini&#10;#FINE"></textarea>
      <p class="muted small" id="idMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="idCopia">Copia istruzioni per Claude</button><button class="btn primario" id="idLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#idCopia", s).onclick = () => copiaTestoClaude(testoDispensaPerClaude(), "Copiato: incollalo nella chat con Claude insieme alle foto o alla lista");
      $("#idLeggi", s).onclick = () => {
        const lette = leggiDispensaClaude($("#idTesto", s).value);
        if (!lette.length) { $("#idMsg", s).textContent = "Non trovo prodotti: servono righe che iniziano con “-”, con i campi separati da “|”."; return; }
        chiudi(); setTimeout(() => anteprimaDispensa(lette), 60);
      };
    });
  }
  function abbinaAlimentoNome(nome) {
    const esatto = alimenti.find(a => normNome(a.nome) === normNome(nome));
    if (esatto) return { alimId: esatto.id, modo: "auto" };
    const cand = alimenti.map(a => [a, punteggioAlimento(a, nome)]).filter(([, k]) => k >= 20).sort((x, y) => y[1] - x[1])[0];
    return cand ? { alimId: cand[0].id, modo: "proposto" } : null;
  }
  function anteprimaDispensa(lette) {
    const righe = lette.map(o => {
      const es = prodotti.find(p => normNome(p.nome) === normNome(o.nome) && (!o.marca || !p.marca || normNome(p.marca) === normNome(o.marca)));
      const ab = es && es.alimentoId ? { alimId: es.alimentoId, modo: "auto" } : abbinaAlimentoNome(o.nome);
      return Object.assign({}, o, { es: es || null, base: es ? !!es.base : false, alimId: ab ? ab.alimId : null, modoAl: ab ? ab.modo : null, off: null, cercaOff: !ab && !!o.marca, via: false });
    });
    apriScheda(`<h3>${righe.length} ${righe.length === 1 ? "prodotto" : "prodotti"}</h3>
      <p class="muted small" style="margin:-6px 0 8px">Spunta le <b>basi</b> (quelle che non devono mai mancare). Per i prodotti che hai già, le confezioni lette qui prendono il posto di quelle segnate. Verde = valori collegati, giallo = da controllare, rosa = senza valori (si possono collegare dopo).</p>
      <p class="small" id="adOff" style="margin:0 4px 8px"></p>
      <div id="adLista"></div>
      <div class="azioni"><button class="btn" id="adAnnulla">Annulla</button><button class="btn primario" id="adOk">Importa</button></div>`, (s, chiudi) => {
      const disegna = () => {
        const attive = righe.filter(r => !r.via);
        $("#adOk", s).textContent = `Importa ${attive.length}`;
        $("#adLista", s).innerHTML = LUOGHI.map(l => [l, righe.map((r, i) => [r, i]).filter(([r]) => r.luogo === l.id)]).filter(([, l]) => l.length).map(([l, rr]) =>
          `<p class="sotto-gruppo">${esc(l.nome)}</p>` + rr.map(([r, i]) => {
            const al = r.alimId && alimenti.find(a => a.id === r.alimId);
            const stato = r.via ? "" : al ? (r.modoAl === "proposto" ? "forse" : "ok") : r.off ? (r.offForse ? "forse" : "ok") : "nuovo";
            const valori = al ? `→ ${esc(al.nome)}` : r.off ? `→ Open Food Facts: ${esc(r.off.nome)}${r.off.kcal != null ? ` · ${r.off.kcal} kcal` : ""}` : r.cercaOff ? "cerco su Open Food Facts…" : r.marca && !r.es ? "senza valori (non trovato su Open Food Facts)" : "senza valori";
            const prima = r.es ? `<span class="tag">aggiorna</span> <span class="muted">era ${esc(descrConf(confDi(r.es)))}</span>` : `<span class="tag casa">nuovo</span>`;
            return `<div class="ab-riga ${stato}${r.via ? " spento" : ""}">
              <div class="ab-testo"><b>${esc(r.nome)}</b>${r.marca ? ` <span class="small muted">${esc(r.marca)}</span>` : ""}
                <div class="small ad-conf">${r.conf.length ? r.conf.map(v => vasetto(v)).join("") : vasetto(0)} ${esc(descrConf(r.conf))}${r.categoria ? ` · ${esc(r.categoria)}` : ""}</div>
                <div class="small">${prima}</div>
                <div class="small">${valori}</div>
                <label class="spunta piccola"><input type="checkbox" data-adbase="${i}" ${r.base ? "checked" : ""} ${r.via ? "disabled" : ""}> Base</label></div>
              <div class="ab-azioni">${r.via ? `<button type="button" class="btn piccolo" data-adrim="${i}">Rimetti</button>` : `<button type="button" class="btn piccolo" data-admod="${i}">Modifica</button><button type="button" class="btn piccolo" data-adval="${i}">Valori</button><button type="button" class="btn piccolo" data-advia="${i}" aria-label="Togli dall'import">✕</button>`}</div></div>`;
          }).join("")).join("");
        s.querySelectorAll("[data-adbase]").forEach(c => c.onchange = () => { righe[Number(c.dataset.adbase)].base = c.checked; });
        s.querySelectorAll("[data-advia]").forEach(b => b.onclick = () => { righe[Number(b.dataset.advia)].via = true; disegna(); });
        s.querySelectorAll("[data-adrim]").forEach(b => b.onclick = () => { righe[Number(b.dataset.adrim)].via = false; disegna(); });
        s.querySelectorAll("[data-admod]").forEach(b => b.onclick = () => modificaRigaDispensa(righe[Number(b.dataset.admod)], disegna));
        s.querySelectorAll("[data-adval]").forEach(b => b.onclick = () => {
          const r = righe[Number(b.dataset.adval)];
          scegliAlimento(r.nome, al => { if (al) { r.alimId = al.id; r.modoAl = "auto"; r.off = null; r.cercaOff = false; } disegna(); });
        });
      };
      disegna();
      /* Open Food Facts per i prodotti con la marca e senza alimento nel catalogo, uno alla volta */
      (async () => {
        const daCercare = righe.filter(r => r.cercaOff);
        for (let k = 0; k < daCercare.length; k++) {
          const r = daCercare[k];
          if (!document.body.contains(s)) return;
          $("#adOff", s).textContent = `Cerco su Open Food Facts… ${k + 1} di ${daCercare.length}`;
          try {
            const trovati = await window.APValori.cercaOFFNome(`${r.nome} ${r.marca}`);
            /* vale solo se il nome ha almeno una parola in comune; con la marca uguale è verde, altrimenti giallo */
            const m = normNome(r.marca), parole = normNome(r.nome).split(" ").filter(w => w.length > 2 && !PAROLE_VUOTE.includes(w));
            const simile = x => { const n = normNome(x.nome).split(" "); return parole.some(w => n.some(y => y.startsWith(w.slice(0, 5)) || w.startsWith(y.slice(0, 5)) && y.length > 3)); };
            const marcaOk = x => m && (normNome(x.marca).includes(m) || m.includes(normNome(x.marca)) && normNome(x.marca));
            const buoni = trovati.filter(x => x.completo && simile(x));
            r.off = buoni.find(marcaOk) || buoni[0] || null;
            r.offForse = !!r.off && !marcaOk(r.off);
          } catch (e) { r.off = null; }
          if (!r.cercaOff) continue;   // nel frattempo è stato scelto a mano
          r.cercaOff = false;
          if (document.body.contains(s)) disegna();
        }
        if (document.body.contains(s)) $("#adOff", s).textContent = daCercare.length ? "Ricerca su Open Food Facts finita: controlla i valori trovati (giallo/verde) prima di importare." : "";
      })();
      $("#adAnnulla", s).onclick = chiudi;
      $("#adOk", s).onclick = async () => {
        const attive = righe.filter(r => !r.via);
        if (!attive.length) return toast("Nessun prodotto da importare");
        const btn = $("#adOk", s); btn.disabled = true; btn.textContent = "Importo…";
        try {
          for (const r of attive) {
            let alimId = r.alimId;
            if (!alimId && r.off) {   // valori da Open Food Facts → alimento nuovo nel catalogo
              const ora = new Date().toISOString();
              const ref = await store.collection("alimenti").add({ nome: r.off.nome || r.nome, kcal: r.off.kcal, p: r.off.p, c: r.off.c, g: r.off.g, gruppo: r.categoria || "Altro", stato: "pronto", occhio: null, codice: r.off.codice || "", fonte: "off", origine: "mio", note: "Valori da Open Food Facts" + (r.off.quantita ? ` · confezione ${r.off.quantita}` : ""), creato: ora, aggiornato: ora });
              alimId = ref && ref.id;
            }
            const peso = r.off ? pesoDaQuantita(r.off.quantita) : null;
            const ora = new Date().toISOString();
            if (r.es) {
              const p = r.es, prima = confDi(p);
              const patch = { conf: ordinaConf(r.conf), modo: "conf", luogo: r.luogo, base: !!r.base, aggiornato: ora };
              if (r.marca) patch.marca = r.marca;
              if (r.categoria && !p.categoria) patch.categoria = r.categoria;
              if (alimId && !p.alimentoId) patch.alimentoId = alimId;
              if (peso && !p.pesoConf) patch.pesoConf = peso;
              if (patch.conf.length) patch.inLista = false;
              await store.collection("prodotti").doc(p.id).update(patch);
              const tipo = tipoCambio(prima, patch.conf, true);
              if (tipo) registra({ tipo, separato: true, prodId: p.id, nome: p.nome, da: prima, a: patch.conf, livello: true });
            } else {
              const dati = { nome: r.nome, marca: r.marca || null, luogo: r.luogo, modo: "conf", conf: ordinaConf(r.conf), base: !!r.base, categoria: r.categoria || null, alimentoId: alimId || null, pesoConf: peso || null, scadenza: null, orto: false, note: "", creato: ora, aggiornato: ora };
              const ref = await store.collection("prodotti").add(dati);
              registra({ tipo: "nuovo", separato: true, prodId: ref && ref.id, nome: r.nome, a: dati.conf, livello: true });
            }
          }
          chiudi();
          const nn = attive.filter(r => !r.es).length, na = attive.length - nn;
          toast([nn ? `${nn} ${nn === 1 ? "nuovo" : "nuovi"}` : "", na ? `${na} ${na === 1 ? "aggiornato" : "aggiornati"}` : ""].filter(Boolean).join(" · "));
        } catch (e) { btn.disabled = false; btn.textContent = `Importa ${attive.length}`; errore(e); }
      };
    });
  }
  function modificaRigaDispensa(r, poi) {
    let conf = r.conf.slice(), luogo = r.luogo;
    apriScheda(`<h3>Modifica</h3>
      <label class="campo"><span>Nome</span><input id="mrNome" value="${esc(r.nome)}" autocomplete="off"></label>
      <label class="campo"><span>Marca</span><input id="mrMarca" value="${esc(r.marca || "")}" autocomplete="off"></label>
      <div class="campo"><span>Confezioni</span><div id="mrConf"></div></div>
      <div class="campo"><span>Dove sta</span><div class="scelta" id="mrLuogo">${LUOGHI.map(l => `<button type="button" data-v="${l.id}">${esc(l.nome)}</button>`).join("")}</div></div>
      <label class="campo"><span>Categoria</span><select id="mrCat"><option value="">—</option>${GRUPPI_ALIM.map(g => `<option value="${g}"${r.categoria === g ? " selected" : ""}>${g}</option>`).join("")}</select></label>
      <div class="azioni"><button class="btn" id="mrAnnulla">Annulla</button><button class="btn primario" id="mrOk">Fatto</button></div>`, (s, chiudi) => {
      editorConfezioni($("#mrConf", s), conf, c => { conf = c; });
      scelta($("#mrLuogo", s), luogo, v => { luogo = v; });
      $("#mrAnnulla", s).onclick = chiudi;
      $("#mrOk", s).onclick = () => {
        const nome = $("#mrNome", s).value.trim(); if (!nome) return toast("Scrivi il nome");
        const cambioNome = normNome(nome) !== normNome(r.nome), marca = $("#mrMarca", s).value.trim();
        Object.assign(r, { nome, marca, conf, luogo, categoria: $("#mrCat", s).value || null });
        if (cambioNome) {   // nome diverso: ricontrollo se c'è già e quale alimento collegare
          r.es = prodotti.find(p => normNome(p.nome) === normNome(nome)) || null;
          if (r.es) r.base = !!r.es.base;
          const ab = abbinaAlimentoNome(nome); r.alimId = ab ? ab.alimId : null; r.modoAl = ab ? ab.modo : null; r.off = null;
        }
        chiudi(); poi();
      };
    });
  }

  /* "400 g", "1 kg", "2 x 125 g", "750 ml" → grammi (ml contati come g) */
  function pesoDaQuantita(t) {
    t = String(t || "").toLowerCase().replace(",", ".");
    const u = { kg: 1000, g: 1, gr: 1, l: 1000, lt: 1000, cl: 10, ml: 1 };
    let m = t.match(/(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(kg|gr|g|lt|l|cl|ml)\b/);
    if (m) return Math.round(Number(m[1]) * Number(m[2]) * u[m[3]]);
    m = t.match(/(\d+(?:\.\d+)?)\s*(kg|gr|g|lt|l|cl|ml)\b/);
    return m ? Math.round(Number(m[1]) * u[m[2]]) : null;
  }
  function pesoConfAlimento(al, extra) {
    const da = (extra && extra.quantita) || ((String((al && al.note) || "").match(/confezione\s+(.+)$/i) || [])[1]);
    const g = pesoDaQuantita(da);
    return g && g > 0 ? g : null;
  }

  function formProdotto(p) {
    const nuovo = !p;
    const d = Object.assign({ nome: "", luogo: filtroLuogo !== "tutti" && LUOGHI.some(l => l.id === filtroLuogo) ? filtroLuogo : "dispensa", scadenza: "", orto: false, base: false, note: "" }, p || {});
    let conf = nuovo ? [3] : confDi(p);
    apriScheda(`
      <h3>${nuovo ? "Nuovo prodotto" : "Modifica prodotto"}</h3>
      ${nuovo ? "" : storicoElementoHtml(p.id, false)}
      <label class="campo"><span>Nome</span><input id="fNome" value="${esc(d.nome)}" placeholder="es. Ceci in scatola" autocomplete="off"></label>
      <label class="campo"><span>Marca (facoltativa)</span><input id="fMarca" value="${esc(d.marca || "")}" placeholder="es. Mutti" autocomplete="off"></label>
      <div class="campo"><span>Valori nutrizionali</span><div id="fValori"></div></div>
      <div class="campo"><span>Confezioni</span><div id="fConf"></div></div>
      <label class="spunta"><input type="checkbox" id="fBase" ${d.base ? "checked" : ""}> Base da avere sempre in casa</label>
      <p class="muted small" style="margin:-4px 4px 10px">Una base va da sola in Spesa quando resta l'ultima confezione ed è a metà. Gli altri prodotti non mandano avvisi.</p>
      <div class="campo"><span>Dove sta</span><div class="scelta" id="fLuogo">${LUOGHI.map(l => `<button type="button" data-v="${l.id}">${esc(l.nome)}</button>`).join("")}</div></div>
      <label class="campo"><span>Categoria</span><select id="fCat"><option value="">Automatica${(() => { const al = d.alimentoId && alimenti.find(a => a.id === d.alimentoId); return al ? ` (dall'alimento: ${esc(GRUPPI_ALIM.includes(al.gruppo) ? al.gruppo : "Altro")})` : " (Altro, finché non colleghi un alimento)"; })()}</option>${GRUPPI_ALIM.map(g => `<option value="${g}"${d.categoria === g ? " selected" : ""}>${g}</option>`).join("")}</select></label>
      <label class="campo"><span>Peso di una confezione in g (facoltativo, per i consumi)</span><input id="fPesoConf" type="number" inputmode="decimal" min="0" value="${esc(d.pesoConf ?? "")}" placeholder="es. 500"></label>
      <label class="campo"><span>Scadenza (facoltativa)</span><input id="fScad" type="date" value="${esc(d.scadenza || "")}"></label>
      <label class="spunta"><input type="checkbox" id="fOrto" ${d.orto ? "checked" : ""}> Dall'orto (portato dai genitori)</label>
      <label class="campo"><span>Note</span><textarea id="fNote" rows="2">${esc(d.note)}</textarea></label>
      ${nuovo ? "" : `<button class="btn" id="fLista" style="width:100%;margin-top:4px">${sottoScorta(d) ? "È già nella spesa (base quasi finita)" : d.inLista ? "Togli dalla lista della spesa" : "Aggiungi alla lista della spesa"}</button>`}
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="fAnnulla">Annulla</button>` : `<button class="btn pericolo" id="fElimina">Elimina</button>`}
        <button class="btn primario" id="fSalva">Salva</button>
      </div>`, (s, chiudi) => {
      let luogo = d.luogo;
      let alimentoId = d.alimentoId || null;
      /* collegando un alimento si compilano i campi ancora vuoti: nome, categoria, peso della confezione */
      const collega = (al, extra) => {
        alimentoId = al ? al.id : null;
        if (al) {
          const n = $("#fNome", s); if (!n.value.trim()) n.value = al.nome || "";
          const c = $("#fCat", s); if (!c.value && GRUPPI_ALIM.includes(al.gruppo)) c.value = al.gruppo;
          const pc = $("#fPesoConf", s), g = pesoConfAlimento(al, extra); if (!pc.value.trim() && g) pc.value = g;
        }
        disegnaValori();
      };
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
        if (b("#vTogli")) b("#vTogli").onclick = () => { alimentoId = null; disegnaValori(); };
      };
      disegnaValori();
      editorConfezioni($("#fConf", s), conf, c => { conf = c; });
      scelta($("#fLuogo", s), luogo, v => luogo = v);
      if (nuovo) setTimeout(() => $("#fNome", s).focus(), 50);

      $("#fSalva", s).onclick = async () => {
        const nome = $("#fNome", s).value.trim();
        if (!nome) { $("#fNome", s).focus(); toast("Scrivi il nome del prodotto"); return; }
        const pc = Number(String($("#fPesoConf", s).value).replace(",", "."));
        const dati = {
          nome, marca: $("#fMarca", s).value.trim() || null, luogo, modo: "conf", conf: ordinaConf(conf),
          scadenza: $("#fScad", s).value || null,
          orto: $("#fOrto", s).checked,
          base: $("#fBase", s).checked,
          note: $("#fNote", s).value.trim(),
          alimentoId: alimentoId || null,
          categoria: $("#fCat", s).value || null,
          pesoConf: pc > 0 ? pc : null,
          aggiornato: new Date().toISOString()
        };
        try {
          if (nuovo) {
            const ref = await store.collection("prodotti").add(Object.assign({ creato: dati.aggiornato }, dati));
            registra({ tipo: "nuovo", separato: true, prodId: ref.id, nome, a: dati.conf, livello: true });
          } else {
            await store.collection("prodotti").doc(p.id).set(Object.assign({}, stripId(p), dati));
            const prima = confDi(p), tipo = tipoCambio(prima, dati.conf, true);
            if (tipo) registra({ tipo, separato: true, prodId: p.id, nome, da: prima, a: dati.conf, livello: true });
          }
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
        try { await store.collection("prodotti").doc(p.id).delete(); chiudi(); registra({ tipo: "eliminato", separato: true, prodId: p.id, nome: p.nome }); } catch (e) { errore(e); }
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
          nome: r[0], kcal: r[1], p: r[2], c: r[3], g: r[4], gruppo: r[5], stato: r[6], occhio: r[7], note: r[8] || "", origine: "base", creato: ora, pesoPezzo: /^uov[ao]\b/i.test(r[0]) ? 50 : null })));
      }
      toast(`Caricati ${nuovi.length} ingredienti`);
    } catch (e) { errore(e); if (btn) { btn.disabled = false; btn.textContent = "Riprova"; } }
  }

  function renderAlimenti(el, testo = "") {
    if (!alimenti.length) {
      const n = (window.AP_ALIMENTI_BASE || []).length;
      el.innerHTML = `<div class="vuoto"><b>Nessun alimento</b>Qui ci sono i valori nutrizionali per 100 g degli ingredienti che usate: serviranno per calcolare i macro di ricette e giornate.<br><br>
        <button class="btn primario" id="caricaAlim">Carica i ${n} ingredienti di partenza</button><br><br><span class="small">Oppure premi + per aggiungerne uno tuo.</span></div>`;
      $("#caricaAlim", el).onclick = caricaAlimentiBase;
      return;
    }
    const q = testo.trim().toLowerCase();
    const lista = alimenti.filter(a => !q || (a.nome || "").toLowerCase().includes(q) || (a.note || "").toLowerCase().includes(q))
      .sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    if (!lista.length && !preparazioniRic().some(r => (r.nome || "").toLowerCase().includes(q))) { el.innerHTML = `<div class="vuoto">Nessun alimento trovato.<br><br><button class="btn" id="nuovoDaCerca">Aggiungi “${esc(testo.trim())}”</button></div>`; $("#nuovoDaCerca", el).onclick = () => formAlimento(null, testo.trim()); return; }
    const gruppoDi = a => GRUPPI_ALIM.includes(a.gruppo) ? a.gruppo : "Altro";
    const fatti = preparazioniRic().map(r => alimentoDaRicetta(r)).filter(a => !q || a.nome.toLowerCase().includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, "it"));
    const cercando = !!q;
    const info = n => `<span class="sez-info"><span class="n">${n}</span></span>`;
    el.innerHTML = `<p class="muted small" style="margin:0 6px 4px">Valori per 100 g (crudo, se non è scritto “cotto”) · carboidrati senza fibre</p>
      <div class="apri-chiudi"><button type="button" class="link" id="sezApri">Apri tutto</button> · <button type="button" class="link" id="sezChiudi">Chiudi tutto</button></div>` +
      (fatti.length ? sezioneHtml("alim:Fatti in casa", "Fatti in casa", `<p class="muted small" style="margin:0 6px 6px">Valori calcolati dalle ricette di tipo “Preparazione”: per cambiarli modifica la ricetta.</p><div class="lista">${fatti.map(rigaAlimento).join("")}</div>`, sezioneAperta("alim:Fatti in casa", false, cercando), info(fatti.length)) : "") +
      GRUPPI_ALIM.map(gr => [gr, lista.filter(a => gruppoDi(a) === gr)]).filter(([, as]) => as.length).map(([gr, as]) =>
        sezioneHtml("alim:" + gr, esc(gr), `<div class="lista">${as.map(rigaAlimento).join("")}</div>`, sezioneAperta("alim:" + gr, false, cercando), info(as.length))).join("");
    collegaSezioni(el, cercando);
    $("#sezApri", el).onclick = () => apriChiudiTutto(el, true);
    $("#sezChiudi", el).onclick = () => apriChiudiTutto(el, false);
    el.querySelectorAll("[data-alim]").forEach(b => b.onclick = () => {
      const id = b.dataset.alim;
      if (id.startsWith("ric:")) vediRicetta(ricette.find(r => r.id === id.slice(4)));
      else formAlimento(alimenti.find(a => a.id === id));
    });
  }

  function rigaAlimento(a) {
    if (a.prep) {
      const v = a.perPezzo || a;
      return `<div class="riga"><div class="info"><button class="apri" data-alim="${a.id}"><div class="nome">${esc(a.nome)}</div>
        <div class="sotto macro-riga">${a.daDispensa ? `<span class="tag">in casa: ${esc(a.qtaTesto)}</span>` : ""}<span class="tag casa">${a.perPezzo ? "a pezzo" : "100 g"}</span><span><b>${fmtN(v.kcal == null ? null : Math.round(v.kcal))}</b> kcal</span><span>P ${fmtN(v.p)}</span><span>C ${fmtN(v.c)}</span><span>G ${fmtN(v.g)}</span></div></button></div></div>`;
    }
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
    if (pf.gruppo && !a) d.gruppo = pf.gruppo;
    if (pf.codice) d.codice = pf.codice;
    if (pf.fonte === "off" && !d.note) d.note = "Valori da Open Food Facts" + (pf.quantita ? ` · confezione ${pf.quantita}` : "");
    if (pf.fonte === "off" || pf.fonte === "nontrovato") d.stato = a ? d.stato : "—";
    const v = x => x == null ? "" : String(x).replace(".", ",");
    apriScheda(`
      <h3>${nuovo ? "Nuovo alimento" : "Modifica alimento"}</h3>
      ${(() => { const sp = !nuovo && saporeDiAlimento(a); return sp ? `<button type="button" class="btn" id="aAbb" style="width:100%;margin:-4px 0 10px">Abbinamenti di ${esc(sp.nome)} (${Object.keys(sp.abb || {}).length})</button>` : ""; })()}
      <label class="campo"><span>Nome</span><input id="aNome" value="${esc(d.nome)}" placeholder="es. Yogurt alla frutta Lidl" autocomplete="off"></label>
      <label class="campo"><span>Gruppo</span><select id="aGruppo">${GRUPPI_ALIM.map(g => `<option${g === d.gruppo ? " selected" : ""}>${esc(g)}</option>`).join("")}</select></label>
      <div class="campo"><span>I valori sono riferiti all'alimento</span><div class="scelta" id="aStato"><button type="button" data-v="crudo">Crudo</button><button type="button" data-v="cotto">Cotto</button><button type="button" data-v="—">Pronto</button></div></div>
      <p class="muted small" style="margin:4px 2px 8px">Valori per 100 g, come nella tabella dell'etichetta. Carboidrati: quelli totali, senza le fibre.</p>
      <div class="azioni-valori">
        <button type="button" class="btn primario" id="aProponi">🔎 Proponi valori</button>
        <button type="button" class="btn" id="aScan">📷 Codice a barre</button>
        <label class="btn" id="aFotoBtn">🖼 Foto tabella<input type="file" id="aFoto" accept="image/*" capture="environment" hidden></label>
      </div>
      <p class="fonte-valori" id="aFonte"${pf.fonte ? "" : " hidden"}>${pf.fonte === "off" ? (pf.completo === false ? "Trovato su Open Food Facts, ma mancano alcuni valori: completali dall'etichetta." : "Trovato su Open Food Facts: controlla che i numeri corrispondano all'etichetta.") : pf.fonte === "nontrovato" ? "Non l'ho trovato su Open Food Facts: fai una foto della tabella o scrivi i valori." : pf.fonte === "claude" ? "Valori proposti da Claude (indicativi): controllali o correggili con l'etichetta." : ""}</p>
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
      <label class="campo"><span>Peso di un pezzo in g (facoltativo: così lo puoi usare a pezzi)</span><input id="aPezzo" inputmode="decimal" value="${esc(v(d.pesoPezzo))}" placeholder="es. 50 per 1 uovo, 125 per un vasetto"></label>
      <label class="campo"><span>Note</span><textarea id="aNote" rows="2">${esc(d.note)}</textarea></label>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="aAnnulla">Annulla</button>` : `<button class="btn pericolo" id="aElimina">Elimina</button>`}
        <button class="btn primario" id="aSalva">Salva</button>
      </div>`, (s, chiudi) => {
      if ($("#aAbb", s)) $("#aAbb", s).onclick = () => { const sp = saporeDiAlimento(a); if (sp) vediSapore(sp.id); };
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
      $("#aProponi", s).onclick = () => proponiValori($("#aNome", s).value.trim(), v => {
        riempi(v, false);
        if (nuovo && v.gruppo) $("#aGruppo", s).value = v.gruppo;
        if (nuovo && v.stato) { stato = v.stato; scelta($("#aStato", s), stato, x => stato = x); }
        if (v.occhio != null && !$("#aOcchio", s).value.trim()) $("#aOcchio", s).value = v.occhio;
        if (v.codice && !codice) { codice = v.codice; const ec = $("#aCodice", s); ec.hidden = false; ec.textContent = "Codice a barre: " + v.codice; }
        if (v.note && !$("#aNote", s).value.trim()) $("#aNote", s).value = v.note;
        fonte(v.fonte === "off" ? `Valori di “${v.nome}” da Open Food Facts: controlla che corrispondano al tuo prodotto.` : `Valori indicativi di “${v.nome}” dalla banca dati generica: correggili se hai l'etichetta.`);
      });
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
        let kcal = numero($("#aK", s).value), occhio = numero($("#aOcchio", s).value), pesoPezzo = numero($("#aPezzo", s).value);
        if ([p, c, g, kcal, occhio, pesoPezzo].some(x => Number.isNaN(x) || (x != null && x < 0))) { toast("Controlla i numeri: solo cifre, con la virgola"); return; }
        if (p == null && c == null && g == null) { toast("Scrivi almeno proteine, carboidrati e grassi"); return; }
        if ((p || 0) + (c || 0) + (g || 0) > 100) { toast("Proteine + carboidrati + grassi non possono superare 100 g"); return; }
        if (kcal == null) kcal = kcalDaMacro(p, c, g);
        const dati = { nome, gruppo: $("#aGruppo", s).value, stato, kcal, p: p || 0, c: c || 0, g: g || 0, occhio, pesoPezzo: pesoPezzo || null, note: $("#aNote", s).value.trim(), codice: codice || "", aggiornato: new Date().toISOString() };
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
        const frase = $("#sCerca", s).value.trim().toLowerCase();
        const punti = a => {
          const n = (a.nome || "").toLowerCase(), k = parole.filter(w => n.includes(w)).length;
          if (!k) return 0;
          return k * 10 + (n === frase ? 50 : 0) + (parole[0] && n.startsWith(parole[0]) ? 20 : 0) + (parole.some(w => n.split(/[^a-zàèéìòù]+/).includes(w)) ? 5 : 0);
        };
        let lista = alimentiPiuPrep().map(a => [a, punti(a) + (a.prep && parole.length && punti(a) ? 3 : 0)]).filter(([, k]) => !parole.length || k > 0)
          .sort((x, y) => y[1] - x[1] || (x[0].nome || "").localeCompare(y[0].nome || "", "it")).slice(0, 40).map(([a]) => a);
        $("#sLista", s).innerHTML = lista.length ? lista.map(rigaAlimento).join("") : `<div class="vuoto" style="padding:1rem">Nessun alimento trovato.</div>`;
        s.querySelectorAll("[data-alim]").forEach(b => b.onclick = () => { const a = trovaAlimento(b.dataset.alim); chiudi(); onScelta(a); });
      };
      $("#sCerca", s).oninput = disegna; disegna();
      $("#sAnnulla", s).onclick = chiudi;
      $("#sNuovo", s).onclick = () => { const n = $("#sCerca", s).value.trim(); chiudi(); formAlimento(null, { nome: n, onSalvato: onScelta }); };
    });
  }

  /* Proponi valori: banca dati generica (dentro l'app) + prodotti di marca su Open Food Facts */
  function proponiValori(nomeIniziale, onScelta) {
    const generici = () => (window.AP_ALIMENTI_BASE || []).concat(window.AP_BANCA_DATI || [])
      .map(r => ({ nome: r[0], kcal: r[1], p: r[2], c: r[3], g: r[4], gruppo: r[5], stato: r[6], occhio: r[7], note: r[8] || "", fonte: "banca" }));
    let offRis = null, offStato = "";
    apriScheda(`<h3>Proponi valori</h3>
      <p class="muted small" style="margin:-6px 0 8px">Valori per 100 g. Scegli quello che corrisponde meglio: potrai correggerlo prima di salvare.</p>
      <input class="cerca" id="pvCerca" type="search" placeholder="es. finocchio, quinoa, sgombro…" value="${esc(nomeIniziale || "")}" autocomplete="off" style="background:#F1EBDF">
      <h2 class="gruppo">Alimenti generici</h2><div id="pvGen"></div>
      <h2 class="gruppo">Prodotti di marca</h2><div id="pvOff"></div>
      <div class="azioni"><button class="btn" id="pvAnnulla">Annulla</button></div>`, (s, chiudi) => {
      const riga = (v, i, tipo) => `<div class="riga"><div class="info"><button class="apri" data-${tipo}="${i}"><div class="nome" style="white-space:normal">${esc(v.nome)}${v.stato === "cotto" ? ` <span class="tag">cotto</span>` : ""}</div>
        <div class="sotto macro-riga"><span><b>${fmtN(v.kcal)}</b> kcal</span><span>P ${fmtN(v.p)}</span><span>C ${fmtN(v.c)}</span><span>G ${fmtN(v.g)}</span>${v.quantita ? `<span>${esc(v.quantita)}</span>` : ""}</div></button></div></div>`;
      let gen = [];
      const disegnaGen = () => {
        const q = $("#pvCerca", s).value.trim();
        gen = q ? generici().map(v => [v, punteggioAlimento(v, q)]).filter(([, k]) => k > 0).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v]) => v) : [];
        $("#pvGen", s).innerHTML = !q ? `<p class="muted small">Scrivi il nome dell'alimento.</p>` : gen.length ? `<div class="lista" style="box-shadow:none;background:#F6F1E8">${gen.map((v, i) => riga(v, i, "gen")).join("")}</div>` : `<p class="muted small">Nessun alimento generico con questo nome.</p>`;
        s.querySelectorAll("[data-gen]").forEach(b => b.onclick = () => { chiudi(); onScelta(gen[Number(b.dataset.gen)]); });
      };
      const disegnaOff = () => {
        const box = $("#pvOff", s);
        if (offStato === "carico") { box.innerHTML = `<p class="muted small">Cerco su Open Food Facts…</p>`; return; }
        if (offStato && offStato !== "ok") { box.innerHTML = `<p class="muted small">${esc(offStato)}</p><button type="button" class="btn" id="pvOffBtn" style="width:100%">Riprova</button>`; }
        else if (offRis) box.innerHTML = offRis.length ? `<div class="lista" style="box-shadow:none;background:#F6F1E8">${offRis.map((v, i) => riga(v, i, "off")).join("")}</div>` : `<p class="muted small">Nessun prodotto trovato. Prova con il nome scritto sulla confezione o con la marca.</p><button type="button" class="btn" id="pvOffBtn" style="width:100%">Cerca di nuovo</button>`;
        else box.innerHTML = `<button type="button" class="btn" id="pvOffBtn" style="width:100%">Cerca su Open Food Facts</button><p class="muted small" style="margin:6px 2px 0">Per i prodotti confezionati: aggiungi la marca per trovare quello giusto.</p>`;
        const b = $("#pvOffBtn", s); if (b) b.onclick = cercaOff;
        s.querySelectorAll("[data-off]").forEach(x => x.onclick = () => { chiudi(); onScelta(Object.assign({ fonte: "off", stato: "—" }, offRis[Number(x.dataset.off)])); });
      };
      const cercaOff = async () => {
        const q = $("#pvCerca", s).value.trim(); if (!q) { toast("Scrivi cosa cercare"); return; }
        offStato = "carico"; disegnaOff();
        try { offRis = await window.APValori.cercaOFFNome(q); offStato = "ok"; } catch (e) { offRis = null; offStato = e.message; }
        disegnaOff();
      };
      $("#pvCerca", s).oninput = () => { disegnaGen(); offRis = null; offStato = ""; disegnaOff(); };
      $("#pvAnnulla", s).onclick = chiudi;
      disegnaGen(); disegnaOff();
      if (!nomeIniziale) setTimeout(() => $("#pvCerca", s).focus(), 60);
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
    formAlimento(null, { nome: nomeProdotto, prefill: Object.assign({}, off || {}, { codice: c, fonte, nome: off && off.nome ? off.nome : nomeProdotto }), onSalvato: al => onScelta(al, { quantita: off && off.quantita }) });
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
    const prima = Number(x.qta) || 0, qta = Math.max(0, prima + verso * passoPrep(x));
    try { await store.collection("preparazioni").doc(id).update({ qta }); } catch (e) { errore(e); return; }
    const tipo = tipoCambio(prima, qta, false); if (tipo) registra({ tipo, prodId: id, prep: true, nome: x.nome, da: prima, a: qta, unita: x.unita || "" });
  }

  /* "Rifatto": torna alla quantità che fai di solito (se l'hai indicata) e segna la data */
  async function rifatto(id) {
    const x = prep.find(p => p.id === id); if (!x) return;
    const ricId = await scegliRicettaPreparazione(x);
    if (ricId === undefined) return;           // annullato
    const ric = ricId && ricette.find(r => r.id === ricId);
    const u = (x.unita || "").trim().toLowerCase();
    const daRicetta = ric && ric.resa ? (u === "g" ? ric.resa.peso : /pez|pz/.test(u) ? ric.resa.pezzi : null) : null;
    const r = await chiediQuantita({ titolo: `${x.nome}: rifatto`, testo: ric ? `Con “${ric.nome}”. Quanta ne hai fatta?` : "Quanta ne hai fatta?", valore: x.resa || daRicetta || "", unita: u === "g" ? "g" : (x.unita || ""), passo: passoPrep(x), ricorda: !x.resa, conferma: "Aggiungi" });
    if (!r) return;
    const patch = { fatto: oggiISO(), qta: (Number(x.qta) || 0) + r.qta, ricId: ricId || null };
    if (r.ricorda && r.qta) patch.resa = r.qta;
    /* Registro dell'infornata: ingredienti crudi della ricetta (dosi intere, in proporzione a quanta ne hai fatta) */
    const scala = ric && daRicetta && r.qta ? r.qta / daRicetta : 1;
    const ingr = ric ? righeRicetta(ric).filter(l => l.g).map(l => ({ alimId: l.x.alimId, nome: l.nome, q: Math.round(l.g * scala * 10) / 10, pz: l.pz || undefined, occhio: l.occhio || undefined })) : [];
    try { await store.collection("infornate").add(JSON.parse(JSON.stringify({ prepId: id, nome: x.nome, ricId: ricId || null, data: oggiISO(), qta: r.qta, unita: x.unita || "", ingr }))); } catch (e) { errore(e); }
    try { await store.collection("preparazioni").doc(id).update(patch); toast(`${x.nome}: ora ${fmtQta(Object.assign({}, x, patch))}`); } catch (e) { errore(e); return; }
    registra({ tipo: "rifatto", separato: true, prodId: id, prep: true, nome: x.nome, da: Number(x.qta) || 0, a: patch.qta, unita: x.unita || "" });
  }

  /* Chiede con quale ricetta (preparazione) è stato rifatto: restituisce l'id, null (nessuna) o undefined (annullato) */
  function scegliRicettaPreparazione(x) {
    const preps = preparazioniRic();
    if (!preps.length) return Promise.resolve(x.ricId || null);
    const somiglia = r => punteggioAlimento({ nome: r.nome }, x.nome) + (r.id === x.ricId ? 100 : 0);
    const lista = preps.slice().sort((a, b) => somiglia(b) - somiglia(a) || a.nome.localeCompare(b.nome, "it"));
    if (lista.length === 1 && x.ricId === lista[0].id) return Promise.resolve(x.ricId);
    return new Promise(ok => {
      let fatto = false;
      apriScheda(`<h3>${esc(x.nome)}: con quale ricetta?</h3>
        <p class="muted small" style="margin:-6px 0 8px">Così i valori di quello che mangi sono quelli dell'ultima volta che l'hai fatta.</p>
        <div class="lista" style="box-shadow:none;background:#F6F1E8">${lista.map(r => `<div class="riga"><div class="info"><button class="apri" data-scegli="${r.id}"><div class="nome">${esc(r.nome)}${r.id === x.ricId ? ` <span class="tag casa">l'ultima volta</span>` : ""}</div></button></div></div>`).join("")}</div>
        <div class="azioni"><button class="btn" id="srNessuna">Nessuna ricetta</button><button class="btn" id="srAnnulla">Annulla</button></div>`, (s, chiudi) => {
        const fine = v => { if (fatto) return; fatto = true; chiudi(); setTimeout(() => ok(v), 60); };
        s.querySelectorAll("[data-scegli]").forEach(b => b.onclick = () => fine(b.dataset.scegli));
        $("#srNessuna", s).onclick = () => fine(null);
        $("#srAnnulla", s).onclick = () => fine(undefined);
      });
    });
  }

  function formPrep(x, modello) {
    const nuovo = !x;
    const d = Object.assign({ nome: "", luogo: "freezer", unita: "porzioni", qta: 0, resa: null, soglia: null, fatto: null, note: "" }, modello || {}, x || {});
    apriScheda(`
      <h3>${nuovo ? "Nuova preparazione" : esc(d.nome)}</h3>
      ${nuovo ? "" : storicoElementoHtml(x.id, true)}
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
      ${preparazioniRic().length ? `<label class="campo"><span>Ricetta usata (per i valori nutrizionali)</span><select id="pRic"><option value="">Nessuna</option>${preparazioniRic().map(r => `<option value="${r.id}"${r.id === d.ricId ? " selected" : ""}>${esc(r.nome)}</option>`).join("")}</select></label>` : ""}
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
        note: $("#pNote", s).value.trim(),
        ricId: $("#pRic", s) ? ($("#pRic", s).value || null) : (d.ricId || null)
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
          try { await store.collection("preparazioni").doc(x.id).delete(); chiudi(); registra({ tipo: "eliminato", separato: true, prodId: x.id, prep: true, nome: x.nome }); } catch (e) { errore(e); }
        };
      }
    });
  }

  /* ---------- CONSUMI (statistiche dal piano, nessuno scalo dalla dispensa) ----------
     Dal piano: ingredienti delle ricette (porzioni + porzioni extra; gli avanzi non si contano di nuovo),
     voci di colazione e snack. Dalle infornate ("L'ho appena rifatta" con una ricetta): gli ingredienti crudi.
     Stime e piatti scritti a mano non contano. Giorni fino a oggi = consumato, dopo = previsto. */
  let settConsumi = 0;
  function aggiungiConsumo(mappa, alimId, q, pz, occhio, prev) {
    if (!alimId || !q) return;
    const v = mappa[alimId] || (mappa[alimId] = { g: 0, pz: 0, gPrev: 0, pzPrev: 0, occhio: false });
    v[(pz ? "pz" : "g") + (prev ? "Prev" : "")] += q;
    if (occhio) v.occhio = true;
  }
  function consumiGiorno(mappa, iso, prev) {
    ["pranzo", "cena"].forEach(pasto => piattiDi(iso, pasto).forEach(x => {
      if (x.tipo !== "ric") return;
      const r = ricette.find(y => y.id === x.ricId); if (!r) return;
      const rr = Array.isArray(x.ingr) ? Object.assign({}, r, { ingr: x.ingr }) : r;
      const nG = (Number(x.pG) || 0) + (Number(x.extraG) || 0), nF = (Number(x.pF) || 0) + (Number(x.extraF) || 0);
      righeRicetta(rr).forEach(l => aggiungiConsumo(mappa, l.x.alimId, l.g * nG + (l.occhio ? l.g : l.gF) * nF, l.pz, l.occhio, prev));
    }));
    ["colazione", "snack"].forEach(sl => { const v = vociDelGiorno(iso, sl).voci; ["G", "F"].forEach(chi => (v[chi] || []).forEach(x => { if (x.alimId) aggiungiConsumo(mappa, x.alimId, Number(x.q) || 0, !!x.pz, false, prev); })); });
  }
  function consumiPeriodo(daIso, aIso) {
    const mappa = {}, oggi = oggiISO();
    for (let d = new Date(daIso + "T12:00:00"); isoData(d) <= aIso; d = piuGiorni(d, 1)) { const iso = isoData(d); consumiGiorno(mappa, iso, iso > oggi); }
    infornate.filter(f => f.data >= daIso && f.data <= aIso).forEach(f => (f.ingr || []).forEach(x => aggiungiConsumo(mappa, x.alimId, Number(x.q) || 0, !!x.pz, !!x.occhio, false)));
    return mappa;
  }
  const settimanaDa = off => { const l = piuGiorni(inizioSettimana(new Date()), off * 7); return [isoData(l), isoData(piuGiorni(l, 6))]; };
  function nomeAlimId(id) { const al = trovaAlimento(id); if (al) return al.nome; const f = infornate.flatMap(x => x.ingr || []).find(x => x.alimId === id); return f && f.nome ? f.nome : "alimento eliminato"; }
  function gruppoAlimId(id) { const al = trovaAlimento(id); if (!al) return "Altro"; if (al.prep) return "Fatti in casa"; return GRUPPI_ALIM.includes(al.gruppo) ? al.gruppo : "Altro"; }
  const prodottoDi = id => prodotti.find(p => p.alimentoId === id && Number(p.pesoConf) > 0);
  const fmtG = g => g >= 1000 ? (g / 1000).toLocaleString("it-IT", { maximumFractionDigits: 2 }) + " kg" : Math.round(g) + " g";
  const fmtPz = n => (Math.round(n * 2) / 2).toLocaleString("it-IT") + " pz";
  function testoQta(v, prev) {
    const g = prev ? v.gPrev : v.g, pz = prev ? v.pzPrev : v.pz;
    return [g ? fmtG(g) : "", pz ? fmtPz(pz) : ""].filter(Boolean).join(" + ");
  }
  function testoConf(id, g) { const p = prodottoDi(id); if (!p || !g) return ""; const n = g / Number(p.pesoConf); return `≈ ${(Math.round(n * 10) / 10).toLocaleString("it-IT")} conf.`; }

  function renderConsumi(el) {
    const [da, a] = settimanaDa(settConsumi);
    const [m4da] = settimanaDa(settConsumi - 4), [, m4a] = settimanaDa(settConsumi - 1);
    const ora = consumiPeriodo(da, a), prima = consumiPeriodo(m4da, m4a);
    const ids = Object.keys(ora).filter(id => ora[id].g + ora[id].pz + ora[id].gPrev + ora[id].pzPrev > 0);
    const etich = `${new Date(da + "T12:00:00").getDate()} – ${new Date(a + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" })}`;
    const peso = id => { const v = ora[id]; return v.g + v.gPrev + (v.pz + v.pzPrev) * 50; };
    const gruppi = GRUPPI_ALIM.concat(["Fatti in casa"]).map(gr => [gr, ids.filter(id => gruppoAlimId(id) === gr).sort((x, y) => peso(y) - peso(x))]).filter(([, l]) => l.length);
    const ordineGr = ["Fatti in casa"].concat(GRUPPI_ALIM);
    gruppi.sort((x, y) => ordineGr.indexOf(x[0]) - ordineGr.indexOf(y[0]));
    const riga = id => {
      const v = ora[id], p = prima[id], media = p ? { g: (p.g + p.gPrev) / 4, pz: (p.pz + p.pzPrev) / 4, gPrev: 0, pzPrev: 0 } : null;
      const conf = testoConf(id, v.g + v.gPrev);
      return `<div class="riga"><div class="info"><button class="apri" data-cons="${esc(id)}"><div class="nome" style="white-space:normal">${esc(nomeAlimId(id))}</div>
        <div class="sotto">${v.g || v.pz ? `<span><b>${v.occhio ? "≈ " : ""}${testoQta(v)}</b></span>` : ""}${v.gPrev || v.pzPrev ? `<span class="muted">+ previsto ${testoQta(v, true)}</span>` : ""}${conf ? `<span class="tag">${conf}</span>` : ""}${media && (media.g || media.pz) ? `<span class="muted">media 4 sett. ${testoQta(media)}</span>` : ""}</div></button></div></div>`;
    };
    el.innerHTML = `
      <div class="sett-nav"><button class="freccia" id="cPrima" aria-label="Settimana prima">‹</button><b>${esc(etich)}</b><button class="freccia" id="cDopo" aria-label="Settimana dopo">›</button></div>
      <p class="muted small" style="margin:6px 4px 10px">Dal piano: ricette (con le porzioni extra), colazione e snack. Gli ingredienti delle preparazioni contano quando segni "L'ho appena rifatta". ≈ = c'è qualcosa a occhio. Stime e piatti a mano non contano.</p>
      ${gruppi.length ? gruppi.map(([gr, l]) => `<h2 class="gruppo">${esc(gr)}</h2><div class="lista">${l.map(riga).join("")}</div>`).join("") : `<div class="vuoto"><b>Nessun consumo in questa settimana</b>Pianifica ricette, oppure colazione e snack con "+ Alimento".</div>`}`;
    $("#cPrima", el).onclick = () => { settConsumi--; renderConsumi(el); };
    $("#cDopo", el).onclick = () => { settConsumi++; renderConsumi(el); };
    el.querySelectorAll("[data-cons]").forEach(b => b.onclick = () => formConsumo(b.dataset.cons));
  }

  function formConsumo(id) {
    const settimane = [];
    for (let i = 7; i >= 0; i--) { const off = settConsumi - i, [da, a] = settimanaDa(off); settimane.push({ da, v: consumiPeriodo(da, a)[id] || { g: 0, pz: 0, gPrev: 0, pzPrev: 0 } }); }
    const usaPz = settimane.every(s => !s.v.g && !s.v.gPrev) && settimane.some(s => s.v.pz || s.v.pzPrev);
    const val = s => usaPz ? s.v.pz + s.v.pzPrev : s.v.g + s.v.gPrev;
    const max = Math.max(1, ...settimane.map(val));
    const inRicette = ricette.filter(r => (r.ingr || []).some(x => x.alimId === id));
    const inRoutine = ["colazione", "snack"].filter(sl => ["G", "F"].some(chi => ((routine[sl] || {})[chi] || []).some(x => x.alimId === id)));
    const nInf = infornate.filter(f => (f.ingr || []).some(x => x.alimId === id)).length;
    const al = trovaAlimento(id), prod = prodottoDi(id);
    apriScheda(`<h3 style="text-transform:none">${esc(nomeAlimId(id))}</h3>
      <p class="muted small" style="margin:-6px 0 10px">Ultime 8 settimane${usaPz ? " (pezzi)" : ""}. La parte chiara è prevista dal piano.</p>
      <div class="barre-sett">${settimane.map(s => { const c = usaPz ? s.v.pz : s.v.g, p = usaPz ? s.v.pzPrev : s.v.gPrev; return `<div class="bs-riga"><span class="bs-et">${new Date(s.da + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" })}</span>
        <span class="bs-traccia"><span class="bs-c" style="width:${(c / max * 100).toFixed(1)}%"></span><span class="bs-p" style="width:${(p / max * 100).toFixed(1)}%"></span></span>
        <span class="bs-val">${val(s) ? (usaPz ? fmtPz(val(s)) : fmtG(val(s))) : "—"}</span></div>`; }).join("")}</div>
      ${prod ? `<p class="small" style="margin:10px 2px 0">Confezione: ${esc(prod.nome)} da ${nInt(prod.pesoConf)} g.</p>` : al && !al.prep ? `<p class="muted small" style="margin:10px 2px 0">Per vedere le confezioni, collega questo alimento a un prodotto della dispensa e scrivi il peso di una confezione.</p>` : ""}
      <h2 class="gruppo">Dove compare</h2>
      <div class="lista" style="box-shadow:none;background:#F6F1E8">
        ${inRicette.map(r => `<div class="riga"><div class="info"><button class="apri" data-vric="${r.id}"><div class="nome">${esc(r.nome)}</div><div class="sotto"><span>${r.tipo === "preparazione" ? "preparazione" : "ricetta"}</span></div></button></div></div>`).join("")}
        ${inRoutine.length ? `<div class="riga"><div class="info"><div class="nome">Routine di ${inRoutine.join(" e ")}</div></div></div>` : ""}
        ${nInf ? `<div class="riga"><div class="info"><div class="nome">Infornate</div><div class="sotto"><span>${nInf} ${nInf === 1 ? "volta" : "volte"}</span></div></div></div>` : ""}
        ${!inRicette.length && !inRoutine.length && !nInf ? `<p class="muted small" style="padding:10px">Solo in piatti modificati per un giorno o in colazioni singole.</p>` : ""}
      </div>
      <div class="azioni"><button class="btn primario" id="cChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#cChiudi", s).onclick = chiudi;
      s.querySelectorAll("[data-vric]").forEach(b => b.onclick = () => { const r = ricette.find(x => x.id === b.dataset.vric); chiudi(); setTimeout(() => vediRicetta(r), 60); });
    });
  }

  /* ---------- OFFERTE (volantino e coupon Lidl, trascritti da Claude dagli screenshot) ----------
     Formato: righe "- prodotto | prezzo | prima … / -30% | confezione | volantino/coupon (+ date) | alimento del catalogo"
     tra #OFFERTE e #FINE, con una riga "valide: 08/12 - 14/12" facoltativa. */
  const numIt = s => { const m = String(s).replace(/\s/g, "").match(/\d+(?:[.,]\d+)?/); return m ? Number(m[0].replace(",", ".")) : null; };
  function dataIt(s) {
    s = String(s || "").trim();
    let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = s.match(/(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?/);
    if (!m) return null;
    const oggi = new Date(); let anno = m[3] ? Number(m[3].length === 2 ? "20" + m[3] : m[3]) : oggi.getFullYear();
    const mese = Number(m[2]);
    if (!m[3] && mese < oggi.getMonth() + 1 - 6) anno++;          // gennaio letto a dicembre
    if (!m[3] && mese > oggi.getMonth() + 1 + 6) anno--;
    return `${anno}-${String(mese).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  function dateDa(s) {
    const tutte = String(s).match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.]\d{1,2}(?:[\/.]\d{2,4})?/g) || [];
    if (/fino/i.test(s) && tutte.length === 1) return [null, dataIt(tutte[0])];
    if (tutte.length >= 2) return [dataIt(tutte[0]), dataIt(tutte[1])];
    if (tutte.length === 1) return [dataIt(tutte[0]), null];
    return [null, null];
  }
  function confDa(s) {
    const m = String(s).toLowerCase().replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*(?:x\s*(\d+(?:\.\d+)?)\s*)?(kg|g|ml|cl|l|pz|pezzi)\b/);
    if (!m) return null;
    const n = Number(m[1]) * (m[2] ? Number(m[2]) : 1), u = m[3];
    if (u === "pz" || u === "pezzi") return { pz: n };
    return { g: u === "kg" || u === "l" ? n * 1000 : u === "cl" ? n * 10 : n };
  }
  function leggiOfferteClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`]/g, "");
    const blocchi = /#\s*OFFERTE/i.test(t) ? t.split(/#\s*OFFERTE/i).slice(1).map(b => b.split(/#\s*FINE/i)[0]) : [t];
    const oggi = oggiISO(), out = [];
    blocchi.forEach(b => {
      let dal = oggi, al = isoData(piuGiorni(new Date(oggi + "T12:00:00"), 6));
      b.split("\n").forEach(riga => {
        const r = riga.trim();
        const mv = r.match(/^valid[ei]\s*:?\s*(.*)$/i);
        if (mv) { const [d1, d2] = dateDa(mv[1]); if (d1) dal = d1; if (d2) al = d2; return; }
        if (!/^[-•–]\s*/.test(r) || !r.includes("|")) return;
        const campi = r.replace(/^[-•–]\s*/, "").split("|").map(x => x.trim()).filter(Boolean);
        const o = { prodotto: campi[0], prezzo: null, perKg: false, prezzoPieno: null, sconto: null, confG: null, confPz: null, tipo: "volantino", dal, al, alimento: "", nessuno: false };
        campi.slice(1).forEach(c => {
          const cl = c.toLowerCase();
          if (/^(prima|pieno|invece di|da)\b/.test(cl) && /\d/.test(cl)) o.prezzoPieno = numIt(c);
          else if (/%/.test(c)) o.sconto = Math.abs(numIt(c) || 0) || null;
          else if (/coupon|volantino|lidl plus/.test(cl)) { o.tipo = /coupon|lidl plus/.test(cl) ? "coupon" : "volantino"; const [d1, d2] = dateDa(c); if (d1) o.dal = d1; if (d2) o.al = d2; }
          else if (/€|eur/.test(cl) && o.prezzo == null) { o.prezzo = numIt(c); o.perKg = /\/\s*(kg|l)\b/.test(cl); }
          else if (confDa(c)) { const k = confDa(c); o.confG = k.g || null; o.confPz = k.pz || null; }
          else if (c === "?" || /^nessuno$/i.test(c)) o.nessuno = true;
          else o.alimento = c;
        });
        if (o.prodotto && o.prezzo != null) out.push(o);
      });
    });
    return out;
  }
  const scontoDi = o => o.sconto || (o.prezzoPieno && o.prezzo && o.prezzoPieno > o.prezzo ? Math.round((1 - o.prezzo / o.prezzoPieno) * 100) : null);
  const euroKg = o => o.perKg ? o.prezzo : o.confG && o.prezzo ? o.prezzo / o.confG * 1000 : null;
  const euro = n => n == null ? "" : n.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  const offerteValide = () => offerte.filter(o => (o.al || "9999") >= oggiISO());
  function abbinaOfferta(o) {
    if (o.nessuno) return { alimId: null, modo: "nessuno" };
    const esatto = o.alimento && alimenti.find(a => normNome(a.nome) === normNome(o.alimento));
    if (esatto) return { alimId: esatto.id, modo: "auto" };
    const frase = o.alimento || o.prodotto, cand = alimenti.map(a => [a, punteggioAlimento(a, frase)]).filter(([, k]) => k >= 20).sort((x, y) => y[1] - x[1])[0];
    return cand ? { alimId: cand[0].id, modo: "proposto" } : { alimId: null, modo: "nessuno" };
  }

  function testoOffertePerClaude() {
    const perGruppo = GRUPPI_ALIM.map(g => [g, alimenti.filter(a => (GRUPPI_ALIM.includes(a.gruppo) ? a.gruppo : "Altro") === g).map(a => a.nome).sort((x, y) => x.localeCompare(y, "it"))]).filter(([, l]) => l.length);
    return `APP PASTI · offerte per Claude (${new Date().toLocaleDateString("it-IT")})

Ti mando gli screenshot del volantino Lidl e dei coupon di Lidl Plus. Trascrivi SOLO i prodotti alimentari, una riga per offerta, tra #OFFERTE e #FINE:

#OFFERTE
valide: 08/12 - 14/12
- Ceci lessati Freshona 3x400 g | 1,29 € | prima 1,89 € | 3x400 g | volantino | Ceci cotti
- Petto di pollo a fette | 9,90 €/kg | -30% | 650 g | coupon fino al 14/12 | Petto di pollo
- Panettone classico | 3,99 € | 1 kg | volantino dal 11/12 al 13/12 | ?
#FINE

Campi separati da "|": nome come sul volantino | prezzo (€ oppure €/kg) | prezzo pieno ("prima …") oppure sconto ("-30%"), se c'è | peso o pezzi della confezione (g, kg, ml, l, pz; anche 3x400 g) | volantino oppure coupon, con "dal … al …" o "fino al …" se le date sono diverse da quelle in alto | l'alimento del catalogo qui sotto (nome esatto) oppure ? se non c'è.
Non inventare: se un dato non si legge, lascia fuori quel campo.

ALIMENTI NEL CATALOGO:
${perGruppo.map(([g, l]) => g + ": " + l.join("; ")).join("\n")}`;
  }
  async function copiaOffertePerClaude() {
    const t = testoOffertePerClaude();
    try { await navigator.clipboard.writeText(t); toast("Copiato: incollalo nella chat con Claude insieme agli screenshot"); return; } catch (e) { /* mostro il testo */ }
    apriScheda(`<h3>Per Claude</h3><p class="muted small" style="margin:-6px 0 8px">Seleziona tutto e copia.</p><textarea id="ctTesto" rows="14" readonly>${esc(t)}</textarea><div class="azioni"><button class="btn primario" id="ctOk">Fatto</button></div>`, (s, chiudi) => {
      const ta = $("#ctTesto", s); ta.focus(); ta.select(); $("#ctOk", s).onclick = chiudi;
    });
  }

  function importaOfferte() {
    apriScheda(`<h3>Importa offerte</h3>
      <p class="muted small" style="margin:-6px 0 8px">1. "Copia formato per Claude" e incollalo in una chat con Claude insieme agli screenshot del volantino e dei coupon. 2. Incolla qui la risposta.</p>
      <textarea id="ioTesto" rows="10" placeholder="#OFFERTE&#10;valide: …&#10;- prodotto | prezzo | …"></textarea>
      <p class="muted small" id="ioMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="ioCopia">Copia formato per Claude</button><button class="btn primario" id="ioLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#ioCopia", s).onclick = copiaOffertePerClaude;
      $("#ioLeggi", s).onclick = () => {
        const lette = leggiOfferteClaude($("#ioTesto", s).value);
        if (!lette.length) { $("#ioMsg", s).textContent = "Non trovo offerte: servono righe che iniziano con “-”, con almeno nome | prezzo."; return; }
        chiudi(); setTimeout(() => anteprimaOfferte(lette), 60);
      };
    });
  }
  function anteprimaOfferte(lette) {
    const scelte = lette.map(abbinaOfferta);
    apriScheda(`<h3>${lette.length} ${lette.length === 1 ? "offerta" : "offerte"}</h3>
      <p class="muted small" style="margin:-6px 0 8px">Verde = alimento trovato, giallo = da confermare, rosa = nessun alimento (l'offerta si vede lo stesso, ma senza consumi e ricette).</p>
      <div id="aoLista"></div>
      <div class="azioni"><button class="btn" id="aoAnnulla">Annulla</button><button class="btn primario" id="aoOk">Importa</button></div>`, (s, chiudi) => {
      const disegna = () => {
        $("#aoLista", s).innerHTML = lette.map((o, i) => {
          const sc = scelte[i], al = sc.alimId && alimenti.find(a => a.id === sc.alimId), sco = scontoDi(o);
          return `<div class="ab-riga ${al ? (sc.modo === "auto" ? "ok" : "forse") : "nuovo"}">
            <div class="ab-testo"><b>${esc(o.prodotto)}</b> <span class="small">${euro(o.prezzo)}${o.perKg ? "/kg" : ""}${sco ? ` · −${sco}%` : ""}${o.tipo === "coupon" ? " · coupon" : ""}</span>
              <div class="small">${al ? "→ " + esc(al.nome) : "→ nessun alimento"} <span class="muted">· ${esc(giornoBreve(o.dal))} – ${esc(giornoBreve(o.al))}</span></div></div>
            <div class="ab-azioni"><button type="button" class="btn piccolo" data-ao="${i}">Cambia</button></div></div>`;
        }).join("");
        s.querySelectorAll("[data-ao]").forEach(b => b.onclick = () => { const i = Number(b.dataset.ao); scegliAlimento(lette[i].alimento || lette[i].prodotto, al => { scelte[i] = al ? { alimId: al.id, modo: "auto" } : scelte[i]; disegna(); }); });
      };
      disegna();
      $("#aoAnnulla", s).onclick = chiudi;
      $("#aoOk", s).onclick = async () => {
        try {
          const oggi = oggiISO();
          for (const o of offerte) if ((o.al || "9999") < oggi) await store.collection("offerte").doc(o.id).delete();   // via le scadute
          for (let i = 0; i < lette.length; i++) {
            const o = lette[i];
            const dati = { prodotto: o.prodotto, alimId: scelte[i].alimId || null, prezzo: o.prezzo, perKg: o.perKg, prezzoPieno: o.prezzoPieno, sconto: o.sconto, confG: o.confG, confPz: o.confPz, tipo: o.tipo, dal: o.dal, al: o.al, creato: new Date().toISOString() };
            const doppia = offerte.find(x => normNome(x.prodotto) === normNome(o.prodotto) && x.al === o.al && x.tipo === o.tipo);
            if (doppia) await store.collection("offerte").doc(doppia.id).set(Object.assign(dati, { inSpesa: !!doppia.inSpesa }));
            else await store.collection("offerte").add(dati);
          }
          chiudi(); toast(`${lette.length} ${lette.length === 1 ? "offerta importata" : "offerte importate"}`);
        } catch (e) { errore(e); }
      };
    });
  }

  /* Uso settimanale di un alimento: media delle 4 settimane precedenti, altrimenti quello che c'è nel piano di questa settimana */
  function usoOfferte() {
    const [m4da] = settimanaDa(-4), [, m4a] = settimanaDa(-1), [da, a] = settimanaDa(0);
    return { prima: consumiPeriodo(m4da, m4a), ora: consumiPeriodo(da, a) };
  }
  function testoUso(id, uso) {
    const p = uso.prima[id], o = uso.ora[id];
    if (p && (p.g || p.pz || p.gPrev || p.pzPrev)) return "ne usate ~" + testoQta({ g: (p.g + p.gPrev) / 4, pz: (p.pz + p.pzPrev) / 4 }) + "/sett.";
    if (o && (o.g || o.pz || o.gPrev || o.pzPrev)) return "nel piano: " + testoQta({ g: o.g + o.gPrev, pz: o.pz + o.pzPrev });
    return "";
  }
  const ricetteCon = id => ricette.filter(r => r.tipo !== "preparazione" && (r.ingr || []).some(x => x.alimId === id));

  function sezioneOfferte() {
    const valide = offerteValide();
    if (!valide.length) return `<div class="offerte-vuote"><b>Offerte della settimana</b><p class="small" style="margin:4px 0 8px">Incolla gli screenshot del volantino e dei coupon Lidl in una chat con Claude, poi importa qui la risposta.</p>
      <div class="azioni-valori" style="margin:0"><button class="btn primario piccolo" id="offImporta">Importa offerte</button><button class="btn piccolo" id="offFormato">Copia formato per Claude</button></div></div>`;
    const uso = usoOfferte();
    const info = valide.map(o => ({ o, uso: o.alimId ? testoUso(o.alimId, uso) : "", nr: o.alimId ? ricetteCon(o.alimId).length : 0 }));
    const peso = x => (x.uso ? 2 : 0) + (x.nr ? 1 : 0);
    info.sort((x, y) => peso(y) - peso(x) || (scontoDi(y.o) || 0) - (scontoDi(x.o) || 0) || x.o.prodotto.localeCompare(y.o.prodotto, "it"));
    const inUso = info.filter(x => peso(x) > 0), altre = info.filter(x => !peso(x));
    const riga = x => {
      const o = x.o, sco = scontoDi(o), ek = euroKg(o), al = o.alimId && alimenti.find(a => a.id === o.alimId);
      return `<div class="riga"><div class="info"><button class="apri" data-off="${o.id}"><div class="nome" style="white-space:normal">${esc(o.prodotto)}</div>
        <div class="sotto"><span><b>${euro(o.prezzo)}${o.perKg ? "/kg" : ""}</b></span>${sco ? `<span class="tag sconto">−${sco}%</span>` : ""}${o.tipo === "coupon" ? `<span class="tag coupon">coupon</span>` : ""}<span class="muted">fino a ${esc(giornoBreve(o.al))}</span></div>
        <div class="sotto">${al ? `<span>→ ${esc(al.nome)}</span>` : ""}${x.uso ? `<span>${esc(x.uso)}</span>` : ""}${x.nr ? `<span>in ${x.nr} ${x.nr === 1 ? "ricetta" : "ricette"}</span>` : ""}${ek && !o.perKg ? `<span class="muted">${euro(ek)}/kg</span>` : ""}</div></button></div>
        <button class="btn piccolo" data-offspesa="${o.id}"${o.inSpesa ? " disabled" : ""}>${o.inSpesa ? "✓" : "+ spesa"}</button></div>`;
    };
    const ids = new Set(valide.map(o => o.alimId).filter(Boolean));
    const ricOff = ricette.filter(r => r.tipo !== "preparazione").map(r => [r, new Set((r.ingr || []).map(x => x.alimId).filter(id => ids.has(id))).size]).filter(([, n]) => n).sort((x, y) => y[1] - x[1] || x[0].nome.localeCompare(y[0].nome, "it")).slice(0, 6);
    return `<div class="gruppo-testa"><h2 class="gruppo">Offerte della settimana</h2><div><button class="btn piccolo" id="offImporta">Importa</button></div></div>
      ${inUso.length ? `<div class="lista">${inUso.map(riga).join("")}</div>` : `<p class="muted small" style="margin:0 4px 8px">Nessuna offerta su quello che usate di solito.</p>`}
      ${ricOff.length ? `<p class="small" style="margin:8px 4px 4px"><b>Ricette con ingredienti in offerta</b></p><div class="chips" style="flex-wrap:wrap;overflow:visible">${ricOff.map(([r, n]) => `<button class="chip" data-offric="${r.id}">${esc(r.nome)}<span class="n">${n}</span></button>`).join("")}</div>` : ""}
      ${altre.length ? `<details class="altre-off"><summary>Altre offerte (${altre.length})</summary><div class="lista">${altre.map(riga).join("")}</div></details>` : ""}
      <button class="btn piccolo" id="offFormato" style="margin:6px 0 0">Copia formato per Claude</button>`;
  }
  function collegaOfferte(root) {
    const bi = $("#offImporta", root); if (bi) bi.onclick = importaOfferte;
    const bf = $("#offFormato", root); if (bf) bf.onclick = copiaOffertePerClaude;
    root.querySelectorAll("[data-off]").forEach(b => b.onclick = () => formOfferta(offerte.find(o => o.id === b.dataset.off)));
    root.querySelectorAll("[data-offric]").forEach(b => b.onclick = () => vediRicetta(ricette.find(r => r.id === b.dataset.offric)));
    root.querySelectorAll("[data-offspesa]").forEach(b => b.onclick = () => offertaInSpesa(offerte.find(o => o.id === b.dataset.offspesa)));
  }
  async function offertaInSpesa(o) {
    if (!o || o.inSpesa) return;
    try {
      await store.collection("spesa_extra").add({ nome: `${o.prodotto} (offerta ${euro(o.prezzo)}${o.perKg ? "/kg" : ""}${o.tipo === "coupon" ? ", coupon" : ""})`, fatto: false, creato: new Date().toISOString() });
      await store.collection("offerte").doc(o.id).update({ inSpesa: true });
      toast("Aggiunta alla spesa");
    } catch (e) { errore(e); }
  }
  function formOfferta(o) {
    if (!o) return;
    const al = o.alimId && alimenti.find(a => a.id === o.alimId), sco = scontoDi(o), ek = euroKg(o);
    const uso = o.alimId ? testoUso(o.alimId, usoOfferte()) : "", rc = o.alimId ? ricetteCon(o.alimId) : [];
    apriScheda(`<h3 style="text-transform:none">${esc(o.prodotto)}</h3>
      <p style="margin:-4px 0 8px"><b>${euro(o.prezzo)}${o.perKg ? "/kg" : ""}</b>${o.prezzoPieno ? ` <span class="muted">invece di ${euro(o.prezzoPieno)}</span>` : ""}${sco ? ` <span class="tag sconto">−${sco}%</span>` : ""}${o.tipo === "coupon" ? ` <span class="tag coupon">coupon Lidl Plus</span>` : ""}</p>
      <p class="small" style="margin:0 0 4px">Valida ${esc(giornoBreve(o.dal))} – ${esc(giornoBreve(o.al))}${o.confG ? ` · confezione ${fmtG(o.confG)}` : o.confPz ? ` · ${o.confPz} pz` : ""}${ek && !o.perKg ? ` · ${euro(ek)}/kg` : ""}</p>
      <div class="campo"><span>Alimento collegato</span><div class="valori-link"><div><b>${al ? esc(al.nome) : "nessuno"}</b>${uso ? `<div class="small muted">${esc(uso)}</div>` : ""}</div></div>
        <div class="azioni-valori"><button type="button" class="btn" id="ofCambia">${al ? "Cambia" : "Collega"}</button>${al ? `<button type="button" class="btn" id="ofTogli">Togli</button>` : ""}</div></div>
      ${rc.length ? `<h2 class="gruppo">Ricette con questo alimento</h2><div class="lista" style="box-shadow:none;background:#F6F1E8">${rc.map(r => `<div class="riga"><div class="info"><button class="apri" data-ofric="${r.id}"><div class="nome">${esc(r.nome)}</div></button></div></div>`).join("")}</div>` : ""}
      <div class="azioni"><button class="btn pericolo" id="ofElimina">Elimina</button><button class="btn primario" id="ofSpesa"${o.inSpesa ? " disabled" : ""}>${o.inSpesa ? "✓ In spesa" : "+ spesa"}</button></div>`, (s, chiudi) => {
      const collega = async id => { try { await store.collection("offerte").doc(o.id).update({ alimId: id }); chiudi(); setTimeout(() => formOfferta(offerte.find(x => x.id === o.id)), 60); } catch (e) { errore(e); } };
      $("#ofCambia", s).onclick = () => scegliAlimento(o.prodotto, a => { if (a) collega(a.id); });
      const ot = $("#ofTogli", s); if (ot) ot.onclick = () => collega(null);
      s.querySelectorAll("[data-ofric]").forEach(b => b.onclick = () => { const r = ricette.find(x => x.id === b.dataset.ofric); chiudi(); setTimeout(() => vediRicetta(r), 60); });
      $("#ofSpesa", s).onclick = async () => { await offertaInSpesa(o); chiudi(); };
      $("#ofElimina", s).onclick = async () => { try { await store.collection("offerte").doc(o.id).delete(); chiudi(); } catch (e) { errore(e); } };
    });
  }

  /* ---------- RICETTE (lista di alimenti in grammi, categorie, etichette) ---------- */
  const COLORI_SCH = ["#F3D3C2", "#C9D4BD", "#EADFC8", "#E6ECDF", "#F6E0C8", "#DCD5C6"];
  const nuovoIdBreve = () => Math.random().toString(36).slice(2, 8);
  const CONFIG_RICETTE_BASE = {
    categorie: [
      { id: "ita", nome: "Italiano", sub: [{ id: "pasta", nome: "Pasta" }, { id: "risotti", nome: "Risotti" }, { id: "forno", nome: "Al forno" }, { id: "zuppe", nome: "Zuppe" }] },
      { id: "veloci", nome: "Veloci", sub: [{ id: "hamburger", nome: "Hamburger" }, { id: "insalatone", nome: "Insalatone" }, { id: "wrap", nome: "Wrap e piadine" }] },
      { id: "secondi", nome: "Secondi", sub: [{ id: "carne", nome: "Carne" }, { id: "pesce", nome: "Pesce" }, { id: "vegetale", nome: "Legumi e vegetale" }] },
      { id: "etnico", nome: "Etnico", sub: [] },
      { id: "basi", nome: "Preparazioni base", sub: [{ id: "pane", nome: "Pane" }, { id: "cereali", nome: "Cereali" }, { id: "seitan", nome: "Seitan" }, { id: "legumi", nome: "Legumi" }, { id: "sughi", nome: "Sughi" }] },
      { id: "dolci", nome: "Dolci", sub: [] }
    ],
    etichette: [
      { id: "veloce", nome: "veloce" }, { id: "ore", nome: "da cuocere per ore" }, { id: "congela", nome: "si congela" },
      { id: "mealprep", nome: "meal prep" }, { id: "seraprima", nome: "da preparare la sera prima" },
      { id: "noforno", nome: "senza forno" }, { id: "economica", nome: "economica" }, { id: "ospiti", nome: "per ospiti" }
    ]
  };
  const cfgRic = () => configRicette || CONFIG_RICETTE_BASE;
  async function salvaConfigRicette(c) { configRicette = c; await store.collection("config").doc("ricette").set(c); }
  const categoriaDi = r => cfgRic().categorie.find(c => c.id === r.catId) || null;
  const sottoDi = r => { const c = categoriaDi(r); return c && (c.sub || []).find(s => s.id === r.subId) || null; };
  const nomeEtichetta = id => (cfgRic().etichette.find(e => e.id === id) || {}).nome || "";
  const minTesto = m => { m = Number(m) || 0; if (!m) return ""; const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? " " + r + " min" : ""}` : `${r} min`; };
  const tempoTotale = r => { const t = r.tempi || {}; return (Number(t.prep) || 0) + (Number(t.riposo) || 0) + (Number(t.cottura) || 0); };

  /* Gruppo dell'alimento → fattore per la porzione di Francesco */
  function fattoreAlimento(al) {
    if (calcolandoFattori) return 1;
    const f = fattori(), g = al && al.gruppo;
    if (g === "Carboidrati" || g === "Colazione e snack") return f.carbo;
    if (g === "Proteine" || g === "Legumi" || g === "Latticini") return f.proteina;
    if (g === "Grassi") return f.grasso;
    if (g === "Verdure" || g === "Frutta" || g === "Condimenti") return 1;
    /* "Fatti in casa" e "Altro": mix pesato su quanto contano carboidrati, proteine e grassi nelle sue kcal */
    const v = al && (al.kcal != null ? al : al.perPezzo);
    if (v) { const wc = 4 * (Number(v.c) || 0), wp = 4 * (Number(v.p) || 0), wg = 9 * (Number(v.g) || 0), s = wc + wp + wg; if (s > 0) return (wc * f.carbo + wp * f.proteina + wg * f.grasso) / s; }
    return f.kcal;
  }
  /* Grammi di Giada per un ingrediente: pesato oppure stima "a occhio" dell'alimento */
  const grammiG = (x, al) => x.occhio ? (x.g != null ? Number(x.g) : Number(al && al.occhio) || 0) : Number(x.g) || 0;

  /* Preparazioni fatte in casa: una ricetta di tipo "preparazione" diventa un alimento "virtuale" con id "ric:<id ricetta>",
     valori per 100 g (se c'è il peso finale) e/o per pezzo (se ci sono i pezzi), calcolati dai suoi ingredienti */
  const MAX_PROF = 4;
  const preparazioniRic = () => ricette.filter(r => r.tipo === "preparazione");
  const dividi = (m, k) => ({ kcal: m.kcal / k, p: m.p / k, c: m.c / k, g: m.g / k });
  function valoriPreparazione(r, prof = 0) {
    const tot = macroDi(righeRicetta(r, prof + 1), "G");
    const peso = Number((r.resa || {}).peso) || 0, pz0 = Number((r.resa || {}).pezzi) || 0;
    /* v0.37.0 · senza pezzi né peso: la ricetta intera vale 1 "dose" (nelle altre ricette: 1 = tutta, 0,5 = metà) */
    const senzaResa = !peso && !pz0, pezzi = senzaResa ? 1 : pz0;
    return { tot, peso, pezzi, senzaResa, per100: peso ? dividi(tot, peso / 100) : null, perPezzo: pezzi ? dividi(tot, pezzi) : null, pesoPezzo: peso && pz0 ? peso / pz0 : null };
  }
  function alimentoDaRicetta(r, prof = 0) {
    const v = valoriPreparazione(r, prof), b = v.per100;
    return { id: "ric:" + r.id, ricId: r.id, nome: r.nome + " (fatto in casa)", gruppo: "Fatti in casa", stato: "—", prep: true,
      kcal: b ? b.kcal : null, p: b ? b.p : null, c: b ? b.c : null, g: b ? b.g : null, perPezzo: v.perPezzo, pesoPezzo: v.pesoPezzo, valori: v, unitaPz: v.senzaResa ? "dose" : "pz" };
  }
  /* Voce dei Fatti in casa collegata a una ricetta: valori della ricetta dell'ultima infornata */
  function alimentoDaFatto(p, prof = 0) {
    const r = p && p.ricId && ricette.find(x => x.id === p.ricId && x.tipo === "preparazione");
    if (!r) return null;
    return Object.assign(alimentoDaRicetta(r, prof), { id: "prep:" + p.id, nome: p.nome + " (fatto in casa)", daDispensa: true, qtaTesto: fmtQta(p), ricNome: r.nome });
  }
  function trovaAlimento(id, prof = 0) {
    if (!id) return null;
    if (String(id).startsWith("prep:")) return prof > MAX_PROF ? null : alimentoDaFatto(prep.find(x => x.id === String(id).slice(5)), prof);
    if (String(id).startsWith("ric:")) {
      if (prof > MAX_PROF) return null;
      const r = ricette.find(x => x.id === String(id).slice(4));
      return r && r.tipo === "preparazione" ? alimentoDaRicetta(r, prof) : null;
    }
    return alimenti.find(a => a.id === id) || null;
  }
  const alimentiPiuPrep = () => prep.map(p => alimentoDaFatto(p)).filter(Boolean).concat(preparazioniRic().map(r => alimentoDaRicetta(r)), alimenti);
  /* Come si misura un alimento: "g", "pz" o tutte e due (preparazioni con pezzi, alimenti con il peso di un pezzo, es. uova) */
  const uPz = al => (al && al.unitaPz) || "pz";
  const pesoPezzoAl = al => al && !al.prep && Number(al.pesoPezzo) > 0 ? Number(al.pesoPezzo) : 0;
  const unitaPossibili = al => !al ? ["g"] : !al.prep ? (pesoPezzoAl(al) ? ["g", "pz"] : ["g"]) : [al.kcal != null ? "g" : null, al.perPezzo ? "pz" : null].filter(Boolean);
  /* Accanto ai grammi di un alimento che ha il peso di un pezzo: "≈ 1 pz" (al mezzo pezzo) */
  const circaPz = (al, g, pz) => { const pp = pesoPezzoAl(al); if (pz || !pp || !g) return ""; const n = Math.round(g / pp * 2) / 2; return ` (≈ ${(n || 0.5).toLocaleString("it-IT")} pz)`; };

  function righeRicetta(r, prof = 0) {
    return (r.ingr || []).map(x => {
      const al = trovaAlimento(x.alimId, prof);
      const pz = !!x.pz;
      const g = pz ? Number(x.g) || 0 : grammiG(x, al);
      const f = fattoreAlimento(al);
      /* a pezzi: preparazioni al mezzo pezzo, alimenti (uova…) al pezzo intero */
      const gF = x.occhio ? g : x.gF != null && Number.isFinite(Number(x.gF)) ? Number(x.gF) : pz ? (al && !al.prep ? (g ? Math.max(1, Math.round(g * f)) : 0) : uPz(al) === "dose" ? Math.round(g * f * 100) / 100 : Math.round(g * f * 2) / 2) : arrotF(g * f);
      return { x, al, nome: al ? al.nome : (x.nome || "ingrediente eliminato"), g, gF, occhio: !!x.occhio, pz };
    });
  }
  /* Valori di una quantità di un alimento (g oppure pezzi); null se non si può calcolare */
  function valoriQuantita(al, q, pz) {
    if (!al || !q) return null;
    if (pz) {
      if (al.perPezzo) return dividi(al.perPezzo, 1 / q);
      const pp = pesoPezzoAl(al);
      if (pp && al.kcal != null) return valoriQuantita(al, q * pp, false);
      return null;
    }
    if (al.kcal == null) return al.perPezzo && al.pesoPezzo ? dividi(al.perPezzo, al.pesoPezzo / q) : null;
    return { kcal: (al.kcal || 0) * q / 100, p: (al.p || 0) * q / 100, c: (al.c || 0) * q / 100, g: (al.g || 0) * q / 100 };
  }
  function macroDi(righe, chi) {
    const t = { kcal: 0, p: 0, c: 0, g: 0, mancanti: 0 };
    righe.forEach(r => {
      const q = chi === "F" ? r.gF : r.g;
      if (!r.al) { t.mancanti++; return; }
      if (!q) { if (r.occhio) t.mancanti++; return; }
      const v = valoriQuantita(r.al, q, r.pz);
      if (!v) { t.mancanti++; return; }
      t.kcal += v.kcal; t.p += v.p; t.c += v.c; t.g += v.g;
    });
    return t;
  }
  const macroTesto = m => `<span class="m"><b>${Math.round(m.kcal)}</b> kcal · P ${Math.round(m.p)} · C ${Math.round(m.c)} · G ${Math.round(m.g)}</span>`;

  async function assicuraConfigRicette() {
    if (configRicette) return;
    try { await salvaConfigRicette(JSON.parse(JSON.stringify(CONFIG_RICETTE_BASE))); } catch (e) { errore(e); }
  }

  function stelle(n) { n = Number(n) || 0; return n ? "★".repeat(n) + "☆".repeat(5 - n) : ""; }

  function rigaRicetta(r) {
    const prepR = r.tipo === "preparazione";
    const vp = prepR ? valoriPreparazione(r) : null;
    const m = prepR ? (vp.perPezzo || vp.per100 || { kcal: 0 }) : macroDi(righeRicetta(r), "G"), t = tempoTotale(r);
    const sub = sottoDi(r);
    return `<div class="riga"><div class="info"><button class="apri" data-ric="${r.id}"><div class="nome">${esc(r.nome)}</div>
      <div class="sotto">${statoTag(r)}${r.voto ? `<span class="voto">${stelle(r.voto)}</span>` : ""}${sub && !catAperta ? `<span>${esc(sub.nome)}</span>` : ""}${t ? `<span>⏱ ${minTesto(t)}</span>` : ""}${prepR ? `<span class="tag casa">preparazione</span>` : ""}${m.kcal ? `<span>${Math.round(m.kcal)} kcal${prepR ? (vp.senzaResa ? " tutta" : vp.perPezzo ? " a pezzo" : " / 100 g") : ""}</span>` : ""}${(r.etichette || []).slice(0, 2).map(id => nomeEtichetta(id) ? `<span class="tag">${esc(nomeEtichetta(id))}</span>` : "").join("")}</div></button></div></div>`;
  }

  /* v0.26.0: Ricette ha due linguette — Ricette e Ingredienti (il catalogo degli alimenti, prima in Dispensa) */
  let vistaRic = "ricette", cercaIngr = "";
  function renderIngredienti(tab) {
    view.innerHTML = tab + `<input class="cerca" id="cercaIngr" type="search" placeholder="Cerca un ingrediente…" value="${esc(cercaIngr)}" autocomplete="off"><div id="elencoIngr"></div>`;
    $("#cercaIngr").oninput = e => { cercaIngr = e.target.value; renderAlimenti($("#elencoIngr"), cercaIngr); };
    renderAlimenti($("#elencoIngr"), cercaIngr);
  }
  function renderRicette() {
    const tab = `<div class="scelta tab-ric" id="tabRic"><button type="button" data-v="ricette">Ricette</button><button type="button" data-v="ingredienti">Ingredienti</button></div>`;
    const collegaTab = () => { const t = $("#tabRic"); if (t) scelta(t, vistaRic, v => { vistaRic = v; catAperta = null; render(); window.scrollTo(0, 0); }); };
    if (vistaRic === "ingredienti") { renderIngredienti(tab); collegaTab(); return; }
    if (!configRicette) assicuraConfigRicette();
    const cfg = cfgRic();
    const q = cercaRicette.trim().toLowerCase();
    const passaFiltro = r => (!filtroEtichetta || (filtroEtichetta.startsWith("stato:") ? r.stato === filtroEtichetta.slice(6) : (r.etichette || []).includes(filtroEtichetta))) &&
      (!q || (r.nome || "").toLowerCase().includes(q) || righeRicetta(r).some(x => x.nome.toLowerCase().includes(q)));
    const ordina = l => l.sort((a, b) => (b.voto || 0) - (a.voto || 0) || (a.nome || "").localeCompare(b.nome || "", "it"));
    const testa = `<input class="cerca" id="cercaRic" type="search" placeholder="Cerca una ricetta o un ingrediente…" value="${esc(cercaRicette)}" autocomplete="off">
      <div class="chips" id="chipsEt"><button class="chip" data-v="">Tutte</button>${Object.entries(STATI_RIC).map(([k, [e, n]]) => { const c = ricette.filter(r => r.stato === k).length; return c ? `<button class="chip" data-v="stato:${k}">${e} ${esc(n)}<span class="n">${c}</span></button>` : ""; }).join("")}${cfg.etichette.map(e => `<button class="chip" data-v="${e.id}">${esc(e.nome)}</button>`).join("")}</div>`;
    if (catAperta) {
      const cat = catAperta === "_senza" ? { id: "_senza", nome: "Senza categoria", sub: [] } : cfg.categorie.find(c => c.id === catAperta);
      if (!cat) { catAperta = null; return renderRicette(); }
      const mie = ricette.filter(r => (cat.id === "_senza" ? !categoriaDi(r) : r.catId === cat.id) && passaFiltro(r));
      const gruppi = [...(cat.sub || []).map(s => [s.nome, mie.filter(r => r.subId === s.id)]), ["Altre", mie.filter(r => !(cat.sub || []).some(s => s.id === r.subId))]].filter(([, l]) => l.length);
      view.innerHTML = `<div class="sett-nav" style="justify-content:flex-start;gap:12px"><button id="indietro" aria-label="Indietro">‹</button><b>${esc(cat.nome)}</b></div>${testa}
        ${gruppi.length ? gruppi.map(([n, l]) => `<h2 class="gruppo">${esc(n)}</h2><div class="lista">${ordina(l).map(rigaRicetta).join("")}</div>`).join("")
          : `<div class="vuoto">${q || filtroEtichetta ? "Nessuna ricetta trovata qui." : "Ancora nessuna ricetta in questa categoria. Premi + per aggiungerne una."}</div>`}`;
      $("#indietro").onclick = () => { catAperta = null; render(); };
    } else if (q || filtroEtichetta) {
      const trov = ordina(ricette.filter(passaFiltro));
      view.innerHTML = tab + testa + (trov.length ? `<div class="lista" style="margin-top:8px">${trov.map(rigaRicetta).join("")}</div>` : `<div class="vuoto">Nessuna ricetta trovata.</div>`);
    } else {
      view.innerHTML = tab + testa + `<div class="cat-testa"><h2 class="gruppo">Categorie</h2><button type="button" class="btn piccolo cat-piu" id="gestisciCat" aria-label="Categorie ed etichette" title="Categorie ed etichette">+</button></div><div class="griglia">${cfg.categorie.map((c, i) => {
          const n = ricette.filter(r => r.catId === c.id).length;
          return `<button class="sch-card" data-cat="${c.id}" style="background:${COLORI_SCH[i % COLORI_SCH.length]}">
            <span class="sch-nome">${esc(c.nome)}</span><span class="sch-info">${n ? `${n} ${n === 1 ? "ricetta" : "ricette"}` : "nessuna ricetta"}</span></button>`;
        }).join("")}${ricette.some(r => !categoriaDi(r)) ? `<button class="sch-card" data-cat="_senza" style="background:#eee"><span class="sch-nome">Senza categoria</span><span class="sch-info">${ricette.filter(r => !categoriaDi(r)).length} da spostare</span></button>` : ""}</div>
        ${!ricette.length ? `<p class="muted small centro" style="margin:12px 6px">Premi + in basso per scrivere la tua prima ricetta o importarla da Claude.</p>` : ""}`;
      view.querySelectorAll("[data-cat]").forEach(b => b.onclick = () => { catAperta = b.dataset.cat; render(); window.scrollTo(0, 0); });
      $("#gestisciCat").onclick = gestisciCategorie;
    }
    const cr = $("#cercaRic");
    cr.oninput = () => { cercaRicette = cr.value; const pos = cr.selectionStart; renderRicette(); const n = $("#cercaRic"); n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) {} };
    scelta($("#chipsEt"), filtroEtichetta, v => { filtroEtichetta = v; renderRicette(); });
    view.querySelectorAll("[data-ric]").forEach(b => b.onclick = () => vediRicetta(ricette.find(r => r.id === b.dataset.ric)));
    collegaTab();
  }

  function vediRicetta(r) {
    if (!r) return;
    const righe = righeRicetta(r), mG = macroDi(righe, "G"), mF = macroDi(righe, "F");
    const prepR = r.tipo === "preparazione", vp = prepR ? valoriPreparazione(r) : null;
    const cat = categoriaDi(r), sub = sottoDi(r), t = r.tempi || {};
    const tempi = [["Preparazione", t.prep], ["Riposo", t.riposo], ["Cottura", t.cottura]].filter(([, m]) => Number(m));
    apriScheda(`
      <h3>${esc(r.nome)}</h3>
      <p class="muted small" style="margin:-6px 0 8px">${esc([cat && cat.nome, sub && sub.nome].filter(Boolean).join(" › ") || "Senza categoria")}</p>
      ${r.voto || r.stato ? `<p style="margin:0 0 8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">${r.voto ? `<span class="voto" style="font-size:1.2rem">${stelle(r.voto)}</span>` : ""}${statoTag(r)}</p>` : ""}
      ${(r.etichette || []).length ? `<div class="sotto" style="margin-bottom:8px">${r.etichette.map(id => nomeEtichetta(id) ? `<span class="tag">${esc(nomeEtichetta(id))}</span>` : "").join(" ")}</div>` : ""}
      ${tempi.length ? `<p class="small" style="margin:0 0 10px">⏱ ${tempi.map(([n, m]) => `${n} ${minTesto(m)}`).join(" · ")}${tempi.length > 1 ? ` · <b>totale ${minTesto(tempoTotale(r))}</b>` : ""}</p>` : ""}
      ${prepR ? `<p class="small" style="margin:0 0 8px">🧺 Preparazione · ${vp.senzaResa ? "senza resa: nelle altre ricette si usa a dosi (1 = tutta, 0,5 = metà)" : "rende " + [vp.pezzi ? vp.pezzi + " pezzi" : "", vp.peso ? vp.peso + " g" : ""].filter(Boolean).join(" · ")}</p>` : ""}
      <div class="macro-box">${prepR ? htmlValoriPrep(vp) : `<div><span>Giada</span>${macroTesto(mG)}</div><div><span>Francesco</span>${macroTesto(mF)}</div>`}
        ${mG.mancanti ? `<p class="muted small" style="margin:4px 0 0">${mG.mancanti} ingredient${mG.mancanti === 1 ? "e" : "i"} senza grammi o senza valori: non contano nel totale.</p>` : ""}</div>
      <div class="ingr-testa"><h2 class="gruppo">Ingredienti</h2>${prepR ? "" : `<div class="scelta mini" id="viVista"><button type="button" data-v="cucinare">Da cucinare</button><button type="button" data-v="porzione">A porzione</button></div>`}</div>
      <div id="viIngr"></div>
      ${(r.passaggi || []).length ? `<h2 class="gruppo">Procedimento</h2><ol class="passi">${r.passaggi.map(p => `<li>${esc(p)}</li>`).join("")}</ol>` : ""}
      ${r.abbinamenti ? `<h2 class="gruppo">Possibili abbinamenti</h2><p style="white-space:pre-wrap;margin:0">${esc(r.abbinamenti)}</p>` : ""}
      ${r.note ? `<h2 class="gruppo">Note</h2><p style="white-space:pre-wrap;margin:0">${esc(r.note)}</p>` : ""}
      ${htmlProve(r)}
      <button class="btn" id="rProva" style="width:100%;margin-top:14px">✍️ L'ho cucinata: segna la prova</button>
      <div class="azioni"><button class="btn" id="rDup">Duplica</button><button class="btn" id="rSposta">Sposta</button><button class="btn primario" id="rMod">Modifica</button></div>`, (s, chiudi) => {
      $("#rMod", s).onclick = () => { chiudi(); formRicetta(r); };
      $("#rProva", s).onclick = () => formProva(r, nr => { chiudi(); setTimeout(() => vediRicetta(ricette.find(x => x.id === nr.id) || nr), 60); });
      $("#rDup", s).onclick = () => { chiudi(); formRicetta(Object.assign(JSON.parse(JSON.stringify(stripId(r))), { nome: r.nome + " (copia)", voto: 0, prove: [], stato: null }), true); };
      $("#rSposta", s).onclick = () => { chiudi(); spostaRicetta(r); };
      /* v0.32.0 — ingredienti "da cucinare": totali per le porzioni scelte (piatti) o per la dose (preparazioni), con le spunte */
      let vistaI = "cucinare", nG = 2, nF = 2, molt = 1;
      const spunte = new Set();
      const num1 = n => String(Math.round(n * 10) / 10).replace(".", ",");
      const disegnaI = () => {
        const box = $("#viIngr", s);
        const riga = (x, i, quant) => `<div class="riga${spunte.has(i) ? " spuntato" : ""}" data-spunta="${i}"><div class="info"><div class="nome" style="white-space:normal">${esc(x.nome)}${x.x.nota ? ` <span class="muted small">${esc(x.x.nota)}</span>` : ""}</div><div class="sotto">${quant}</div></div>${x.al && x.al.ricId && ricette.some(y => y.id === x.al.ricId) ? `<button type="button" class="btn piccolo apri-ric" data-apriric="${x.al.ricId}">Apri ›</button>` : ""}${vistaI === "cucinare" || prepR ? `<span class="spunta-ingr" aria-hidden="true">${spunte.has(i) ? "✓" : ""}</span>` : ""}</div>`;
        let testa = "", righeH = "";
        if (prepR) {
          const resa = [vp.senzaResa ? `${num1(molt)} ${molt === 1 ? "dose" : "dosi"}` : vp.pezzi ? `${num1(vp.pezzi * molt)} pezzi` : "", vp.peso ? `${nInt(vp.peso * molt)} g` : ""].filter(Boolean).join(" · ");
          testa = `<div class="dose-barra"><span class="small">Dose</span><div class="scelta mini" id="viMolt">${[0.5, 1, 1.5, 2, 3].map(m => `<button type="button" data-v="${m}">${m === 0.5 ? "½" : "×" + num1(m)}</button>`).join("")}</div></div><p class="small muted" style="margin:2px 4px 6px">Rende ${resa}</p>`;
          righeH = righe.map((x, i) => riga(x, i, x.occhio ? `<span class="tag casa">a occhio${x.g ? ` · ~${arrot(x.g * molt)} g` : ""}</span>` : `<span class="tag">${x.pz ? num1(Math.round(x.g * molt * 2) / 2) + " " + uPz(x.al) : arrot(x.g * molt) + " g"}${x.pz ? "" : circaPz(x.al, arrot(x.g * molt), false)}</span>`)).join("");
        } else if (vistaI === "cucinare") {
          testa = `<div class="porz-barra"><span>Giada</span>${contaH("viG", nG)}<span>Francesco</span>${contaH("viF", nF)}</div>
            <div class="scelta mini porz-veloci" id="viVeloci"><button type="button" data-v="1">Solo cena (1 + 1)</button><button type="button" data-v="2">Cena + pranzo (2 + 2)</button></div>`;
          righeH = righe.map((x, i) => {
            if (x.occhio) return riga(x, i, `<span class="tag casa">a occhio${x.g ? ` · ~${arrot(x.g * (nG + nF))} g in tutto` : ""}</span>`);
            const tot = x.pz ? (uPz(x.al) === "dose" ? Math.round((nG * x.g + nF * x.gF) * 100) / 100 : Math.round((nG * x.g + nF * x.gF) * 2) / 2) : arrot(nG * x.g + nF * x.gF);
            return riga(x, i, `<span class="tag forte">${x.pz ? num1(tot) + " " + uPz(x.al) : tot + " g"}${x.pz ? "" : circaPz(x.al, tot, false)}</span><span class="muted small">G ${num1(x.g)} · F ${num1(x.gF)} ${x.pz ? uPz(x.al) : "g"} a porzione</span>`);
          }).join("");
        } else {
          righeH = righe.map((x, i) => riga(x, i, x.occhio ? `<span class="tag casa">a occhio${x.g ? ` · ~${x.g} g` : ""}</span>` : `<span class="tag">G ${String(x.g).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"}${circaPz(x.al, x.g, x.pz)}</span><span class="tag casa">F ${String(x.gF).replace(".", ",")} ${x.pz ? uPz(x.al) : "g"}${circaPz(x.al, x.gF, x.pz)}</span>`)).join("");
        }
        box.innerHTML = testa + `<div class="lista" style="box-shadow:none;background:#F6F1E8">${righeH || `<div class="riga muted">Nessun ingrediente</div>`}</div>` + (spunte.size && (vistaI === "cucinare" || prepR) ? `<p class="small muted" style="margin:6px 4px 0">${spunte.size} di ${righe.length} pronti · <button type="button" class="link" id="viAzzera">azzera</button></p>` : "");
        if ($("#viMolt", box)) scelta($("#viMolt", box), String(molt), v => { molt = Number(v); disegnaI(); });
        if ($("#viVeloci", box)) box.querySelectorAll("#viVeloci button").forEach(b => { b.setAttribute("aria-pressed", String(nG === nF && String(nG) === b.dataset.v)); b.onclick = () => { nG = nF = Number(b.dataset.v); disegnaI(); }; });
        box.querySelectorAll("[data-conta]").forEach(b => b.onclick = () => { const [chi, d] = b.dataset.conta.split(":"); if (chi === "viG") nG = Math.max(0, nG + Number(d)); else nF = Math.max(0, nF + Number(d)); disegnaI(); });
        if (vistaI === "cucinare" || prepR) box.querySelectorAll("[data-spunta]").forEach(el => el.onclick = () => { const i = Number(el.dataset.spunta); if (spunte.has(i)) spunte.delete(i); else spunte.add(i); disegnaI(); });
        const az = $("#viAzzera", box); if (az) az.onclick = e => { e.stopPropagation(); spunte.clear(); disegnaI(); };
        box.querySelectorAll("[data-apriric]").forEach(b => b.onclick = e => { e.stopPropagation(); vediRicetta(ricette.find(y => y.id === b.dataset.apriric)); });
      };
      const contaH = (id, v) => `<div class="contatore piccolo"><button type="button" data-conta="${id}:-1" aria-label="Una porzione in meno">−</button><span class="val">${v}</span><button type="button" data-conta="${id}:1" aria-label="Una porzione in più">+</button></div>`;
      if ($("#viVista", s)) scelta($("#viVista", s), vistaI, v => { vistaI = v; disegnaI(); });
      disegnaI();
    });
  }

  /* Scelta categoria › sottocategoria come elenco di pulsanti */
  function htmlCategorie(catId, subId) {
    return cfgRic().categorie.map(c => `<div class="cat-blocco"><button type="button" class="cat-btn${c.id === catId && !subId ? " on" : ""}" data-c="${c.id}" data-s="">${esc(c.nome)}</button>
      ${(c.sub || []).map(sb => `<button type="button" class="sub-btn${c.id === catId && sb.id === subId ? " on" : ""}" data-c="${c.id}" data-s="${sb.id}">${esc(sb.nome)}</button>`).join("")}</div>`).join("");
  }
  function spostaRicetta(r) {
    apriScheda(`<h3>Sposta “${esc(r.nome)}”</h3><p class="muted small" style="margin:-6px 0 10px">Tocca la categoria o la sottocategoria.</p><div id="spCat">${htmlCategorie(r.catId, r.subId)}</div>
      <div class="azioni"><button class="btn" id="spAnnulla">Annulla</button></div>`, (s, chiudi) => {
      $("#spAnnulla", s).onclick = chiudi;
      s.querySelectorAll("[data-c]").forEach(b => b.onclick = async () => {
        try { await store.collection("ricette").doc(r.id).update({ catId: b.dataset.c, subId: b.dataset.s || null }); chiudi(); toast("Spostata"); } catch (e) { errore(e); }
      });
    });
  }

  function formRicetta(r, copia = false, onSalvata = null) {
    const nuovo = !r || copia || !r.id;
    const cfg = cfgRic();
    const d = JSON.parse(JSON.stringify(Object.assign({ nome: "", tipo: catAperta === "basi" ? "preparazione" : "piatto", resa: {}, catId: (catAperta !== "_senza" && catAperta) || (cfg.categorie[0] || {}).id || null, subId: null, etichette: [], tempi: {}, ingr: [], passaggi: [], abbinamenti: "", note: "", voto: 0 }, r || {})));
    let tipo = d.tipo === "preparazione" ? "preparazione" : "piatto";
    let catId = d.catId, subId = d.subId, etichette = d.etichette || [], ingr = d.ingr || [], passaggi = d.passaggi.length ? d.passaggi : [""], voto = Number(d.voto) || 0;
    apriScheda(`
      <h3>${nuovo ? (copia ? "Copia della ricetta" : "Nuova ricetta") : "Modifica ricetta"}</h3>
      <div class="scelta" id="rTipo" style="margin-bottom:10px"><button type="button" data-v="piatto">Piatto</button><button type="button" data-v="preparazione">Preparazione</button></div>
      <label class="campo"><span>Nome</span><input id="rNome" value="${esc(d.nome)}" placeholder="es. Pasta zucca e ceci" autocomplete="off"></label>
      <div class="campo"><span>Categoria</span><div id="rCat"></div><div class="due-btn" style="margin-top:6px"><button type="button" class="btn piccolo" id="rCatNuova">+ Categoria</button><button type="button" class="btn piccolo" id="rSubNuova">+ Sottocategoria</button></div></div>
      <div class="campo" id="rResa"><span>Quanto rende (facoltativo: senza, la usi a dosi)</span><div class="due">
        <label><small class="muted">Pezzi</small><input id="rPezzi" inputmode="numeric" value="${esc((d.resa || {}).pezzi || "")}" placeholder="es. 12"></label>
        <label><small class="muted">Peso finale (g, dopo la cottura)</small><input id="rPeso" inputmode="numeric" value="${esc((d.resa || {}).peso || "")}" placeholder="es. 840"></label></div></div>
      <div class="campo"><span id="rIngrTit">Ingredienti · una porzione di Giada</span>
        <p class="muted small" id="rIngrSub" style="margin:0 0 6px">I grammi di Francesco li calcola l'app. Pesi a crudo.</p>
        <div id="rIngrEd"></div>
        <div class="due-btn"><button type="button" class="btn" id="rAggIngr">+ Ingrediente</button><button type="button" class="btn" id="rAggRic">+ Ricetta</button></div>
        <div class="macro-box" id="rMacro" style="margin-top:10px"></div></div>
      <div class="campo"><span>Tempi (minuti)</span><div class="tre">
        <label><small>Preparazione</small><input id="tPrep" inputmode="numeric" value="${esc(d.tempi.prep || "")}" placeholder="0"></label>
        <label><small>Riposo</small><input id="tRiposo" inputmode="numeric" value="${esc(d.tempi.riposo || "")}" placeholder="0"></label>
        <label><small>Cottura</small><input id="tCottura" inputmode="numeric" value="${esc(d.tempi.cottura || "")}" placeholder="0"></label></div></div>
      <div class="campo"><span>Etichette</span><div class="scelta-multi" id="rEt"></div></div>
      <div class="campo"><span>Procedimento</span><div id="rPassi"></div><button type="button" class="btn" id="rAggPasso" style="width:100%;margin-top:6px">+ Passaggio</button></div>
      <label class="campo"><span>Possibili abbinamenti (idee da provare)</span><textarea id="rAbb" rows="2" placeholder="es. con zucchine al posto della zucca; con salsiccia">${esc(d.abbinamenti)}</textarea></label>
      <label class="campo"><span>Note</span><textarea id="rNote" rows="2" placeholder="cosa cambiare la prossima volta">${esc(d.note)}</textarea></label>
      <div class="campo"><span>Stato</span><div class="scelta piccola" id="rStato">${Object.entries(STATI_RIC).map(([k, [e, n]]) => `<button type="button" data-v="${k}">${e} ${n}</button>`).join("")}<button type="button" data-v="">—</button></div></div>
      <div class="campo"><span>Voto</span><div class="stelle" id="rVoto">${[1, 2, 3, 4, 5].map(i => `<button type="button" data-v="${i}">★</button>`).join("")}</div></div>
      <div class="azioni">
        ${nuovo ? `<button class="btn" id="rAnnulla">Annulla</button>` : `<button class="btn pericolo" id="rElimina">Elimina</button>`}
        <button class="btn primario" id="rSalva">Salva</button>
      </div>`, (s, chiudi) => {
      const disegnaCat = () => {
        $("#rCat", s).innerHTML = htmlCategorie(catId, subId);
        s.querySelectorAll("#rCat [data-c]").forEach(b => b.onclick = () => { catId = b.dataset.c; subId = b.dataset.s || null; disegnaCat(); });
      };
      disegnaCat();
      /* v0.37.0 · nuova categoria o sottocategoria senza uscire dalla ricetta: si salva subito e si sceglie */
      const nuovaCat = async sub => {
        const c = JSON.parse(JSON.stringify(cfgRic())), k = sub && c.categorie.find(x => x.id === catId);
        if (sub && !k) { toast("Scegli prima la categoria"); return; }
        const n = (prompt(sub ? `Nome della sottocategoria di “${k.nome}”` : "Nome della nuova categoria") || "").trim(); if (!n) return;
        if (sub) {
          let sb = (k.sub || []).find(x => x.nome.toLowerCase() === n.toLowerCase());
          if (!sb) { sb = { id: nuovoIdBreve(), nome: n }; (k.sub = k.sub || []).push(sb); try { await salvaConfigRicette(c); } catch (e) { errore(e); return; } }
          subId = sb.id;
        } else {
          let nk = c.categorie.find(x => x.nome.toLowerCase() === n.toLowerCase());
          if (!nk) { nk = { id: nuovoIdBreve(), nome: n, sub: [] }; c.categorie.push(nk); try { await salvaConfigRicette(c); } catch (e) { errore(e); return; } }
          catId = nk.id; subId = null;
        }
        disegnaCat(); toast(sub ? "Sottocategoria aggiunta" : "Categoria aggiunta");
      };
      $("#rCatNuova", s).onclick = () => nuovaCat(false);
      $("#rSubNuova", s).onclick = () => nuovaCat(true);
      const disegnaEt = () => {
        $("#rEt", s).innerHTML = cfgRic().etichette.map(e => `<button type="button" class="${etichette.includes(e.id) ? "on" : ""}" data-e="${e.id}">${esc(e.nome)}</button>`).join("") + `<button type="button" class="nuova" id="rEtNuova">+ Etichetta</button>`;
        s.querySelectorAll("#rEt [data-e]").forEach(b => b.onclick = () => { const id = b.dataset.e; etichette = etichette.includes(id) ? etichette.filter(x => x !== id) : etichette.concat(id); disegnaEt(); });
        $("#rEtNuova", s).onclick = async () => {
          const n = (prompt("Nome della nuova etichetta") || "").trim(); if (!n) return;
          const c = JSON.parse(JSON.stringify(cfgRic()));
          let e = c.etichette.find(x => x.nome.toLowerCase() === n.toLowerCase());
          if (!e) { e = { id: nuovoIdBreve(), nome: n }; c.etichette.push(e); try { await salvaConfigRicette(c); } catch (err) { errore(err); return; } }
          if (!etichette.includes(e.id)) etichette.push(e.id);
          disegnaEt();
        };
      };
      disegnaEt();
      const resaOra = () => ({ pezzi: parseInt($("#rPezzi", s).value, 10) || null, peso: parseInt($("#rPeso", s).value, 10) || null });
      let pastoRif = d.pasto === "pranzo" ? "pranzo" : "cena";
      const ed = editorIngredienti(s, ingr, { lista: "#rIngrEd", macro: "#rMacro", agg: "#rAggIngr", aggRic: "#rAggRic", totali: true, porzioni: { nG: 2, nF: 2 }, escludi: !nuovo && r ? r.id : null, modo: () => tipo, resa: resaOra, pasto: () => pastoRif, cambiaPasto: v => { pastoRif = v; } });
      const leggiIngr = ed.leggi;
      const disegnaTipo = () => {
        const prep = tipo === "preparazione";
        $("#rResa", s).hidden = !prep;
        $("#rIngrTit", s).textContent = prep ? "Ingredienti · tutta la ricetta" : "Ingredienti · una porzione di Giada";
        $("#rIngrSub", s).textContent = prep ? "Le dosi intere che usi. Diventerà un ingrediente “fatto in casa” da usare in colazione, snack e altre ricette." : "I grammi di Francesco li calcola l'app. Pesi a crudo.";
        $("#rNome", s).placeholder = prep ? "es. Muffin alla banana" : "es. Pasta zucca e ceci";
        ed.ridisegna();
      };
      scelta($("#rTipo", s), tipo, v => { tipo = v; disegnaTipo(); });
      $("#rPezzi", s).oninput = ed.ridisegna; $("#rPeso", s).oninput = ed.ridisegna;
      disegnaTipo();
      const leggiPassi = () => { passaggi = [...s.querySelectorAll("#rPassi textarea")].map(t => t.value); };
      const disegnaPassi = () => {
        $("#rPassi", s).innerHTML = passaggi.map((p, i) => `<div class="passo-ed"><span class="n">${i + 1}</span><textarea rows="2" placeholder="${i === 0 ? "es. Soffriggi la cipolla" : "passaggio successivo"}">${esc(p)}</textarea><button type="button" class="btn piccolo pericolo" data-via="${i}" aria-label="Togli">✕</button></div>`).join("");
        s.querySelectorAll("#rPassi [data-via]").forEach(b => b.onclick = () => { leggiPassi(); passaggi.splice(Number(b.dataset.via), 1); if (!passaggi.length) passaggi = [""]; disegnaPassi(); });
      };
      disegnaPassi();
      $("#rAggPasso", s).onclick = () => { leggiPassi(); passaggi.push(""); disegnaPassi(); const t = s.querySelectorAll("#rPassi textarea"); t[t.length - 1].focus(); };
      let stato = d.stato || "";
      scelta($("#rStato", s), stato, v => { stato = v; });
      const disegnaStelle = () => s.querySelectorAll("#rVoto button").forEach(b => b.classList.toggle("on", Number(b.dataset.v) <= voto));
      s.querySelectorAll("#rVoto button").forEach(b => b.onclick = () => { voto = voto === Number(b.dataset.v) ? 0 : Number(b.dataset.v); disegnaStelle(); });
      disegnaStelle();
      if (nuovo && !copia) setTimeout(() => $("#rNome", s).focus(), 60);
      const minuti = id => { const n = parseInt($(id, s).value, 10); return n > 0 ? n : null; };
      $("#rSalva", s).onclick = async () => {
        leggiIngr(); leggiPassi();
        const nome = $("#rNome", s).value.trim();
        if (!nome) { $("#rNome", s).focus(); toast("Dai un nome alla ricetta"); return; }
        if (ingr.some(x => x.g != null && (Number.isNaN(x.g) || x.g < 0))) { toast("Controlla i grammi: solo numeri"); return; }
        const resa = tipo === "preparazione" ? resaOra() : null;
        if (resa && !nuovo && ingr.some(x => x.alimId === "ric:" + r.id)) { toast("Una preparazione non può contenere sé stessa"); return; }
        const dati = { nome, tipo, resa, catId, subId: subId || null, etichette, ingr: ingr.map(x => Object.assign({ alimId: x.alimId, g: x.g, occhio: !!x.occhio }, x.pz ? { pz: true } : {}, x.gF != null && !x.occhio ? { gF: x.gF } : {})),
          tempi: { prep: minuti("#tPrep"), riposo: minuti("#tRiposo"), cottura: minuti("#tCottura") }, passaggi: passaggi.map(p => p.trim()).filter(Boolean),
          abbinamenti: $("#rAbb", s).value.trim(), note: $("#rNote", s).value.trim(), voto, stato: stato || null, prove: d.prove || [], pasto: tipo === "piatto" ? pastoRif : null, aggiornato: new Date().toISOString() };
        try {
          if (nuovo) await store.collection("ricette").add(Object.assign({ creato: dati.aggiornato }, dati));
          else await store.collection("ricette").doc(r.id).set(Object.assign({}, stripId(r), dati));
          chiudi(); toast("Ricetta salvata");
          if (onSalvata) onSalvata();
        } catch (e) { errore(e); }
      };
      if (nuovo) $("#rAnnulla", s).onclick = chiudi;
      else $("#rElimina", s).onclick = async () => { if (!confirm(`Eliminare "${r.nome}"?`)) return; try { await store.collection("ricette").doc(r.id).delete(); chiudi(); } catch (e) { errore(e); } };
    });
  }

  /* Editor degli ingredienti (ricetta o piatto del giorno): grammi, a occhio, togli, sostituisci, aggiungi, macro in tempo reale.
     ingr è modificato sul posto; sel = { lista, macro, agg } (selettori dentro la scheda s) */
  /* v0.31.0 — obiettivo di un pasto per una porzione: (obiettivo giornaliero − colazione e snack della routine) × 55% cena / 45% pranzo */
  function obiettivoPasto(chi, pasto) {
    const ob = obiettivi()[chi], r = routineMacro(chi), q = pasto === "pranzo" ? 0.45 : 0.55, o = {};
    MACRO_K.forEach(k => { o[k] = ob[k].map(v => Math.max(0, (v - (r.trovata ? r.t[k] : 0)) * q)); });
    return o;
  }
  function htmlConfrontoPasto(mG, mF, pasto) {
    const m = { G: mG, F: mF }, ob = { G: obiettivoPasto("G", pasto), F: obiettivoPasto("F", pasto) };
    /* v0.36.0 · stessa regola della Giornata: fascia indicativa ±10%, grigio sotto, verde ok, arancio sopra, scarto in parole */
    const stato = chi => fasciaGiorno({ mancano: [], tot: m[chi] }, ob[chi]);
    const scartoBreve = (v, [min, max]) => v > max ? `${nInt(v - max)} in più` : v < min ? `mancano ${nInt(min - v)}` : "nella fascia";
    const cella = (chi, k) => {
      const v = m[chi][k], [min, max] = ob[chi][k], scala = Math.max(v, max * 1.15) || 1, st = fasciaMacro(v, [min, max]);
      return `<td><div class="mb-et"><b>${nInt(v)}</b><small> su ${nInt(min)}–${nInt(max)}</small></div><div class="mb-tr"><i class="st-${st}" style="width:${Math.min(100, v / scala * 100).toFixed(1)}%"></i></div><div class="mb-fascia"><span style="left:${(min / scala * 100).toFixed(1)}%;width:${Math.max(2, (max - min) / scala * 100).toFixed(1)}%"></span></div><div class="mb-scarto f-${st}">${scartoBreve(v, [min, max])}</div></td>`;
    };
    const avanzo = chi => { const o = obiettivoPasto(chi, "pranzo"), med = mediaRange(o.kcal); return med ? Math.round(m[chi].kcal / med * 100) : 0; };
    return `<div class="obp-testa"><span>Confronto con l'obiettivo del pasto</span><div class="scelta mini" id="obpPasto"><button type="button" data-v="cena">Cena</button><button type="button" data-v="pranzo">Pranzo</button></div></div>
      <table class="obp-tab"><tr><th></th>${["G", "F"].map(chi => `<th><span class="pal f-${stato(chi)}" aria-hidden="true">${chi}</span> ${chi === "G" ? "Giada" : "Francesco"}</th>`).join("")}</tr>
      ${MACRO_K.map(k => `<tr><th>${k === "kcal" ? "kcal" : k.toUpperCase()}</th>${cella("G", k)}${cella("F", k)}</tr>`).join("")}</table>
      <p class="small muted obp-nota">Fascia indicativa: verde anche fuori di poco (±10%), grigio sotto, arancio sopra.</p>
      ${pasto === "cena" ? `<p class="small muted obp-nota">Avanzo a pranzo il giorno dopo (stessa porzione): Giada ${avanzo("G")}% · Francesco ${avanzo("F")}% delle kcal del pranzo</p>` : ""}
      ${mG.mancanti ? `<p class="small muted obp-nota">${mG.mancanti} ingredient${mG.mancanti === 1 ? "e" : "i"} senza grammi o senza valori: non contano.</p>` : ""}`;
  }
  function editorIngredienti(s, ingr, sel) {
    /* v0.38.0 · "Tutto il piatto": si scrivono le quantità totali per Giada × nG + Francesco × nF;
       l'app salva sempre la porzione di Giada, scelta in modo che il totale torni (Francesco in proporzione, come sempre) */
    const tot = { on: false, nG: (sel.porzioni && sel.porzioni.nG) || 2, nF: (sel.porzioni && sel.porzioni.nF) != null ? sel.porzioni.nF : 2 };
    const totRiga = x => { const r = righeRicetta({ ingr: [x] })[0]; return r.g * tot.nG + (r.occhio ? r.g : r.gF) * tot.nF; };
    const fmtTot = (v, pz) => pz ? String(Math.round(v * 100) / 100).replace(".", ",") : String(Math.round(v)).replace(".", ",");
    /* dal totale alla porzione: Giada in proporzione (fattore di Francesco); i grammi di Francesco si fissano (gF) così il totale torna esatto */
    const daTotale = (x, T) => {
      const al = trovaAlimento(x.alimId), f = x.occhio ? 1 : fattoreAlimento(al), passo = x.pz ? 0.01 : 0.1, arr = v => Math.round(v / passo) * passo;
      if (x.occhio) { const den = tot.nG + tot.nF; return { g: den ? arr(T / den) : null, gF: null }; }
      if (!tot.nF) return { g: tot.nG ? arr(T / tot.nG) : null, gF: null };
      if (!tot.nG) { const gF = arr(T / tot.nF); return { g: f ? arr(gF / f) : gF, gF }; }
      const g = arr(T / (tot.nG + tot.nF * f));
      return { g, gF: Math.max(0, arr((T - g * tot.nG) / tot.nF)) };
    };
    const totaliAttivi = () => tot.on && !(sel.modo && sel.modo() === "preparazione");
    const leggiIngr = () => s.querySelectorAll(sel.lista + " .ingr-ed").forEach(el => {
      const x = ingr[Number(el.dataset.i)], inp = $(".iG", el), v = inp.value.trim().replace(",", ".");
      if (totaliAttivi()) {
        if (inp.value === inp.dataset.orig) return;   // non toccato: resta com'era
        if (v === "") { x.g = null; delete x.gF; }
        else if (Number.isNaN(Number(v))) x.g = NaN;
        else { const d = daTotale(x, Number(v)); x.g = d.g; if (d.gF != null) x.gF = d.gF; else delete x.gF; }
        inp.dataset.orig = inp.value;
        return;
      }
      if (inp.value !== inp.dataset.orig) { delete x.gF; inp.dataset.orig = inp.value; }   // porzione di Giada cambiata a mano: Francesco torna automatico
      x.g = v === "" ? null : Number(v);
    });
    const prepMode = () => sel.modo && sel.modo() === "preparazione";
    const disegnaMacro = () => {
      leggiIngr();
      const righe = righeRicetta({ ingr }), mG = macroDi(righe, "G"), mF = macroDi(righe, "F");
      if (!righe.length) $(sel.macro, s).innerHTML = `<p class="muted small" style="margin:0">Aggiungi gli ingredienti: qui vedrai kcal e macro${prepMode() ? "" : " a porzione"}.</p>`;
      else if (prepMode()) $(sel.macro, s).innerHTML = htmlValoriPrep(Object.assign({ tot: mG }, resaValori(mG, sel.resa ? sel.resa() : {})));
      else if (sel.pasto) {
        $(sel.macro, s).innerHTML = htmlConfrontoPasto(mG, mF, sel.pasto());
        scelta($("#obpPasto", s), sel.pasto(), v => { sel.cambiaPasto(v); disegnaMacro(); });
      }
      else $(sel.macro, s).innerHTML = `<div><span>Giada</span>${macroTesto(mG)}</div><div><span>Francesco</span>${macroTesto(mF)}</div>`;
      s.querySelectorAll(sel.lista + " .ingr-ed").forEach(el => {
        const rr = righe[Number(el.dataset.i)], u = rr.pz ? uPz(rr.al) : "g";
        if (totaliAttivi()) { $(".iInfo", el).textContent = !rr.g ? (rr.occhio ? "a occhio: nessuna stima" : "scrivi il totale") : `a porzione: Giada ${String(Math.round(rr.g * 100) / 100).replace(".", ",")} ${u} · Francesco ${String(rr.gF).replace(".", ",")} ${u}${rr.occhio ? " (a occhio)" : ""}`; return; }
        $(".iInfo", el).textContent = rr.occhio ? (rr.g ? `stima ~${rr.g} g` : "nessuna stima: scrivi i grammi")
          : !rr.g ? (rr.pz ? (uPz(rr.al) === "dose" ? "scrivi la dose: 1 = tutta, 0,5 = metà" : "scrivi quanti pezzi") : "scrivi i grammi") : prepMode() ? circaPz(rr.al, rr.g, rr.pz).trim() : `Francesco ${rr.gF} ${u}${circaPz(rr.al, rr.g, rr.pz)}`;
      });
    };
    const testaModo = () => sel.totali && !prepMode() ? `<div class="qta-modo">
        <div class="scelta mini" data-qmodo><button type="button" data-v="g" aria-pressed="${!tot.on}">Porzione di Giada</button><button type="button" data-v="t" aria-pressed="${tot.on}">Tutto il piatto</button></div>
        ${tot.on ? `<div class="qta-porz"><div><span>Porzioni di Giada</span>${contatoreHtml("qtG", tot.nG)}</div><div><span>Porzioni di Francesco</span>${contatoreHtml("qtF", tot.nF)}</div></div><p class="muted small" style="margin:4px 2px 0">Scrivi le quantità che usi in tutto (es. il rotolo di sfoglia che hai): l'app calcola la porzione di Giada e di Francesco.</p>` : ""}
      </div>` : "";
    const disegnaIngr = () => {
      $(sel.lista, s).innerHTML = testaModo() + ingr.map((x, i) => {
        const al = trovaAlimento(x.alimId), up = unitaPossibili(al);
        const valT = totaliAttivi() && x.g != null && !Number.isNaN(x.g) ? fmtTot(totRiga(x), x.pz) : null;
        const valore = totaliAttivi() ? (valT == null ? "" : valT) : (x.g == null ? "" : String(Math.round(x.g * 100) / 100).replace(".", ","));
        return `<div class="ingr-ed" data-i="${i}">
          <button type="button" class="ingr-nome" title="Tocca per sostituire">${esc(al ? al.nome : (x.nome || "ingrediente eliminato"))} <span class="sw">⇄</span><small class="iInfo"></small></button>
          <input class="iG" inputmode="decimal" value="${esc(valore)}" data-orig="${esc(valore)}" placeholder="${totaliAttivi() ? "totale " : ""}${x.occhio ? "~ g" : x.pz ? uPz(al) : "g"}">
          ${al && (al.prep || up.includes("pz")) ? `<button type="button" class="btn piccolo iUnita"${up.length < 2 ? " disabled" : ""} title="grammi o pezzi">${x.pz ? uPz(al) : "g"}</button>` : ""}${al && al.prep ? "" : `<button type="button" class="btn piccolo iOcchio${x.occhio ? " on" : ""}" title="a occhio">👁</button>`}
          <button type="button" class="btn piccolo pericolo iVia" aria-label="Togli">✕</button></div>`;
      }).join("") || `<p class="muted small" style="margin:4px 0">Nessun ingrediente.</p>`;
      const qm = $(sel.lista + " [data-qmodo]", s);
      if (qm) {
        qm.querySelectorAll("button").forEach(b => b.onclick = () => { leggiIngr(); tot.on = b.dataset.v === "t"; disegnaIngr(); });
        $(sel.lista, s).querySelectorAll("[data-piu-c],[data-meno-c]").forEach(b => b.onclick = () => {
          leggiIngr();
          const id = b.dataset.piuC || b.dataset.menoC, d = b.dataset.piuC ? 1 : -1;
          if (id === "qtG") tot.nG = Math.max(0, tot.nG + d); else tot.nF = Math.max(0, tot.nF + d);
          if (!tot.nG && !tot.nF) tot.nG = 1;
          disegnaIngr();   // i totali si ricalcolano per le nuove porzioni; le porzioni a testa restano
        });
      }
      s.querySelectorAll(sel.lista + " .ingr-ed").forEach(el => {
        const i = Number(el.dataset.i);
        $(".iG", el).oninput = disegnaMacro;
        const bo = $(".iOcchio", el); if (bo) bo.onclick = () => { leggiIngr(); delete ingr[i].gF; ingr[i].occhio = !ingr[i].occhio; if (ingr[i].occhio) { ingr[i].g = null; ingr[i].pz = false; } disegnaIngr(); };
        const bu = $(".iUnita", el); if (bu) bu.onclick = () => {
          leggiIngr(); if (Number.isNaN(ingr[i].g)) ingr[i].g = null; delete ingr[i].gF; const x = ingr[i], pp = pesoPezzoAl(trovaAlimento(x.alimId)), g = Number(x.g) || 0;
          /* per gli alimenti con il peso a pezzo converto la quantità invece di cancellarla */
          x.g = pp && g ? (x.pz ? Math.round(g * pp) : Math.max(1, Math.round(g / pp))) : null;
          x.pz = !x.pz; x.occhio = false; disegnaIngr();
        };
        $(".iVia", el).onclick = () => { leggiIngr(); ingr.splice(i, 1); disegnaIngr(); };
        $(".ingr-nome", el).onclick = () => {
          leggiIngr();
          const al = trovaAlimento(ingr[i].alimId);
          scegliAlimento(al ? al.nome.split(/[ (]/)[0] : "", nuovo => {
            if (!nuovo) return;
            ingr[i].alimId = nuovo.id; delete ingr[i].gF;
            const up = unitaPossibili(nuovo);
            if (ingr[i].pz && !up.includes("pz")) { ingr[i].pz = false; ingr[i].g = null; }
            if (!ingr[i].pz && !up.includes("g")) { ingr[i].pz = true; ingr[i].g = null; }
            if (nuovo.prep) ingr[i].occhio = false;
            disegnaIngr(); toast(`Sostituito con ${nuovo.nome}`);
          });
        };
      });
      disegnaMacro();
    };
    disegnaIngr();
    $(sel.agg, s).onclick = () => {
      leggiIngr();
      scegliAlimento("", al => {
        if (!al) return;
        const occhio = !al.prep && !!al.occhio && (al.gruppo === "Verdure" || al.gruppo === "Condimenti" || al.gruppo === "Frutta");
        const up = unitaPossibili(al);
        ingr.push({ alimId: al.id, g: null, occhio, pz: up[0] === "pz" && up.length === 1 });
        disegnaIngr();
        if (!occhio) { const campi = s.querySelectorAll(sel.lista + " .iG"); const c = campi[campi.length - 1]; if (c) c.focus(); }
      });
    };
    /* v0.37.0 · "+ Ricetta": sceglie tra le preparazioni (anche senza resa, a dosi) */
    if (sel.aggRic && $(sel.aggRic, s)) $(sel.aggRic, s).onclick = () => {
      leggiIngr();
      scegliRicettaIngr(sel.escludi, al => {
        const up = unitaPossibili(al);
        ingr.push({ alimId: al.id, g: up.includes("g") ? null : (al.unitaPz === "dose" ? 1 : null), occhio: false, pz: !up.includes("g") });
        disegnaIngr();
        const campi = s.querySelectorAll(sel.lista + " .iG"); const c = campi[campi.length - 1]; if (c) c.focus();
      });
    };
    return { leggi: leggiIngr, ridisegna: disegnaIngr, totali: () => totaliAttivi() };
  }
  /* contiene la ricetta "id" (anche dentro le sue preparazioni)? serve per non creare giri */
  function contieneRicetta(r, id, prof = 0) {
    if (!r || prof > MAX_PROF) return false;
    return (r.ingr || []).some(x => { const k = String(x.alimId || ""); if (!k.startsWith("ric:")) return false; const rid = k.slice(4); return rid === id || contieneRicetta(ricette.find(y => y.id === rid), id, prof + 1); });
  }
  function scegliRicettaIngr(escludiId, onScelta) {
    apriScheda(`<h3>Aggiungi una ricetta</h3>
      <p class="muted small" style="margin:-6px 0 8px">Solo le preparazioni (base, impasti, salse…). Con la resa la usi a grammi o a pezzi; senza, a dosi (1 = tutta, 0,5 = metà). Per usare un piatto, cambialo in Preparazione.</p>
      <input class="cerca" id="sriCerca" type="search" placeholder="Cerca una preparazione…" autocomplete="off">
      <div id="sriLista" class="lista" style="margin-top:8px"></div>
      <div class="azioni"><button class="btn" id="sriAnnulla">Annulla</button></div>`, (s, chiudi) => {
      const disegna = () => {
        const q = normNome($("#sriCerca", s).value);
        const l = preparazioniRic().filter(r => r.id !== escludiId && !(escludiId && contieneRicetta(r, escludiId)) && (!q || normNome(r.nome).includes(q))).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
        $("#sriLista", s).innerHTML = l.length ? l.map(r => { const v = valoriPreparazione(r); return `<div class="riga"><div class="info"><button class="apri" data-sri="${r.id}"><div class="nome">${esc(r.nome)}</div><div class="sotto"><span>${v.senzaResa ? "a dosi" : [v.pezzi ? v.pezzi + " pezzi" : "", v.peso ? v.peso + " g" : ""].filter(Boolean).join(" · ")}</span>${v.tot.kcal ? `<span>${Math.round(v.tot.kcal)} kcal in tutto</span>` : ""}</div></button></div></div>`; }).join("")
          : `<p class="muted small" style="margin:8px">${q ? "Nessuna preparazione con questo nome." : "Ancora nessuna preparazione: crea una ricetta e scegli “Preparazione”."}</p>`;
        s.querySelectorAll("[data-sri]").forEach(b => b.onclick = () => { const r = ricette.find(x => x.id === b.dataset.sri); chiudi(); if (r) onScelta(alimentoDaRicetta(r)); });
      };
      $("#sriCerca", s).oninput = disegna; disegna();
      $("#sriAnnulla", s).onclick = chiudi;
      setTimeout(() => $("#sriCerca", s).focus(), 60);
    });
  }

  /* Valori di una preparazione a partire dal totale e dalla resa {pezzi, peso} */
  function resaValori(tot, resa) {
    const peso = Number(resa.peso) || 0, pezzi = Number(resa.pezzi) || 0;
    return { peso, pezzi, per100: peso ? dividi(tot, peso / 100) : null, perPezzo: pezzi ? dividi(tot, pezzi) : null, pesoPezzo: peso && pezzi ? peso / pezzi : null };
  }
  function htmlValoriPrep(v) {
    if (v.senzaResa || (!v.perPezzo && !v.per100)) return `<div><span>Tutto</span>${macroTesto(v.tot)}</div><p class="muted small" style="margin:4px 0 0">Senza pezzi né peso finale: nelle altre ricette la usi a dosi (1 = tutta la ricetta, 0,5 = metà). Con i pezzi o il peso hai anche i valori a pezzo o per 100 g.</p>`;
    return `${v.perPezzo ? `<div><span>1 pezzo</span>${macroTesto(v.perPezzo)}${v.pesoPezzo ? ` <small class="muted">(~${Math.round(v.pesoPezzo)} g)</small>` : ""}</div>` : ""}
      ${v.per100 ? `<div><span>100 g</span>${macroTesto(v.per100)}</div>` : ""}
      <div><span>Tutto</span>${macroTesto(v.tot)}</div>
      ${!v.perPezzo && !v.per100 ? `<p class="muted small" style="margin:4px 0 0">Scrivi quanti pezzi rende o il peso finale per avere i valori a pezzo o per 100 g.</p>` : ""}`;
  }

  /* Gestione di categorie, sottocategorie ed etichette */
  function gestisciCategorie() {
    const c = JSON.parse(JSON.stringify(cfgRic()));
    apriScheda(`<h3>Categorie ed etichette</h3>
      <p class="muted small" style="margin:-6px 0 10px">Tocca un nome per rinominarlo. Le ricette di una categoria eliminata finiscono in “Senza categoria” finché non le sposti.</p>
      <div id="gCat"></div>
      <button type="button" class="btn" id="gAggCat" style="width:100%;margin-top:8px">+ Categoria</button>
      <h2 class="gruppo">Etichette</h2><div id="gEt"></div>
      <button type="button" class="btn" id="gAggEt" style="width:100%;margin-top:8px">+ Etichetta</button>
      <div class="azioni"><button class="btn" id="gAnnulla">Annulla</button><button class="btn primario" id="gSalva">Salva</button></div>`, (s, chiudi) => {
      const chiedi = (testo, val = "") => { const n = prompt(testo, val); return n == null ? null : n.trim(); };
      const conta = (cid, sid) => ricette.filter(r => r.catId === cid && (sid === undefined || r.subId === sid)).length;
      const disegna = () => {
        $("#gCat", s).innerHTML = c.categorie.map((k, i) => `<div class="g-cat">
          <div class="g-riga"><button type="button" class="g-nome" data-rin="${i}"><b>${esc(k.nome)}</b> <small class="muted">${conta(k.id)}</small></button>
            <button type="button" class="btn piccolo" data-su="${i}" aria-label="Su">↑</button><button type="button" class="btn piccolo pericolo" data-via="${i}" aria-label="Elimina">✕</button></div>
          ${(k.sub || []).map((sb, j) => `<div class="g-riga sub"><button type="button" class="g-nome" data-rins="${i}|${j}">${esc(sb.nome)} <small class="muted">${conta(k.id, sb.id)}</small></button><button type="button" class="btn piccolo pericolo" data-vias="${i}|${j}" aria-label="Elimina">✕</button></div>`).join("")}
          <button type="button" class="btn piccolo g-aggsub" data-aggs="${i}">+ sottocategoria</button></div>`).join("");
        $("#gEt", s).innerHTML = `<div class="scelta-multi">${c.etichette.map((e, i) => `<button type="button" data-rine="${i}">${esc(e.nome)} <span data-viae="${i}" class="x">✕</span></button>`).join("")}</div>`;
        s.querySelectorAll("[data-rin]").forEach(b => b.onclick = () => { const k = c.categorie[b.dataset.rin], n = chiedi("Nuovo nome della categoria", k.nome); if (n) { k.nome = n; disegna(); } });
        s.querySelectorAll("[data-su]").forEach(b => b.onclick = () => { const i = Number(b.dataset.su); if (i > 0) { [c.categorie[i - 1], c.categorie[i]] = [c.categorie[i], c.categorie[i - 1]]; disegna(); } });
        s.querySelectorAll("[data-via]").forEach(b => b.onclick = () => { const k = c.categorie[b.dataset.via], n = conta(k.id); if (confirm(n ? `Eliminare “${k.nome}”? ${n} ricett${n === 1 ? "a resta" : "e restano"} senza categoria.` : `Eliminare “${k.nome}”?`)) { c.categorie.splice(Number(b.dataset.via), 1); disegna(); } });
        s.querySelectorAll("[data-rins]").forEach(b => b.onclick = () => { const [i, j] = b.dataset.rins.split("|").map(Number), sb = c.categorie[i].sub[j], n = chiedi("Nuovo nome della sottocategoria", sb.nome); if (n) { sb.nome = n; disegna(); } });
        s.querySelectorAll("[data-vias]").forEach(b => b.onclick = () => { const [i, j] = b.dataset.vias.split("|").map(Number); if (confirm(`Eliminare “${c.categorie[i].sub[j].nome}”? Le sue ricette restano nella categoria.`)) { c.categorie[i].sub.splice(j, 1); disegna(); } });
        s.querySelectorAll("[data-aggs]").forEach(b => b.onclick = () => { const n = chiedi("Nome della sottocategoria"); if (n) { const k = c.categorie[b.dataset.aggs]; (k.sub = k.sub || []).push({ id: nuovoIdBreve(), nome: n }); disegna(); } });
        s.querySelectorAll("[data-rine]").forEach(b => b.onclick = ev => {
          const i = Number(b.dataset.rine);
          if (ev.target.dataset.viae !== undefined) { if (confirm(`Eliminare l'etichetta “${c.etichette[i].nome}”?`)) { c.etichette.splice(i, 1); disegna(); } return; }
          const n = chiedi("Nuovo nome dell'etichetta", c.etichette[i].nome); if (n) { c.etichette[i].nome = n; disegna(); }
        });
      };
      disegna();
      $("#gAggCat", s).onclick = () => { const n = chiedi("Nome della categoria"); if (n) { c.categorie.push({ id: nuovoIdBreve(), nome: n, sub: [] }); disegna(); } };
      $("#gAggEt", s).onclick = () => { const n = chiedi("Nome dell'etichetta"); if (n) { c.etichette.push({ id: nuovoIdBreve(), nome: n }); disegna(); } };
      $("#gAnnulla", s).onclick = chiudi;
      $("#gSalva", s).onclick = async () => { try { await salvaConfigRicette(c); chiudi(); toast("Salvato"); } catch (e) { errore(e); } };
    });
  }

  /* ---------- CLAUDE: esporta il catalogo, importa ricette scritte da Claude ---------- */
  const normNome = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  /* Punteggio di somiglianza tra un nome cercato e un alimento del catalogo (0 = nessuna parola in comune) */
  const SINONIMI = { evo: "extravergine", parmigiano: "grana", pomodorini: "pomodori", uovo: "uova" };
  function punteggioAlimento(a, frase) {
    const f = normNome(frase).split(" ").map(w => SINONIMI[w] || w).join(" "), n = normNome(a.nome);
    if (!f) return 0;
    if (n === f) return 100;
    const parole = f.split(" ").filter(w => w.length > 2 && !PAROLE_VUOTE.includes(w));
    const pn = n.split(" ");
    const k = parole.filter(w => pn.some(x => x.startsWith(w) || w.startsWith(x) && x.length > 3)).length;
    if (!k) return 0;
    return k * 10 + (parole[0] && n.startsWith(parole[0]) ? 20 : 0) - Math.max(0, pn.length - parole.length) * 2;
  }
  function candidatiAlimento(frase, quanti = 4) {
    return alimentiPiuPrep().map(a => [a, punteggioAlimento(a, frase)]).filter(([, k]) => k > 0)
      .sort((x, y) => y[1] - x[1] || (x[0].nome || "").localeCompare(y[0].nome || "", "it")).slice(0, quanti).map(([a]) => a);
  }

  function testoPerClaude() {
    const cfg = cfgRic();
    const perGruppo = GRUPPI_ALIM.map(g => [g, alimenti.filter(a => (GRUPPI_ALIM.includes(a.gruppo) ? a.gruppo : "Altro") === g).map(a => a.nome).sort((x, y) => x.localeCompare(y, "it"))]).filter(([, l]) => l.length);
    return `APP PASTI · dati per Claude (aggiornati al ${new Date().toLocaleDateString("it-IT")})

CATEGORIE (Categoria > Sottocategoria):
${cfg.categorie.map(c => "- " + c.nome + ((c.sub || []).length ? " > " + c.sub.map(s => s.nome).join(", ") : "")).join("\n")}

ETICHETTE: ${cfg.etichette.map(e => e.nome).join(", ")}

ALIMENTI NEL CATALOGO (usa questi nomi esatti):
${perGruppo.map(([g, l]) => g + ": " + l.join("; ")).join("\n")}${preparazioniRic().length ? "\nFatti in casa: " + preparazioniRic().map(r => r.nome + " (fatto in casa)").join("; ") : ""}${alimenti.some(pesoPezzoAl) ? "\nSi possono scrivere anche a pezzi (pz): " + alimenti.filter(pesoPezzoAl).map(a => `${a.nome} (1 pz ≈ ${pesoPezzoAl(a)} g)`).join("; ") + ' — es. "- Uova intere | 2 pz"' : ""}

FORMATO RICETTA (una o più, ognuna tra #RICETTA e #FINE):
#RICETTA
nome: Pasta zucca e ceci
categoria: Italiano > Pasta
etichette: veloce, meal prep
tempi: preparazione 10, riposo 0, cottura 25
ingredienti (una porzione di Giada, grammi a crudo):
- Pasta di semola | 80 g
- Zucca | a occhio
- Ceci cotti (scatola o fatti in casa) | 100 g
- Olio extravergine d'oliva | 10 g
- Finocchio | 100 g | nuovo: Verdure, 31 kcal, P 1.2, C 4, G 0.2
procedimento:
1. Cuoci la zucca con l'olio
2. Aggiungi ceci e pasta
abbinamenti: con zucchine al posto della zucca
note:
#FINE

PREPARAZIONI (cose fatte in quantità: muffin, granola, seitan, ragù, pane…): aggiungi sotto "nome" le righe
tipo: preparazione
rende: 12 pezzi, 840 g
e scrivi le dosi della RICETTA INTERA. Per usare una preparazione dentro un'altra ricetta scrivi il suo nome con "(fatto in casa)", in g oppure in pz (es. "- Muffin alla banana (fatto in casa) | 1 pz").

Regole: grammi sempre per UNA porzione di Giada (tranne le preparazioni); "a occhio" per verdure e condimenti non pesati; per un ingrediente che non è nel catalogo aggiungi "| nuovo: Gruppo, kcal, P, C, G" con i valori per 100 g.`;
  }

  /* ---------- PREPARA LA SETTIMANA CON CLAUDE ----------
     Testo da incollare in una chat con Claude: Claude prima fa le domande sulla settimana, poi propone il piano
     nel formato #PIANO … #FINE (+ al massimo 2 ricette nuove #RICETTA) e una stima della spesa. */
  async function copiaTestoClaude(t, msg) {
    try { await navigator.clipboard.writeText(t); toast(msg || "Copiato: incollalo nella chat con Claude"); return; } catch (e) { /* niente appunti: mostro il testo */ }
    apriScheda(`<h3>Per Claude</h3><p class="muted small" style="margin:-6px 0 8px">Seleziona tutto e copia.</p><textarea id="ctTesto" rows="14" readonly>${esc(t)}</textarea><div class="azioni"><button class="btn primario" id="ctOk">Fatto</button></div>`, (s, chiudi) => {
      const ta = $("#ctTesto", s); ta.focus(); ta.select(); $("#ctOk", s).onclick = chiudi;
    });
  }
  const testoPuro = s => String(s ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const GIORNI_PIANO = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];
  function descriviPasto(iso, pasto) {
    const l = piattiDi(iso, pasto);
    if (!l.length) return ipotesi(iso, pasto) === "Pizza" ? "vuoto (di solito pizza)" : "vuoto";
    return l.map(x => {
      if (x.tipo === "ric") return `${nomePiatto(x)} (G${x.pG} F${x.pF}${extraDi(x) ? `, avanzi G${x.extraG || 0} F${x.extraF || 0}` : ""})`;
      if (x.tipo === "avanzo") return `${nomePiatto(x)} (G${x.pG} F${x.pF})`;
      if (x.tipo === "stima") return `${x.nome} (stima)`;
      return x.nome + " (scritto a mano)";
    }).join(" + ") + " — GIÀ SEGNATO";
  }
  function testoSettimanaPerClaude(inizio) {
    const giorni = [...Array(7)].map((_, i) => piuGiorni(inizio, i)), dataBreve = d => d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit" });
    const ob = obiettivi(), cfg = cfgRic();
    const nomeCat = r => { const c = cfg.categorie.find(x => x.id === r.catId); if (!c) return ""; const s = (c.sub || []).find(x => x.id === r.subId); return c.nome + (s ? " > " + s.nome : ""); };
    const nomiEt = r => (r.etichette || []).map(id => (cfg.etichette.find(e => e.id === id) || {}).nome).filter(Boolean);
    const persona = chi => {
      const r = routineMacro(chi).t, n = chi === "G" ? "Giada" : "Francesco", o = ob[chi];
      const resto = mediaRange(o.kcal) - r.kcal, restoP = mediaRange(o.p) - r.p;
      return `- ${n}: ${o.kcal[0]}–${o.kcal[1]} kcal · P ${o.p[0]}–${o.p[1]} g · C ${o.c[0]}–${o.c[1]} g · G ${o.g[0]}–${o.g[1]} g. Colazione + snack della routine ≈ ${nInt(r.kcal)} kcal, P ${nInt(r.p)} g → pranzo ≈ ${nInt(resto * 0.45)} kcal (P ${nInt(restoP * 0.45)} g), cena ≈ ${nInt(resto * 0.55)} kcal (P ${nInt(restoP * 0.55)} g)`;
    };
    const piatti = ricette.filter(r => r.tipo !== "preparazione" && r.stato !== "scartata").sort((a, b) => a.nome.localeCompare(b.nome, "it"));
    const rigaRic = r => {
      const righe = righeRicetta(r), mG = macroDi(righe, "G"), mF = macroDi(righe, "F");
      const t = r.tempi || {}, tot = (Number(t.prep) || 0) + (Number(t.riposo) || 0) + (Number(t.cottura) || 0);
      const princ = righe.filter(l => !l.occhio).sort((a, b) => b.g - a.g).slice(0, 5).map(l => l.nome).concat(righe.filter(l => l.occhio).slice(0, 2).map(l => l.nome));
      return `- ${r.nome}${nomeCat(r) ? " · " + nomeCat(r) : ""}${nomiEt(r).length ? " · " + nomiEt(r).join(", ") : ""} · ≈ ${nInt(mG.kcal)} kcal e P ${nInt(mG.p)} g a porzione di Giada (Francesco ≈ ${nInt(mF.kcal)} kcal)${tot ? ` · ${tot} min` : ""}${r.voto ? ` · voto ${r.voto}/5` : ""}${r.stato && STATI_RIC[r.stato] && r.stato !== "testata" ? ` · ${STATI_RIC[r.stato][1].toLowerCase()}` : ""} · ${princ.join(", ")}`;
    };
    const prepar = ricette.filter(r => r.tipo === "preparazione").map(r => r.nome);
    const scorte = LUOGHI.map(l => [l.nome, prodotti.filter(p => p.luogo === l.id && !finito(p))]).filter(([, l]) => l.length)
      .map(([n, l]) => `- ${n}: ${l.map(p => `${p.nome} (${testoPuro(qtaDisp(p))})`).join("; ")}`);
    const scadono = prodotti.filter(p => { const g = giorniAllaScadenza(p); return g !== null && g <= 7; }).sort((a, b) => giorniAllaScadenza(a) - giorniAllaScadenza(b))
      .map(p => `${p.nome} (${giorniAllaScadenza(p) < 0 ? "scaduto" : giorniAllaScadenza(p) === 0 ? "oggi" : "tra " + giorniAllaScadenza(p) + " g"})`);
    const fatti = prep.filter(x => !/^Pranzo pronto:/i.test(x.nome) && Number(x.qta) > 0).map(x => `${x.nome} (${fmtQta(x)})`);
    const pronti = prep.filter(x => /^Pranzo pronto:/i.test(x.nome) && Number(x.qta) > 0).map(x => `${x.nome.replace(/^Pranzo pronto:\s*/i, "")} (${fmtQta(x)})`);
    const [m4da] = settimanaDa(-4), [, m4a] = settimanaDa(-1), cons = consumiPeriodo(m4da, m4a);
    const usati = Object.entries(cons).map(([id, v]) => [id, (v.g + v.gPrev) / 4, (v.pz + v.pzPrev) / 4]).filter(([, g, pz]) => g || pz)
      .sort((a, b) => (b[1] + b[2] * 50) - (a[1] + a[2] * 50)).slice(0, 15).map(([id, g, pz]) => `${nomeAlimId(id)} ~${testoQta({ g, pz })}`);
    const da14 = isoData(piuGiorni(new Date(), -14));
    const finiti = [...new Set(movimenti.filter(m => m.tipo === "finito" && m.giorno >= da14).map(m => m.nome))];
    const off = offerteValide().map(o => `- ${o.prodotto}: ${euro(o.prezzo)}${o.perKg ? "/kg" : ""}${scontoDi(o) ? ` (−${scontoDi(o)}%)` : ""}${o.tipo === "coupon" ? ", coupon" : ""}${o.alimId ? ` → ${nomeAlimId(o.alimId)}` : ""}, fino al ${dataBreve(new Date(o.al + "T12:00:00"))}`);
    return `APP PASTI · prepariamo la settimana ${dataBreve(giorni[0])} – ${dataBreve(giorni[6])} (dati del ${new Date().toLocaleDateString("it-IT")})

Ciao Claude! Aiutami a preparare il piano di pranzi e cene per me (Giada) e Francesco.

PRIMA DI PROPORRE IL PIANO fammi queste domande e aspetta le mie risposte:
1. Avete voglia di qualcosa in particolare, in qualche giorno?
2. In quali giorni siete a casa e potete fare piatti a lunga cottura?
3. In quali giorni avete poco tempo e servono ricette veloci?
4. Ci sono pasti liberi o fuori (es. passeggiata con i panini, cena fuori, asporto)?
5. ${off.length ? "Le offerte qui sotto sono già aggiornate: vuoi aggiungere altro?" : "Mi mandi gli screenshot del volantino Lidl e dei coupon di Lidl Plus?"}

REGOLE
- Pianifica solo PRANZI e CENE: colazione e snack sono già decisi (routine).
- I pasti "GIÀ SEGNATO" restano così: riempi solo quelli vuoti.
- Usa soprattutto le NOSTRE RICETTE (nomi esatti). Puoi proporne al massimo 2 nuove: scrivile dopo il piano nel formato #RICETTA (in fondo).
- Avanzi: le cene da domenica a giovedì fanno porzioni extra (di solito G1 F1) per il pranzo del giorno dopo, che è al lavoro. La cena del venerdì è senza avanzi. I pranzi di sabato e domenica sono liberi.
- Il sabato sera di solito è pizza.
- Se una cena non lascia avanzi adatti al pranzo (es. una minestra), il pranzo dopo è un pranzo pronto dal freezer (elenco sotto) oppure un pranzo veloce (couscous, panini, insalatona…).
- Usa prima ciò che scade, poi le offerte; alterna proteine animali, vegetali e latticini.
- Le preparazioni in quantità (muffin, cereali, seitan, ragù…) si fanno nel weekend.
- Porzioni: le ricette sono scritte per una porzione di Giada; quella di Francesco l'app la calcola da sola.
- Alla fine aggiungi una riga "STIMA SPESA: ~N €" indicativa (budget 70–80 € a settimana), usando i prezzi delle offerte dove ci sono.

SETTIMANA
${giorni.map((d, i) => { const iso = isoData(d); return `- ${GIORNI_PIANO[i]} ${dataBreve(d)} · pranzo: ${descriviPasto(iso, "pranzo")} · cena: ${descriviPasto(iso, "cena")}`; }).join("\n")}

OBIETTIVI GIORNALIERI E BUDGET DEI PASTI (pranzo 45%, cena 55% di quello che resta dopo colazione e snack)
${persona("G")}
${persona("F")}

LE NOSTRE RICETTE (piatti)
${piatti.length ? piatti.map(rigaRic).join("\n") : "- (ancora nessuna)"}
${prepar.length ? `Preparazioni fatte in casa (usabili come ingrediente): ${prepar.join("; ")}` : ""}

DISPENSA
${scorte.length ? scorte.join("\n") : "- (vuota o non aggiornata)"}
Scadono entro 7 giorni: ${scadono.length ? scadono.join("; ") : "niente"}
Fatti in casa: ${fatti.length ? fatti.join("; ") : "niente"}
Pranzi pronti nel freezer: ${pronti.length ? pronti.join("; ") : "nessuno"}

COSA USIAMO
Più usati a settimana (media delle 4 settimane precedenti, dal piano): ${usati.length ? usati.join("; ") : "ancora pochi dati"}
Finiti nelle ultime 2 settimane: ${finiti.length ? finiti.join("; ") : "niente registrato"}

OFFERTE VALIDE
${off.length ? off.join("\n") : "- nessuna importata (vedi domanda 5)"}
${(() => { const no = [], pref = []; sapori.forEach(x => abbDi(x).forEach(([y, v]) => { if (x.nome.localeCompare(y.nome, "it") < 0) { if (v.piace === "no") no.push(`${x.nome} + ${y.nome}`); if (v.pref) pref.push(`${x.nome} + ${y.nome}`); } })); return no.length || pref.length ? `\nGUSTI (dagli abbinamenti)\n${pref.length ? `Abbinamenti preferiti: ${pref.join("; ")}\n` : ""}${no.length ? `Non ci piacciono (non proporli): ${no.join("; ")}\n` : ""}` : ""; })()}

FORMATO DELLA RISPOSTA (dopo le mie risposte)
#PIANO
dom cena: Lasagne | G1 F1 | avanzi G1 F1
lun cena: Curry di ceci | G1 F1 | avanzi G1 F1
mar cena: Minestrone | G1 F1
mer pranzo: dal freezer: Gulash | G1 F1
mer cena: Pollo al forno + Insalata mista | G1 F1 | avanzi G1 F1
gio cena: Polpette al sugo | G1 F1
ven pranzo: veloce: Couscous con verdure | G1 F1
ven cena: Orata al forno + Patate | G1 F1
sab pranzo: libero: panini per la passeggiata
sab cena: pizza
#FINE
STIMA SPESA: ~65 €

Una riga per pasto: giorno (dom…sab) + pranzo/cena, poi i piatti uniti da " + " con i nomi esatti delle ricette, le porzioni (G = Giada, F = Francesco) e gli avanzi per il giorno dopo. Il pranzo con gli avanzi della cena di ieri non va scritto: lo aggiunge l'app. Parole speciali: "dal freezer: …", "veloce: …", "libero: …", "pizza", "fuori: …", "asporto: …". Non riscrivere i pasti già segnati.

RICETTE NUOVE (al massimo 2, dopo il piano): categorie, etichette, alimenti del catalogo e formato
${testoPerClaude().split("\n").slice(2).join("\n")}`;
  }
  const preparaConClaude = () => copiaTestoClaude(testoSettimanaPerClaude(inizioVisto || inizioSettimana(new Date())), "Copiato: incollalo in una chat con Claude e rispondi alle sue domande");

  /* ---------- IMPORTA PIANO DA CLAUDE (#PIANO … #FINE) ----------
     Righe "dom cena: Lasagne + Insalata | G1 F1 | avanzi G1 F1", parole speciali: dal freezer:, veloce:, libero:, pizza, fuori:, asporto:.
     Prima si importano le eventuali #RICETTA nuove, poi anteprima del piano, poi salvataggio (avanzi da soli, freezer scalato,
     promemoria "Scongela" la sera prima). La "STIMA SPESA" va in config/piano e si vede in Spesa. */
  let testoPianoSospeso = "";
  const GIORNI_IDX = { dom: 0, lun: 1, mar: 2, mer: 3, gio: 4, ven: 5, sab: 6 };
  const porzDa = s => { const m = String(s).replace(",", ".").match(/G\s*(\d+(?:\.\d+)?)\s*[·,;/ ]*\s*F\s*(\d+(?:\.\d+)?)/i); return m ? [Number(m[1]), Number(m[2])] : null; };
  function leggiPianoClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`]/g, "");
    const blocco = /#\s*PIANO/i.test(t) ? t.split(/#\s*PIANO/i)[1].split(/#\s*FINE/i)[0] : t.split(/#\s*RICETTA/i)[0];
    const righe = [];
    blocco.split("\n").forEach(r => {
      const m = r.trim().replace(/^[-•–]\s*/, "").match(/^(dom|lun|mar|mer|gio|ven|sab)[a-zàèéìòù]*\.?\s+(pranzo|cena)\s*:\s*(.+)$/i);
      if (!m) return;
      const parti = m[3].split("|").map(x => x.trim()).filter(Boolean);
      const riga = { giorno: GIORNI_IDX[m[1].toLowerCase()], pasto: m[2].toLowerCase(), pG: 1, pF: 1, extraG: 0, extraF: 0, voci: [] };
      parti.slice(1).forEach(x => {
        const pp = porzDa(x); if (!pp) return;
        if (/avanz/i.test(x)) { riga.extraG = pp[0]; riga.extraF = pp[1]; } else { riga.pG = pp[0]; riga.pF = pp[1]; }
      });
      const s0 = parti[0] || "", sl = s0.toLowerCase(), resto = re => (s0.match(re) || [])[1] || "";
      if (/^pizza\b/.test(sl)) riga.voci.push({ tipo: "stima", stima: "pizza", nome: s0.replace(/^pizza\s*:?\s*/i, "") || "Pizza" });
      else if (/^fuori\b/.test(sl)) riga.voci.push({ tipo: "stima", stima: "fuori", nome: resto(/^fuori\s*:?\s*(.*)$/i).trim() || "Cena fuori" });
      else if (/^asporto\b/.test(sl)) riga.voci.push({ tipo: "stima", stima: "asporto", nome: resto(/^asporto\s*:?\s*(.*)$/i).trim() || "Asporto" });
      else if (/^libero\b/.test(sl)) riga.voci.push({ tipo: "stima", stima: "libero", nome: resto(/^libero\s*:?\s*(.*)$/i).trim() || "Pasto libero" });
      else if (/^dal freezer\b/.test(sl)) riga.voci.push({ tipo: "freezer", nome: resto(/^dal freezer\s*:?\s*(.*)$/i).trim() });
      else {
        const veloce = /^veloce\b/.test(sl);
        (veloce ? resto(/^veloce\s*:?\s*(.*)$/i) : s0).split(/\s\+\s/).map(x => x.trim()).filter(Boolean).forEach(n => riga.voci.push({ tipo: "ric", nome: n, veloce }));
      }
      if (riga.voci.length) righe.push(riga);
    });
    const ms = t.match(/STIMA SPESA\s*:?\s*~?\s*(\d+(?:[.,]\d+)?)/i);
    return { righe, stima: ms ? Number(ms[1].replace(",", ".")) : null };
  }
  /* Ricetta per nome: esatta → "auto", parole in comune ≥ 60% → "proposto" */
  function cercaRicettaNome(nome) {
    const piatti = ricette.filter(r => r.tipo !== "preparazione"), n = normNome(nome);
    const es = piatti.find(r => normNome(r.nome) === n); if (es) return { r: es, modo: "auto" };
    const parole = s => normNome(s).split(/[^a-z0-9àèéìòù]+/).filter(w => w.length > 2);
    const pn = parole(nome); if (!pn.length) return null;
    let best = null, punti = 0;
    piatti.forEach(r => { const pr = parole(r.nome); if (!pr.length) return; const comuni = pn.filter(w => pr.some(x => x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5)))).length; const k = comuni / Math.max(pn.length, pr.length); if (k > punti) { punti = k; best = r; } });
    return best && punti >= 0.6 ? { r: best, modo: "proposto" } : null;
  }
  const prontoDi = nome => prep.find(x => /^Pranzo pronto:/i.test(x.nome) && normNome(x.nome.replace(/^Pranzo pronto:\s*/i, "")) === normNome(nome));
  /* Scelta iniziale per ogni voce della riga */
  function sceltaVoce(v) {
    if (v.tipo === "stima") return { tipo: "stima", stima: v.stima, nome: v.nome, modo: "auto" };
    if (v.tipo === "freezer") {
      const p = prontoDi(v.nome), rc = cercaRicettaNome(v.nome);
      return p ? { tipo: "freezer", prepId: p.id, ricId: rc ? rc.r.id : null, nome: v.nome, modo: "auto" } : { tipo: "stima", stima: "libero", nome: v.nome + " (dal freezer)", modo: "nuovo", nota: "non trovato tra i pranzi pronti" };
    }
    const rc = cercaRicettaNome(v.nome);
    return rc ? { tipo: "ric", ricId: rc.r.id, nome: v.nome, modo: rc.modo } : { tipo: "stima", stima: "libero", nome: v.nome, modo: "nuovo", nota: v.veloce ? "pranzo veloce" : "ricetta non trovata" };
  }

  function importaPiano() {
    const inizio = inizioVisto || inizioSettimana(new Date());
    const fmt = d => d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
    apriScheda(`<h3>Importa piano</h3>
      <p class="muted small" style="margin:-6px 0 8px">Settimana <b>${fmt(inizio)} – ${fmt(piuGiorni(inizio, 6))}</b>: "dom" è la sua domenica, "sab" il suo sabato. Incolla tutta la risposta di Claude (#PIANO ed eventuali #RICETTA nuove).</p>
      <textarea id="ipTesto" rows="10" placeholder="#PIANO&#10;dom cena: …&#10;#FINE">${esc(testoPianoSospeso)}</textarea>
      <p class="muted small" id="ipMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="ipAnnulla">Annulla</button><button class="btn primario" id="ipLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#ipAnnulla", s).onclick = chiudi;
      $("#ipLeggi", s).onclick = () => {
        const testo = $("#ipTesto", s).value; testoPianoSospeso = testo;
        const piano = leggiPianoClaude(testo);
        if (!piano.righe.length) { $("#ipMsg", s).textContent = "Non trovo il piano: servono righe come “dom cena: Lasagne | G1 F1”, meglio tra #PIANO e #FINE."; return; }
        const nuove = /#\s*RICETTA/i.test(testo) ? leggiRicetteClaude(testo).filter(r => !ricette.some(x => normNome(x.nome) === normNome(r.nome))) : [];
        chiudi();
        const avanti = () => setTimeout(() => anteprimaPiano(piano, inizio), 150);
        if (nuove.length) { toast(`Prima ${nuove.length === 1 ? "la ricetta nuova" : "le " + nuove.length + " ricette nuove"}, poi il piano`); setTimeout(() => abbinaIngredienti(nuove, 0, avanti), 60); }
        else avanti();
      };
    });
  }

  function anteprimaPiano(piano, inizio) {
    const righe = piano.righe.slice().sort((a, b) => a.giorno - b.giorno || (a.pasto === "pranzo" ? -1 : 1));
    const scelte = righe.map(r => r.voci.map(sceltaVoce));
    const iso = r => isoData(piuGiorni(inizio, r.giorno));
    const giaSegnato = r => piattiDi(iso(r), r.pasto).some(x => x.tipo !== "avanzo");
    const tieni = righe.map(giaSegnato);   // true = tieni il tuo (predefinito se il pasto è già segnato)
    const S = stimeConfig();
    apriScheda(`<h3>Piano da Claude</h3>
      ${piano.stima != null ? `<p class="small" style="margin:-6px 2px 8px">Stima spesa di Claude: <b>~${nInt(piano.stima)} €</b></p>` : ""}
      <p class="muted small" style="margin:0 2px 8px">Verde = ricetta trovata · giallo = da confermare · rosa = non trovata (diventa una stima 🥪 Pasto libero). "Cambia" per scegliere tu.</p>
      <div id="apLista"></div>
      <div class="azioni"><button class="btn" id="apAnnulla">Annulla</button><button class="btn primario" id="apOk">Importa</button></div>`, (s, chiudi) => {
      const disegna = () => {
        $("#apLista", s).innerHTML = righe.map((r, i) => {
          const d = piuGiorni(inizio, r.giorno), gia = giaSegnato(r);
          const testa = `<p class="sotto-gruppo">${GIORNI[r.giorno]} ${d.getDate()} · ${r.pasto}${r.extraG || r.extraF ? ` · avanzi G${r.extraG} F${r.extraF} → pranzo di domani` : ""}</p>`;
          const conflitto = gia ? `<div class="ab-riga forse"><div class="ab-testo small">Già segnato: <b>${esc(nomeCella(piattiDi(iso(r), r.pasto).filter(x => x.tipo !== "avanzo")))}</b></div>
            <div class="scelta" data-tieni="${i}" style="margin-top:6px"><button type="button" data-v="tieni">Tieni il tuo</button><button type="button" data-v="sost">Sostituisci</button></div></div>` : "";
          const voci = scelte[i].map((c, j) => {
            const desc = c.tipo === "ric" ? `🍽 ${esc(nomeRic(c.ricId))}${normNome(nomeRic(c.ricId)) !== normNome(c.nome) ? ` <span class="muted">(Claude: ${esc(c.nome)})</span>` : ""}`
              : c.tipo === "freezer" ? `❄️ Dal freezer: ${esc(c.nome)}` : c.tipo === "testo" ? `✍️ ${esc(c.nome)}` : `${(S[c.stima] || {}).icona || "≈"} ${esc(c.nome)} <span class="muted">(stima)</span>`;
            const porz = c.tipo === "ric" || c.tipo === "freezer" ? ` · G${r.pG} F${r.pF}` : "";
            return `<div class="ab-riga ${c.modo === "auto" ? "ok" : c.modo === "proposto" ? "forse" : "nuovo"}${gia && tieni[i] ? " spento" : ""}"><div class="ab-testo">${desc}<span class="small">${porz}</span>${c.nota ? `<div class="small muted">${esc(c.nota)}</div>` : ""}</div>
              <div class="ab-azioni"><button type="button" class="btn piccolo" data-apc="${i}|${j}">Cambia</button></div></div>`;
          }).join("");
          return testa + conflitto + voci;
        }).join("");
        s.querySelectorAll("[data-tieni]").forEach(el => { const i = Number(el.dataset.tieni); scelta(el, tieni[i] ? "tieni" : "sost", v => { tieni[i] = v === "tieni"; disegna(); }); });
        s.querySelectorAll("[data-apc]").forEach(b => b.onclick = () => { const [i, j] = b.dataset.apc.split("|").map(Number); cambiaVocePiano(scelte[i][j], () => disegna()); });
      };
      disegna();
      $("#apAnnulla", s).onclick = chiudi;
      $("#apOk", s).onclick = async () => {
        const b = $("#apOk", s); b.disabled = true; b.textContent = "Importo…";
        try {
          let n = 0;
          for (let i = 0; i < righe.length; i++) {
            const r = righe[i]; if (giaSegnato(r) && tieni[i]) continue;
            const g = iso(r), primaAvanzi = piattiDi(g, r.pasto).filter(x => x.tipo === "avanzo");
            const nuovi = scelte[i].map(c => {
              if (c.tipo === "ric") return { tipo: "ric", ricId: c.ricId, ingr: null, pG: r.pG, pF: r.pF, extraG: r.extraG, extraF: r.extraF };
              if (c.tipo === "freezer") return { tipo: "avanzo", freezer: true, prepId: c.prepId, ricId: c.ricId || null, ingr: null, nome: c.nome, pG: r.pG, pF: r.pF, da: null };
              if (c.tipo === "testo") return { tipo: "testo", nome: c.nome };
              const p = S[c.stima] || S.libero; return { tipo: "stima", stima: c.stima in S ? c.stima : "libero", nome: c.nome, G: Object.assign({}, p.G), F: Object.assign({}, p.F) };
            });
            await salvaPasto(g, r.pasto, JSON.parse(JSON.stringify(primaAvanzi)).concat(nuovi), { dest: "domani", destGiorno: isoData(piuGiorni(new Date(g + "T12:00:00"), 1)), destPasto: "pranzo" });
            for (const c of scelte[i].filter(c => c.tipo === "freezer")) {
              const p = prep.find(x => x.id === c.prepId); if (!p) continue;
              const prima = Number(p.qta) || 0, dopo = Math.max(0, prima - (r.pG + r.pF));
              await store.collection("preparazioni").doc(p.id).update({ qta: dopo });
              registra({ tipo: tipoCambio(prima, dopo, false) || "usato", separato: true, prodId: p.id, prep: true, nome: p.nome, da: prima, a: dopo, unita: p.unita || "" });
              const sera = new Date(g + "T20:00:00"); sera.setDate(sera.getDate() - 1);
              await salvaPromemoria({ tipo: "scongela", cosa: c.nome, ts: sera.getTime(), pasto: g + "|" + r.pasto });
            }
            n++;
          }
          if (piano.stima != null) await store.collection("config").doc("piano").set({ stimaSpesa: piano.stima, settimana: isoData(inizio), importato: new Date().toISOString() });
          testoPianoSospeso = "";
          chiudi(); toast(`Piano importato: ${n} ${n === 1 ? "pasto" : "pasti"}`);
        } catch (e) { b.disabled = false; b.textContent = "Importa"; errore(e); }
      };
    });
  }
  function cambiaVocePiano(c, poi) {
    const S = stimeConfig();
    apriScheda(`<h3 style="text-transform:none">${esc(c.nome)}</h3>
      <div class="lista" style="box-shadow:none;background:#F6F1E8">
        <div class="riga"><div class="info"><button class="apri" id="cvRic"><div class="nome">🍽 Scegli una ricetta</div></button></div></div>
        ${Object.entries(S).map(([k, v]) => `<div class="riga"><div class="info"><button class="apri" data-cvs="${k}"><div class="nome">${v.icona} ${esc(v.nome)} (stima)</div></button></div></div>`).join("")}
        <div class="riga"><div class="info"><button class="apri" id="cvTesto"><div class="nome">✍️ Scritto a mano (non conta nei macro)</div></button></div></div>
      </div>
      <div class="azioni"><button class="btn" id="cvAnnulla">Annulla</button></div>`, (s, chiudi) => {
      $("#cvAnnulla", s).onclick = chiudi;
      $("#cvRic", s).onclick = () => { chiudi(); setTimeout(() => sceltaRicetta(r => { Object.assign(c, { tipo: "ric", ricId: r.id, modo: "auto", nota: "" }); poi(); }), 60); };
      s.querySelectorAll("[data-cvs]").forEach(b => b.onclick = () => { Object.assign(c, { tipo: "stima", stima: b.dataset.cvs, modo: "auto", nota: "" }); chiudi(); poi(); });
      $("#cvTesto", s).onclick = () => { Object.assign(c, { tipo: "testo", modo: "auto", nota: "" }); chiudi(); poi(); };
    });
  }

  async function copiaPerClaude() {
    const t = testoPerClaude();
    try { await navigator.clipboard.writeText(t); toast("Copiato: incollalo nella chat con Claude"); return; } catch (e) { /* niente appunti: mostro il testo */ }
    apriScheda(`<h3>Per Claude</h3><p class="muted small" style="margin:-6px 0 8px">Seleziona tutto e copia.</p><textarea id="ctTesto" rows="14" readonly>${esc(t)}</textarea><div class="azioni"><button class="btn primario" id="ctOk">Fatto</button></div>`, (s, chiudi) => {
      const ta = $("#ctTesto", s); ta.focus(); ta.select(); $("#ctOk", s).onclick = chiudi;
    });
  }

  /* Legge uno o più blocchi #RICETTA … #FINE (tollerante: anche senza marcatori se c'è "nome:") */
  function leggiRicetteClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`]/g, "");
    let blocchi = t.split(/#\s*RICETTA/i).slice(1).map(b => b.split(/#\s*FINE/i)[0]);
    if (!blocchi.length && /^\s*nome\s*:/im.test(t)) blocchi = [t];
    const num = s => { const n = parseFloat(String(s).replace(",", ".")); return isFinite(n) ? n : null; };
    return blocchi.map(b => {
      const r = { nome: "", tipo: "piatto", resa: null, categoria: "", etichette: [], tempi: {}, ingr: [], passaggi: [], abbinamenti: "", note: "", avvisi: [], stato: null, voto: 0, prove: [] };
      let sezione = "";
      b.split("\n").forEach(riga => {
        const l = riga.trim(); if (!l) return;
        const m = l.match(/^([a-zà ]+?)\s*(\([^)]*\))?\s*:\s*(.*)$/i);
        const chiave = m ? normNome(m[1]) : "";
        if (m && ["nome", "tipo", "rende", "resa", "categoria", "etichette", "tempi", "ingredienti", "procedimento", "abbinamenti", "possibili abbinamenti", "note", "stato", "voto", "registro", "registro prove", "prove"].includes(chiave)) {
          const v = m[3].trim();
          sezione = chiave;
          if (chiave === "nome") r.nome = v;
          else if (chiave === "tipo") r.tipo = /prepar/i.test(v) ? "preparazione" : "piatto";
          else if (chiave === "rende" || chiave === "resa") {
            const pz = v.match(/(\d+)\s*(pezz|pz|porz|muffin|biscott|polpett)/i), g = v.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|grammi|kg)\b/i);
            r.resa = { pezzi: pz ? parseInt(pz[1], 10) : null, peso: g ? Math.round(num(g[1]) * (/kg/i.test(g[2]) ? 1000 : 1)) : null };
            if (!r.resa.pezzi && !r.resa.peso) r.avvisi.push(`Resa “${v}” non letta: scrivila tu`);
            r.tipo = "preparazione";
          }
          else if (chiave === "categoria") r.categoria = v;
          else if (chiave === "etichette") r.etichette = v.split(/[,;]/).map(x => x.trim()).filter(Boolean);
          else if (chiave === "tempi") {
            const prendi = re => { const x = v.match(re); return x ? Math.round(num(x[1])) || null : null; };
            r.tempi = { prep: prendi(/prep\w*\s*(\d+)/i), riposo: prendi(/riposo\s*(\d+)/i), cottura: prendi(/cottura\s*(\d+)/i) };
          } else if (chiave === "abbinamenti" || chiave === "possibili abbinamenti") r.abbinamenti = v;
          else if (chiave === "note") r.note = v;
          else if (chiave === "stato") r.stato = statoDaTesto(v);
          else if (chiave === "voto") { const n = v.match(/(\d+(?:[.,]\d+)?)\s*(?:\/\s*(\d+))?/); if (n) { const k = num(n[1]), su = n[2] ? Number(n[2]) : 5; r.voto = Math.max(0, Math.min(5, Math.round(k * 5 / su))); } }
          else if (chiave === "registro" || chiave === "registro prove" || chiave === "prove") { sezione = "registro"; if (v) { const d = dataDaTesto(v); if (d) r.prove.push({ data: d, nota: v.replace(/^\s*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\s*[:,–-]?\s*/, ""), voto: null, stato: null }); } }
          return;
        }
        if (sezione === "registro") { const d = dataDaTesto(l); if (d) r.prove.push({ data: d, nota: l.replace(/^[-•*]\s*/, "").replace(/^\s*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\s*[:,–-]?\s*/, ""), voto: null, stato: null }); else if (r.prove.length) r.prove[r.prove.length - 1].nota += " " + l.replace(/^[-•*]\s*/, ""); return; }
        if (sezione === "ingredienti" && /^[-•*]/.test(l)) {
          const parti = l.replace(/^[-•*]\s*/, "").split("|").map(x => x.trim());
          const x = { nome: parti[0] || "", g: null, occhio: false, nuovo: null };
          const q = (parti[1] || "").toLowerCase();
          if (/occhio|q\.?\s*b/.test(q)) { x.occhio = true; const n = q.match(/(\d+(?:[.,]\d+)?)\s*(g|ml)?/); if (n) x.g = num(n[1]); }
          else {
            const n = q.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|grammi|ml|pz|pezz[io]|uov[ao])?\b/i);
            if (n && n[2] && /^(p|u)/i.test(n[2])) { x.g = num(n[1]); x.pz = true; }   // "2 pz", "2 pezzi", "2 uova"
            else if (n && (n[2] || /^\s*\d+(?:[.,]\d+)?\s*$/.test(q))) x.g = num(n[1]);
            else if (q) r.avvisi.push(`“${x.nome}”: quantità “${parti[1]}” non in grammi, scrivila tu`);
          }
          const nv = (parti[2] || "").match(/nuovo\s*:\s*(.*)$/i);
          if (nv) {
            const s = nv[1];
            const val = re => { const y = s.match(re); return y ? num(y[1]) : null; };
            const gruppo = (s.split(",")[0] || "").trim();
            x.nuovo = { gruppo: GRUPPI_ALIM.find(g => normNome(g) === normNome(gruppo)) || "Altro", kcal: val(/(\d+(?:[.,]\d+)?)\s*kcal/i), p: val(/\bP\s*(\d+(?:[.,]\d+)?)/), c: val(/\bC\s*(\d+(?:[.,]\d+)?)/), g: val(/\bG\s*(\d+(?:[.,]\d+)?)/) };
          }
          if (x.nome) r.ingr.push(x);
          return;
        }
        if (sezione === "procedimento") { const p = l.replace(/^(\d+[.)]|[-•*])\s*/, "").trim(); if (p) r.passaggi.push(p); return; }
        if (sezione === "abbinamenti" || sezione === "possibili abbinamenti") { r.abbinamenti += (r.abbinamenti ? "\n" : "") + l; return; }
        if (sezione === "note") { r.note += (r.note ? "\n" : "") + l; }
      });
      return r;
    }).filter(r => r.nome || r.ingr.length);
  }

  function categoriaDaTesto(t) {
    const [cn, sn] = String(t || "").split(">").map(x => normNome(x));
    const c = cfgRic().categorie.find(k => normNome(k.nome) === cn);
    if (!c) return { catId: null, subId: null };
    const s = sn ? (c.sub || []).find(k => normNome(k.nome) === sn) : null;
    return { catId: c.id, subId: s ? s.id : null };
  }

  /* v0.37.0 · il + di Ricette: nuova ricetta, importa da Claude, copia dati per Claude */
  function menuNuovaRicetta() {
    apriScheda(`<h3>Ricette</h3>
      <div class="menu-voci">
        <button type="button" class="menu-voce" id="mrNuova"><b>Nuova ricetta</b><span class="small muted">Scrivila tu: piatto o preparazione</span></button>
        <button type="button" class="menu-voce" id="mrImporta"><b>Importa da Claude</b><span class="small muted">Incolla una o più ricette scritte da Claude (#RICETTA)</span></button>
        <button type="button" class="menu-voce" id="mrCopia"><b>Copia dati per Claude</b><span class="small muted">Ingredienti, categorie e ricette da dare a Claude prima di chiedergli ricette</span></button>
      </div>
      <div class="azioni"><button class="btn" id="mrChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#mrNuova", s).onclick = () => { chiudi(); setTimeout(() => formRicetta(null), 60); };
      $("#mrImporta", s).onclick = () => { chiudi(); setTimeout(importaDaClaude, 60); };
      $("#mrCopia", s).onclick = () => { copiaPerClaude(); chiudi(); };
      $("#mrChiudi", s).onclick = chiudi;
    });
  }
  function importaDaClaude() {
    apriScheda(`<h3>Importa da Claude</h3>
      <p class="muted small" style="margin:-6px 0 8px">Incolla qui la ricetta (o più ricette) che Claude ti ha scritto nel formato dell'app.</p>
      <textarea id="icTesto" rows="10" placeholder="#RICETTA&#10;nome: …"></textarea>
      <p class="muted small" id="icMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="icCopia">Copia dati per Claude</button><button class="btn primario" id="icLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#icCopia", s).onclick = copiaPerClaude;
      $("#icLeggi", s).onclick = () => {
        const lette = leggiRicetteClaude($("#icTesto", s).value);
        if (!lette.length) { $("#icMsg", s).textContent = "Non trovo nessuna ricetta: controlla che ci siano #RICETTA e le righe “nome:” e “ingredienti:”."; return; }
        chiudi();
        setTimeout(() => lette.length > 1 ? anteprimaRicetteBlocco(lette) : abbinaIngredienti(lette, 0), 60);
      };
    });
  }

  /* Per ogni ricetta letta: abbina gli ingredienti al catalogo, poi apre la scheda ricetta precompilata */
  function abbinaIngredienti(lette, indice, onFine = null) {
    const r = lette[indice]; if (!r) { if (onFine) onFine(); return; }
    const scelte = r.ingr.map(x => {
      const esatto = alimentiPiuPrep().find(a => normNome(a.nome) === normNome(x.nome) || (a.prep && normNome(a.nome.replace(" (fatto in casa)", "")) === normNome(x.nome)));
      if (esatto) return { alimId: esatto.id, modo: "auto" };
      const cand = candidatiAlimento(x.nome, 1)[0];
      if (cand && !x.nuovo && punteggioAlimento(cand, x.nome) >= 20) return { alimId: cand.id, modo: "proposto" };
      return { alimId: null, modo: "nuovo" };
    });
    apriScheda(`<h3>${esc(r.nome || "Ricetta senza nome")}</h3>${r.tipo === "preparazione" ? `<p class="small" style="margin:-6px 0 6px">🧺 Preparazione${r.resa ? ` · rende ${[r.resa.pezzi ? r.resa.pezzi + " pezzi" : "", r.resa.peso ? r.resa.peso + " g" : ""].filter(Boolean).join(" · ")}` : ""}</p>` : ""}
      <p class="muted small" style="margin:-6px 0 8px">${lette.length > 1 ? `Ricetta ${indice + 1} di ${lette.length} · ` : ""}Controlla gli ingredienti: verde = trovato nel catalogo, giallo = da confermare, rosa = da creare.</p>
      ${r.avvisi.length ? `<p class="fonte-valori">${r.avvisi.map(esc).join("<br>")}</p>` : ""}
      <div id="abLista"></div>
      <div class="azioni"><button class="btn" id="abAnnulla">Annulla</button><button class="btn primario" id="abAvanti">Avanti</button></div>`, (s, chiudi) => {
      const disegna = () => {
        $("#abLista", s).innerHTML = r.ingr.map((x, i) => {
          const sc = scelte[i], al = sc.alimId && trovaAlimento(sc.alimId);
          const q = x.occhio ? "a occhio" + (x.g ? ` ~${x.g} g` : "") : (x.g != null ? x.g + (x.pz ? " pz" : " g") : "quantità da scrivere");
          const stato = al ? (sc.modo === "auto" ? "ok" : "forse") : "nuovo";
          return `<div class="ab-riga ${stato}" data-i="${i}">
            <div class="ab-testo"><b>${esc(x.nome)}</b> <span class="muted small">${esc(q)}</span>
              <div class="small">${al ? `→ ${esc(al.nome)}` : x.nuovo ? `→ nuovo alimento (valori di Claude: ${x.nuovo.kcal ?? "?"} kcal · P ${x.nuovo.p ?? "?"} · C ${x.nuovo.c ?? "?"} · G ${x.nuovo.g ?? "?"})` : "→ nuovo alimento: dovrai scrivere i valori"}</div></div>
            <div class="ab-azioni"><button type="button" class="btn piccolo" data-cambia="${i}">Cambia</button>${al ? "" : `<button type="button" class="btn piccolo primario" data-crea="${i}">Crea</button>`}</div></div>`;
        }).join("") || `<p class="muted">Nessun ingrediente nella ricetta.</p>`;
        s.querySelectorAll("[data-cambia]").forEach(b => b.onclick = () => { const i = Number(b.dataset.cambia); scegliAlimento(r.ingr[i].nome, al => { if (al) { scelte[i] = { alimId: al.id, modo: "auto" }; disegna(); } }); });
        s.querySelectorAll("[data-crea]").forEach(b => b.onclick = () => creaDa(Number(b.dataset.crea)));
      };
      const creaDa = i => {
        const x = r.ingr[i], nv = x.nuovo || {};
        formAlimento(null, { nome: x.nome, prefill: { nome: x.nome, kcal: nv.kcal, p: nv.p, c: nv.c, g: nv.g, gruppo: nv.gruppo, fonte: x.nuovo ? "claude" : "" }, onSalvato: al => { scelte[i] = { alimId: al.id, modo: "auto" }; disegna(); } });
      };
      disegna();
      $("#abAnnulla", s).onclick = () => { chiudi(); if (onFine) onFine(); };
      $("#abAvanti", s).onclick = () => {
        const mancanti = scelte.map((c, i) => c.alimId ? -1 : i).filter(i => i >= 0);
        if (mancanti.length) { toast(`Prima crea o abbina: ${mancanti.map(i => r.ingr[i].nome).join(", ")}`); return; }
        const cat = categoriaDaTesto(r.categoria);
        const cfg = JSON.parse(JSON.stringify(cfgRic()));
        let cfgCambiata = false;
        const etichette = r.etichette.map(n => {
          let e = cfg.etichette.find(k => normNome(k.nome) === normNome(n));
          if (!e) { e = { id: nuovoIdBreve(), nome: n }; cfg.etichette.push(e); cfgCambiata = true; }
          return e.id;
        });
        const dati = { nome: r.nome, tipo: r.tipo, resa: r.tipo === "preparazione" ? (r.resa || {}) : null, catId: cat.catId, subId: cat.subId, etichette, tempi: r.tempi,
          ingr: r.ingr.map((x, i) => {
            const al = trovaAlimento(scelte[i].alimId), up = unitaPossibili(al);
            const pz = !!x.pz && up.includes("pz");
            return Object.assign({ alimId: scelte[i].alimId, g: x.pz && !pz ? null : x.g, occhio: x.occhio && !(al && al.prep) }, pz ? { pz: true } : {});
          }), passaggi: r.passaggi, abbinamenti: r.abbinamenti, note: r.note, voto: r.voto || 0, stato: r.stato || null, prove: r.prove || [] };
        chiudi();
        const apri = () => formRicetta(dati, false, () => { if (lette[indice + 1]) setTimeout(() => abbinaIngredienti(lette, indice + 1, onFine), 80); else if (onFine) onFine(); });
        if (cfgCambiata) salvaConfigRicette(cfg).then(apri, errore); else setTimeout(apri, 60);
        if (r.categoria && !cat.catId) toast(`Categoria “${r.categoria}” non trovata: sceglila tu`);
      };
    });
  }

  /* ---------- STATO E REGISTRO DELLE PROVE (v0.30.0) ----------
     r.stato: testata | rifare | modificare | scartata | provare (o null); r.prove: [{ data, nota, voto, stato }] */
  const STATI_RIC = { testata: ["✅", "Testata"], rifare: ["⭐", "Da rifare"], modificare: ["🔁", "Da modificare"], scartata: ["❌", "Scartata"], provare: ["🆕", "Da provare"] };
  const statoTag = r => r && r.stato && STATI_RIC[r.stato] ? `<span class="tag stato stato-${r.stato}">${STATI_RIC[r.stato][0]} ${STATI_RIC[r.stato][1].toLowerCase()}</span>` : "";
  function statoDaTesto(t) {
    const raw = String(t || ""), x = normNome(raw);
    if (raw.includes("✅") || /^testat/.test(x)) return "testata";
    if (raw.includes("⭐") || /rifar/.test(x)) return "rifare";
    if (raw.includes("🔁") || /modific/.test(x)) return "modificare";
    if (raw.includes("❌") || /scart/.test(x)) return "scartata";
    if (raw.includes("🆕") || /test|prov|nuov/.test(x)) return "provare";
    return null;
  }
  const dataDaTesto = t => { const m = String(t || "").match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); if (!m) return null; const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; };
  const dataBreveIt = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" }) : "";
  function formProva(r, poi) {
    let voto = 0, stato = r.stato && r.stato !== "provare" ? r.stato : "testata";
    apriScheda(`<h3>${esc(r.nome)}: com'è andata?</h3>
      <div class="due"><label class="campo"><span>Quando</span><input id="pvData" type="date" value="${oggiISO()}"></label><span></span></div>
      <label class="campo"><span>Note della prova</span><textarea id="pvNota" rows="3" placeholder="es. un po' secchi: 2 minuti di forno in meno; più cannella"></textarea></label>
      <div class="campo"><span>Voto (facoltativo: aggiorna le stelle della ricetta)</span><div class="stelle" id="pvVoto">${[1, 2, 3, 4, 5].map(i => `<button type="button" data-v="${i}">★</button>`).join("")}</div></div>
      <div class="campo"><span>E adesso la ricetta è…</span><div class="scelta" id="pvStato">${["testata", "rifare", "modificare", "scartata"].map(k => `<button type="button" data-v="${k}">${STATI_RIC[k][0]} ${STATI_RIC[k][1]}</button>`).join("")}</div></div>
      <div class="azioni"><button class="btn" id="pvAnnulla">Annulla</button><button class="btn primario" id="pvOk">Salva la prova</button></div>`, (s, chiudi) => {
      const stelleOn = () => s.querySelectorAll("#pvVoto button").forEach(b => b.classList.toggle("on", Number(b.dataset.v) <= voto));
      s.querySelectorAll("#pvVoto button").forEach(b => b.onclick = () => { voto = voto === Number(b.dataset.v) ? 0 : Number(b.dataset.v); stelleOn(); });
      scelta($("#pvStato", s), stato, v => { stato = v; });
      $("#pvAnnulla", s).onclick = chiudi;
      $("#pvOk", s).onclick = async () => {
        const prova = { data: $("#pvData", s).value || oggiISO(), nota: $("#pvNota", s).value.trim(), voto: voto || null, stato };
        const patch = { prove: (r.prove || []).concat(prova), stato, aggiornato: new Date().toISOString() };
        if (voto) patch.voto = voto;
        try { await store.collection("ricette").doc(r.id).update(patch); Object.assign(r, patch); chiudi(); toast("Prova salvata"); if (poi) poi(r); } catch (e) { errore(e); }
      };
    });
  }
  function htmlProve(r) {
    const l = (r.prove || []).slice().sort((a, b) => (b.data || "").localeCompare(a.data || ""));
    if (!l.length) return "";
    return `<h2 class="gruppo">Registro delle prove</h2><div class="prove">${l.map(p => `<div class="prova"><div><b>${esc(dataBreveIt(p.data))}</b>${p.voto ? ` <span class="voto">${stelle(p.voto)}</span>` : ""}${p.stato && STATI_RIC[p.stato] ? ` <span class="small">${STATI_RIC[p.stato][0]} ${esc(STATI_RIC[p.stato][1].toLowerCase())}</span>` : ""}</div>${p.nota ? `<p>${esc(p.nota)}</p>` : ""}</div>`).join("")}</div>`;
  }

  /* ---------- IMPORT DI PIÙ RICETTE INSIEME (v0.30.0) ----------
     Una sola anteprima: le ricette (con ✕ e "c'è già") e gli ingredienti di tutte, ognuno una volta sola. */
  function abbinaIngredienteNome(nome, nuovo) {
    const esatto = alimentiPiuPrep().find(a => normNome(a.nome) === normNome(nome) || (a.prep && normNome(a.nome.replace(" (fatto in casa)", "")) === normNome(nome)));
    if (esatto) return { alimId: esatto.id, modo: "auto" };
    const cand = candidatiAlimento(nome, 1)[0];
    if (cand && !nuovo && punteggioAlimento(cand, nome) >= 20) return { alimId: cand.id, modo: "proposto" };
    return { alimId: null, modo: "nuovo" };
  }
  function anteprimaRicetteBlocco(lette) {
    const unici = new Map();
    lette.forEach(r => r.ingr.forEach(x => { const k = normNome(x.nome); const u = unici.get(k); if (u) { u.usi++; if (!u.nuovo && x.nuovo) u.nuovo = x.nuovo; } else unici.set(k, { k, nome: x.nome, nuovo: x.nuovo, usi: 1 }); }));
    unici.forEach(u => { u.sc = abbinaIngredienteNome(u.nome, u.nuovo); });
    const righe = lette.map(r => ({ r, via: false, doppia: ricette.find(x => normNome(x.nome) === normNome(r.nome)) || null, sostituisci: false }));
    apriScheda(`<h3>${lette.length} ricette</h3><p class="small" id="rbRiass" style="margin:-4px 4px 8px"></p>
      <div id="rbRic"></div>
      <h2 class="gruppo">Ingredienti</h2>
      <p class="muted small" style="margin:0 4px 8px">Ognuno una volta sola, per tutte le ricette. Verde = trovato nel catalogo, giallo = da confermare, rosa = da creare.</p>
      <div id="rbCreaTutti"></div>
      <div id="rbIngr"></div>
      <div class="azioni"><button class="btn" id="rbAnnulla">Annulla</button><button class="btn primario" id="rbOk">Importa</button></div>`, (s, chiudi) => {
      const usati = () => { const k = new Set(); righe.forEach(x => { if (!x.via && !(x.doppia && !x.sostituisci)) x.r.ingr.forEach(i => k.add(normNome(i.nome))); }); return k; };
      const disegna = () => {
        const attive = righe.filter(x => !x.via && !(x.doppia && !x.sostituisci)), ku = usati();
        const lu = [...unici.values()].filter(u => ku.has(u.k));
        const nOk = lu.filter(u => u.sc.alimId && u.sc.modo === "auto").length, nForse = lu.filter(u => u.sc.alimId && u.sc.modo !== "auto").length, nNuovi = lu.filter(u => !u.sc.alimId).length;
        $("#rbRiass", s).innerHTML = `<b>${attive.length}</b> da importare · ingredienti: <b>${nOk}</b> trovati, <b>${nForse}</b> da confermare, <b>${nNuovi}</b> da creare`;
        $("#rbOk", s).textContent = `Importa ${attive.length}`;
        $("#rbRic", s).innerHTML = righe.map((x, i) => {
          const r = x.r, cat = categoriaDaTesto(r.categoria), salta = x.doppia && !x.sostituisci;
          const info = [r.tipo === "preparazione" ? "preparazione" : "piatto", r.ingr.length ? `${r.ingr.length} ingredienti` : "senza ingredienti (bozza)", cat.catId ? esc(r.categoria) : r.categoria ? `categoria “${esc(r.categoria)}” non trovata` : "senza categoria"].join(" · ");
          return `<div class="ab-riga ${x.via || salta ? "spento" : cat.catId ? "ok" : "forse"}"><div class="ab-testo"><b>${esc(r.nome)}</b> ${statoTag({ stato: r.stato })}
              <div class="small">${info}${r.avvisi.length ? ` · <span class="avviso-txt">${r.avvisi.length} avvis${r.avvisi.length === 1 ? "o" : "i"}</span>` : ""}</div>
              ${x.doppia ? `<div class="small">C'è già nell'app: ${x.sostituisci ? "la sostituisco" : "la salto"}</div>` : ""}</div>
            <div class="ab-azioni">${x.doppia ? `<button type="button" class="btn piccolo" data-rbs="${i}">${x.sostituisci ? "Salta" : "Sostituisci"}</button>` : ""}<button type="button" class="btn piccolo" data-rbv="${i}">${x.via ? "Rimetti" : "✕"}</button></div></div>`;
        }).join("");
        const daCreare = lu.filter(u => !u.sc.alimId && u.nuovo && u.nuovo.kcal != null);
        $("#rbCreaTutti", s).innerHTML = daCreare.length ? `<button type="button" class="btn primario" id="rbCrea" style="width:100%;margin-bottom:8px">Crea i ${daCreare.length} nuovi con i valori di Claude</button>` : "";
        $("#rbIngr", s).innerHTML = lu.sort((a, b) => (a.sc.alimId ? 1 : 0) - (b.sc.alimId ? 1 : 0) || a.nome.localeCompare(b.nome, "it")).map(u => {
          const al = u.sc.alimId && trovaAlimento(u.sc.alimId), stato = al ? (u.sc.modo === "auto" ? "ok" : "forse") : "nuovo";
          return `<div class="ab-riga ${stato}"><div class="ab-testo"><b>${esc(u.nome)}</b> <span class="muted small">in ${u.usi} ${u.usi === 1 ? "ricetta" : "ricette"}</span>
              <div class="small">${al ? `→ ${esc(al.nome)}` : u.nuovo ? `→ nuovo (valori di Claude: ${u.nuovo.kcal ?? "?"} kcal · P ${u.nuovo.p ?? "?"} · C ${u.nuovo.c ?? "?"} · G ${u.nuovo.g ?? "?"})` : "→ nuovo: dovrai scrivere i valori"}</div></div>
            <div class="ab-azioni"><button type="button" class="btn piccolo" data-rbc="${esc(u.k)}">Cambia</button>${al ? "" : `<button type="button" class="btn piccolo primario" data-rbn="${esc(u.k)}">Crea</button>`}</div></div>`;
        }).join("");
        s.querySelectorAll("[data-rbv]").forEach(b => b.onclick = () => { const x = righe[Number(b.dataset.rbv)]; x.via = !x.via; disegna(); });
        s.querySelectorAll("[data-rbs]").forEach(b => b.onclick = () => { const x = righe[Number(b.dataset.rbs)]; x.sostituisci = !x.sostituisci; disegna(); });
        s.querySelectorAll("[data-rbc]").forEach(b => b.onclick = () => { const u = unici.get(b.dataset.rbc); scegliAlimento(u.nome, al => { if (al) { u.sc = { alimId: al.id, modo: "auto" }; disegna(); } }); });
        s.querySelectorAll("[data-rbn]").forEach(b => b.onclick = () => { const u = unici.get(b.dataset.rbn), nv = u.nuovo || {}; formAlimento(null, { nome: u.nome, prefill: { nome: u.nome, kcal: nv.kcal, p: nv.p, c: nv.c, g: nv.g, gruppo: nv.gruppo, fonte: u.nuovo ? "claude" : "" }, onSalvato: al => { u.sc = { alimId: al.id, modo: "auto" }; disegna(); } }); });
        const bc = $("#rbCrea", s);
        if (bc) bc.onclick = async () => {
          bc.disabled = true;
          try {
            for (let i = 0; i < daCreare.length; i++) {
              const u = daCreare[i], nv = u.nuovo, ora = new Date().toISOString();
              bc.textContent = `Creo… ${i + 1} di ${daCreare.length}`;
              const gia = alimenti.find(a => normNome(a.nome) === u.k);
              if (gia) { u.sc = { alimId: gia.id, modo: "auto" }; continue; }
              const ref = await store.collection("alimenti").add({ nome: u.nome, gruppo: nv.gruppo || "Altro", stato: "crudo", kcal: nv.kcal, p: nv.p || 0, c: nv.c || 0, g: nv.g || 0, occhio: null, pesoPezzo: /^uov[ao]\b/i.test(u.nome) ? 50 : null, note: "Valori proposti da Claude: da controllare", codice: "", fonte: "claude", origine: "mio", creato: ora, aggiornato: ora });
              u.sc = { alimId: ref.id, modo: "auto" };
            }
            toast(`Creati ${daCreare.length} ingredienti`);
          } catch (e) { errore(e); }
          disegna();
        };
      };
      disegna();
      $("#rbAnnulla", s).onclick = chiudi;
      $("#rbOk", s).onclick = async () => {
        const attive = righe.filter(x => !x.via && !(x.doppia && !x.sostituisci));
        if (!attive.length) return toast("Nessuna ricetta da importare");
        const mancanti = [...unici.values()].filter(u => usati().has(u.k) && !u.sc.alimId);
        if (mancanti.length) return toast(`Prima crea o abbina: ${mancanti.slice(0, 4).map(u => u.nome).join(", ")}${mancanti.length > 4 ? ` e altri ${mancanti.length - 4}` : ""}`);
        const btn = $("#rbOk", s); btn.disabled = true;
        try {
          const cfg = JSON.parse(JSON.stringify(cfgRic()));
          let cfgCambiata = false;
          const idEt = n => { let e = cfg.etichette.find(k => normNome(k.nome) === normNome(n)); if (!e) { e = { id: nuovoIdBreve(), nome: n }; cfg.etichette.push(e); cfgCambiata = true; } return e.id; };
          const tutte = attive.map(x => {
            const r = x.r, cat = categoriaDaTesto(r.categoria), ora = new Date().toISOString();
            return [x, { nome: r.nome, tipo: r.tipo, resa: r.tipo === "preparazione" ? (r.resa || {}) : null, catId: cat.catId, subId: cat.subId, etichette: r.etichette.map(idEt), tempi: r.tempi,
              ingr: r.ingr.map(i => { const u = unici.get(normNome(i.nome)), al = trovaAlimento(u.sc.alimId), pz = !!i.pz && unitaPossibili(al).includes("pz"); return Object.assign({ alimId: u.sc.alimId, g: i.pz && !pz ? null : i.g, occhio: i.occhio && !(al && al.prep) }, pz ? { pz: true } : {}); }),
              passaggi: r.passaggi, abbinamenti: r.abbinamenti, note: r.note, voto: r.voto || 0, stato: r.stato || null, prove: r.prove || [], aggiornato: ora }];
          });
          if (cfgCambiata) await salvaConfigRicette(cfg);
          for (let i = 0; i < tutte.length; i++) {
            const [x, dati] = tutte[i];
            btn.textContent = `Importo… ${i + 1} di ${tutte.length}`;
            if (x.doppia) await store.collection("ricette").doc(x.doppia.id).set(Object.assign({ creato: x.doppia.creato || dati.aggiornato }, dati));
            else await store.collection("ricette").add(Object.assign({ creato: dati.aggiornato }, dati));
          }
          chiudi();
          const senza = tutte.filter(([, d]) => !d.catId).length;
          toast(`Importate ${tutte.length} ricette${senza ? ` · ${senza} in “Senza categoria”` : ""}`);
        } catch (e) { btn.disabled = false; btn.textContent = `Importa ${attive.length}`; errore(e); }
      };
    });
  }

  /* ---------- PROMEMORIA ---------- */
  const TIPI = { scongela: "Scongela", marina: "Marina", ammollo: "Metti in ammollo", cuoci: "Metti a cuocere", altro: "Ricorda", giro: "🧺 Giro del sabato" };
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
  function aggiungiAlCalendario({ titolo, ts, durataMin = 15, note = "Dall'App pasti", rrule = "" }) {
    const fine = ts + durataMin * 60000;
    if (/Android/i.test(navigator.userAgent)) {
      const e = encodeURIComponent;
      location.href = `intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.dir/event;S.title=${e(titolo)};S.description=${e(note)};l.beginTime=${ts};l.endTime=${fine};${rrule ? `S.rrule=${e(rrule)};` : ""}S.browser_fallback_url=${e(urlGoogleCal(titolo, ts, fine, note, rrule))};end`;
    } else window.open(urlGoogleCal(titolo, ts, fine, note, rrule), "_blank");
  }
  function urlGoogleCal(titolo, ts, fine, note, rrule = "") {
    const f = x => new Date(x).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(titolo)}&dates=${f(ts)}/${f(fine)}&details=${encodeURIComponent(note)}${rrule ? "&recur=" + encodeURIComponent("RRULE:" + rrule) : ""}`;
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
      ${gruppi.length ? gruppi.map(([t, l]) => t === "Fatti"
          ? sezioneHtml("prom:fatti", "Fatti", `<div class="lista">${l.map(riga).join("")}</div>`, sezioneAperta("prom:fatti", false, false), `<span class="sez-info"><span class="n">${l.length}</span></span>`)
          : `<h2 class="gruppo">${t}</h2><div class="lista">${l.map(riga).join("")}</div>`).join("")
        : `<div class="vuoto"><b>Nessun promemoria</b>Premi + per crearne uno, oppure aggiungilo da un piatto nella scheda Settimana.</div>`}`;
    collegaSezioni(view, false);
    view.querySelectorAll("[data-pfatto]").forEach(c => c.onchange = () => store.collection("promemoria").doc(c.dataset.pfatto).update({ fatto: c.checked, fattoTs: Date.now() }).catch(errore));
    view.querySelectorAll("[data-cal]").forEach(b => b.onclick = e => { e.preventDefault(); const x = prom.find(p => p.id === b.dataset.cal); if (x) aggiungiAlCalendario({ titolo: titoloProm(x), ts: x.ts }); });
    view.querySelectorAll("[data-apri-prom]").forEach(b => b.onclick = e => { e.preventDefault(); const x = prom.find(p => p.id === b.dataset.apriProm); if (x && x.tipo === "giro") avviaGiro(); else formPromemoria(x); });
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
      <div class="campo"><span>Cosa devi fare</span><div class="scelta" id="rTipo">${Object.entries(TIPI).filter(([k]) => k !== "giro").map(([k, v]) => `<button type="button" data-v="${k}">${k === "altro" ? "Altro" : v}</button>`).join("")}</div></div>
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
  /* ---------- LISTA DELLA SPESA DAL PIANO (v0.33.0) ----------
     Somma gli ingredienti dei pasti della settimana (ricette con porzioni ed extra, colazione e snack),
     toglie la dispensa (vasetti × peso della confezione), divide: da comprare · forse ce l'hai · preparazioni · dai genitori.
     Di sabato la settimana è quella che parte la domenica dopo. "A occhio" senza quantità. Prezzi: offerte, poi ultimo prezzo degli scontrini (v0.34.0). */
  let settPianoOff = null, configListaPiano = null;
  const offsetListaPiano = () => settPianoOff !== null ? settPianoOff : (new Date().getDay() === 6 ? 1 : 0);
  const daGenitori = (id, al) => !!al && !al.prep && !/passata|pelati|polpa|surgel|scatola|sott.?olio|succo|confettur|marmellat/i.test(al.nome || "") && (["Frutta", "Verdure"].includes(al.gruppo) || /\b(miele|grana|parmigiano)\b/i.test(al.nome || ""));
  function disponibileG(id, al) {
    /* null = nessun prodotto collegato; {forse} = c'è ma senza peso; {g} = grammi stimati in casa */
    const ps = prodotti.filter(p => p.alimentoId === id && !finito(p));
    if (!ps.length) return null;
    let g = 0, forse = [];
    ps.forEach(p => { const pc = Number(p.pesoConf) || 0; if (pc) g += quantConf(confDi(p)) * pc; else forse.push(p); });
    return { g, forse, ps };
  }
  function calcolaListaPiano() {
    const off = offsetListaPiano(), [da, a] = settimanaDa(off), oggi = oggiISO();
    const inizio = da > oggi ? da : oggi;
    const m = inizio <= a ? consumiPeriodo(inizio, a) : {};
    const cfg = configListaPiano && configListaPiano.settimana === da ? configListaPiano : { settimana: da, genitori: [] };
    const out = { da, a, off, compra: [], forse: [], prep: [], casa: [], cfg };
    Object.entries(m).forEach(([id, v]) => {
      const al = trovaAlimento(id), nome = al ? al.nome : nomeAlimId(id);
      const g = v.g + v.gPrev, pz = v.pz + v.pzPrev;
      if (!g && !pz) return;
      if (String(id).startsWith("ric:") || String(id).startsWith("prep:")) {
        const ric = String(id).startsWith("ric:") ? ricette.find(r => r.id === id.slice(4)) : null;
        const pr = String(id).startsWith("prep:") ? prep.find(x => x.id === id.slice(5)) : prep.find(x => ric && x.ricId === ric.id);
        const ricP = ric || (pr && pr.ricId && ricette.find(r => r.id === pr.ricId));
        const unita = pr ? (pr.unita || "").trim().toLowerCase() : "";
        const ha = pr ? Number(pr.qta) || 0 : 0;
        const serve = pz ? pz : g;
        const confronto = pr && ((pz && unita !== "g") || (!pz && unita === "g"));
        if (confronto && ha >= serve) return;   // ce n'è abbastanza
        out.prep.push({ id, nome: (pr ? pr.nome : (ricP ? ricP.nome : nome.replace(" (fatto in casa)", ""))), serve: pz ? fmtPz(pz) : fmtG(g), ha: pr ? fmtQta(pr) : "niente", ric: ricP || null });
        return;
      }
      const q = v.occhio ? "" : [g ? fmtG(arrot(g)) : "", pz ? fmtPz(pz) : ""].filter(Boolean).join(" + ");
      const riga = { id, al, nome, g, pz, occhio: v.occhio, q };
      if (cfg.genitori.includes(id)) { out.casa.push(riga); return; }
      const disp = disponibileG(id, al);
      const pp = al && pesoPezzoAl(al);
      const serveG = g + (pz && pp ? pz * pp : 0);
      if (disp) {
        if (v.occhio || disp.forse.length) { riga.ce = disp.ps.map(p => `${p.nome}: ${descrConf(confDi(p))}`).join(" · "); if (v.occhio || !serveG || disp.g < serveG) { out.forse.push(riga); } return; }
        if (serveG && disp.g >= serveG) return;   // basta quello in casa
        if (serveG) { riga.manca = serveG - disp.g; riga.q = "≈ " + fmtG(arrot(riga.manca)) + (pz && pp ? ` (≈ ${Math.ceil(riga.manca / pp)} pz)` : ""); riga.ce = disp.ps.map(p => `${descrConf(confDi(p))}`).join(" · "); }
      }
      out.compra.push(riga);
    });
    const nomeOrd = (x, y) => x.nome.localeCompare(y.nome, "it");
    out.compra.sort(nomeOrd); out.forse.sort(nomeOrd); out.prep.sort(nomeOrd); out.casa.sort(nomeOrd);
    return out;
  }
  function confPerRiga(r) {
    const p = prodotti.find(x => x.alimentoId === r.id && Number(x.pesoConf) > 0);
    const g = r.manca != null ? r.manca : r.g + (r.pz && r.al && pesoPezzoAl(r.al) ? r.pz * pesoPezzoAl(r.al) : 0);
    if (!p || !g) return "";
    return `${Math.max(1, Math.ceil(g / Number(p.pesoConf) - 0.05))} conf. da ${fmtG(Number(p.pesoConf))}`;
  }
  function offertaPer(id) { return offerteValide().find(o => o.alimId === id) || null; }
  function costoStimato(r, o) {
    const g = r.manca != null ? r.manca : r.g + (r.pz && r.al && pesoPezzoAl(r.al) ? r.pz * pesoPezzoAl(r.al) : 0);
    if (!o || !o.prezzo) return null;
    if (o.confG) return Math.max(1, Math.ceil(g / o.confG - 0.05)) * o.prezzo;
    if (o.perKg && g) return g / 1000 * o.prezzo;
    return o.prezzo;
  }
  const testoSpesaPiano = r => `${r.nome}${r.q ? " — " + r.q : ""}${confPerRiga(r) ? " (" + confPerRiga(r) + ")" : ""}`;
  const giaInSpesa = (id, da) => extra.some(x => x.alimId === id && x.daPiano === da && !x.fatto);
  function htmlListaPiano() {
    const L = calcolaListaPiano();
    const etich = `${new Date(L.da + "T12:00:00").getDate()} – ${new Date(L.a + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" })}`;
    const daMettere = L.compra.filter(r => !giaInSpesa(r.id, L.da));
    let tot = 0, nOff = 0, nSc = 0;
    L.compra.forEach(r => { const c = costoRiga(r); if (c) { tot += c.c; if (c.da === "offerta") nOff++; else nSc++; } });
    const nPrezzi = nOff + nSc;
    const daDove = [nOff ? `${nOff} in offerta` : "", nSc ? `${nSc} dagli scontrini` : ""].filter(Boolean).join(", ");
    const btnSpesa = r => giaInSpesa(r.id, L.da) ? `<span class="tag ok-tag">✓ in Spesa</span>` : `<button type="button" class="btn piccolo" data-lpm="${esc(r.id)}">+ Spesa</button>`;
    const btnCasa = r => daGenitori(r.id, r.al) ? `<button type="button" class="btn piccolo casa-btn" data-lpg="${esc(r.id)}" title="Questa settimana arriva dai genitori">🏡</button>` : "";
    const rigaC = r => { const o = offertaPer(r.id), conf = confPerRiga(r), cs = !o && prezzi[r.id] ? costoRiga(r) : null;
      return `<div class="riga"><div class="info"><div class="nome" style="white-space:normal">${esc(r.nome)}</div><div class="sotto">${r.occhio ? `<span class="tag casa">a occhio</span>` : r.q ? `<span><b>${esc(r.q)}</b></span>` : ""}${conf ? `<span class="tag">${esc(conf)}</span>` : ""}${r.ce ? `<span class="muted">in casa: ${esc(r.ce)}</span>` : ""}${o ? `<span class="tag warn">in offerta ${esc(euro(o.prezzo))}${o.perKg ? "/kg" : ""}${scontoDi(o) ? " −" + scontoDi(o) + "%" : ""}</span>` : ""}${cs ? `<span class="muted">~${esc(euro(cs.c))}</span>` : ""}</div></div><div class="lp-azioni">${btnCasa(r)}${btnSpesa(r)}</div></div>`; };
    const gruppi = ["Verdure", "Frutta"].concat(GRUPPI_ALIM.filter(g => !["Verdure", "Frutta"].includes(g))).map(gr => [gr, L.compra.filter(r => (r.al && GRUPPI_ALIM.includes(r.al.gruppo) ? r.al.gruppo : "Altro") === gr)]).filter(([, l]) => l.length);
    const corpo = !L.compra.length && !L.forse.length && !L.prep.length && !L.casa.length
      ? `<p class="muted small" style="margin:4px">Nel piano di questa settimana non c'è niente da comprare: pianifica i pasti in Settimana (o importa il piano di Claude).</p>`
      : `<div class="lp-testa"><span class="small">${L.compra.length} da comprare${L.forse.length ? ` · ${L.forse.length} da controllare` : ""}${nPrezzi ? ` · <b>~${euro(tot)}</b> per ${nPrezzi === L.compra.length ? "tutti" : nPrezzi} (${daDove})` : ""}</span>${daMettere.length ? `<button type="button" class="btn primario piccolo" id="lpTutto">🛒 Tutto in Spesa (${daMettere.length})</button>` : ""}</div>
        ${gruppi.map(([gr, l]) => `<p class="sotto-gruppo">${esc(gr)}</p><div class="lista">${l.map(rigaC).join("")}</div>`).join("")}
        ${L.forse.length ? `<p class="sotto-gruppo">Forse ce l'hai: controlla</p><div class="lista">${L.forse.map(rigaC).join("")}</div>` : ""}
        ${L.prep.length ? `<p class="sotto-gruppo">Fatti in casa da rifare?</p><div class="lista">${L.prep.map(x => `<div class="riga"><div class="info"><div class="nome">${esc(x.nome)}</div><div class="sotto"><span>servono ${esc(x.serve)}</span><span class="muted">ne hai ${esc(x.ha)}</span></div></div>${x.ric && (x.ric.ingr || []).length ? `<button type="button" class="btn piccolo" data-lpr="${esc(x.ric.id)}">+ i suoi ingredienti</button>` : ""}</div>`).join("")}</div>` : ""}
        ${L.casa.length ? `<p class="sotto-gruppo">🏡 Dai genitori questa settimana</p><div class="lista">${L.casa.map(r => `<div class="riga"><div class="info"><div class="nome">${esc(r.nome)}</div><div class="sotto">${r.q ? `<span>${esc(r.q)}</span>` : `<span class="tag casa">a occhio</span>`}</div></div><button type="button" class="btn piccolo" data-lpg="${esc(r.id)}">↺ Compro</button></div>`).join("")}</div>` : ""}
        <p class="muted small" style="margin:8px 4px 0">Dai pasti ${L.da < oggiISO() ? "da oggi a sabato" : "della settimana"}: ricette con le porzioni extra, colazione e snack, meno quello che c'è in dispensa (vasetti × peso della confezione). La stima in € usa le offerte importate e, per il resto, l'ultimo prezzo degli scontrini.</p>`;
    return sezioneHtml("spesa:piano", `🗓 Dal piano · ${esc(etich)}`, `<div class="sett-nav lp-nav"><button class="freccia" id="lpPrima" aria-label="Settimana prima">‹</button><b>${L.off === 0 ? "questa settimana" : L.off === 1 ? "settimana prossima" : esc(etich)}</b><button class="freccia" id="lpDopo" aria-label="Settimana dopo">›</button></div>${corpo}`, sezioneAperta("spesa:piano", true, false), `<span class="sez-info">${L.compra.length ? `<span class="n">${L.compra.length}</span>` : ""}</span>`);
  }
  function collegaListaPiano(root) {
    const box = $("#listaPiano", root); if (!box) return;
    collegaSezioni(box, false);
    const L = () => calcolaListaPiano();
    const ridisegna = () => { const aperta = true; box.innerHTML = htmlListaPiano(); const d = $("details", box); if (d) d.open = aperta; collegaListaPiano(root); };
    const pr = $("#lpPrima", box), dp = $("#lpDopo", box);
    if (pr) pr.onclick = () => { settPianoOff = offsetListaPiano() - 1; ridisegna(); };
    if (dp) dp.onclick = () => { settPianoOff = offsetListaPiano() + 1; ridisegna(); };
    const metti = async r => store.collection("spesa_extra").add({ nome: testoSpesaPiano(r), fatto: false, creato: new Date().toISOString(), alimId: r.id, daPiano: calcolaListaPiano().da });
    box.querySelectorAll("[data-lpm]").forEach(b => b.onclick = async () => { const l = L(), r = l.compra.concat(l.forse).find(x => x.id === b.dataset.lpm); if (!r) return; try { await metti(r); toast(`${r.nome}: in Spesa`); } catch (e) { errore(e); } });
    const tutto = $("#lpTutto", box);
    if (tutto) tutto.onclick = async () => { const l = L(), lista = l.compra.filter(r => !giaInSpesa(r.id, l.da)); tutto.disabled = true; try { for (const r of lista) await metti(r); toast(`${lista.length} in Spesa`); } catch (e) { errore(e); } };
    box.querySelectorAll("[data-lpg]").forEach(b => b.onclick = async () => {
      const l = L(), id = b.dataset.lpg, gen = l.cfg.genitori.includes(id) ? l.cfg.genitori.filter(x => x !== id) : l.cfg.genitori.concat(id);
      configListaPiano = { settimana: l.da, genitori: gen };
      try { await store.collection("config").doc("listaPiano").set(configListaPiano); } catch (e) { errore(e); }
      ridisegna();
    });
    box.querySelectorAll("[data-lpr]").forEach(b => b.onclick = async () => {
      const r = ricette.find(x => x.id === b.dataset.lpr); if (!r) return;
      const da = calcolaListaPiano().da;
      try {
        for (const x of righeRicetta(r)) await store.collection("spesa_extra").add({ nome: `${x.nome}${x.occhio ? "" : " — " + (x.pz ? fmtPz(x.g) : fmtG(x.g))} (per ${r.nome})`, fatto: false, creato: new Date().toISOString(), alimId: x.x.alimId || null, daPiano: da, perRic: r.id });
        toast(`Ingredienti di ${r.nome} in Spesa`);
      } catch (e) { errore(e); }
    });
  }

  /* ---------- SCONTRINO (v0.34.0) ----------
     Scontrino digitale di Lidl Plus (screenshot) o foto di quello di carta → Claude lo trascrive (#SCONTRINO … #FINE) →
     anteprima da approvare: dispensa aggiornata solo con le spunte, prodotti nuovi proposti (si possono saltare),
     ultimo prezzo pagato per ingrediente (collezione "prezzi", id = alimento) e budget della settimana (collezione "scontrini").
     Nel budget: alimentari + "casa nel budget" (carta igienica, Scottex); "casa" resta fuori.
     Lo scontrino del sabato conta per la settimana che parte la domenica dopo (come la lista dal piano). */
  const BUDGET_SETT = [70, 80];
  const giornoMese = iso => new Date(iso + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" });
  let scontrini = [], prezzi = {}, configScontrino = null;
  const settBudget = iso => isoData(inizioSettimana(piuGiorni(new Date(iso + "T12:00:00"), 1)));
  const pagatoRiga = r => Math.max(0, (Number(r.prezzo) || 0) - (Number(r.sconto) || 0));
  const valoreRiga = r => r.tipo === "sconto" ? -(Number(r.sconto) || 0) : pagatoRiga(r);
  const nelBudget = r => r.tipo !== "casa";
  const budgetScontrino = s => arr2((s.righe || []).filter(nelBudget).reduce((t, r) => t + valoreRiga(r), 0));
  const sommaScontrino = s => arr2((s.righe || []).reduce((t, r) => t + valoreRiga(r), 0));
  const arr2 = n => Math.round(n * 100) / 100;
  const scontriniSett = da => scontrini.filter(s => settBudget(s.data || "") === da).sort((a, b) => (a.data || "").localeCompare(b.data || "") || (a.creato || "").localeCompare(b.creato || ""));
  const luogoPerCategoria = c => ["Latticini", "Proteine", "Verdure"].includes(c) ? "frigo" : "dispensa";
  const chiaveSalta = r => r.alimId ? "a:" + r.alimId : "n:" + normNome(r.nuovoProd ? r.nuovoProd.nome : r.testo);
  const saltaSempre = r => !!(configScontrino && (configScontrino.salta || []).includes(chiaveSalta(r)));

  function leggiScontrinoClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`]/g, "");
    const blocchi = /#\s*SCONTRINO/i.test(t) ? t.split(/#\s*SCONTRINO/i).slice(1).map(b => b.split(/#\s*FINE/i)[0]) : [t];
    return blocchi.map(b => {
      const s = { negozio: "", data: null, totale: null, righe: [] };
      b.split("\n").forEach(riga => {
        const r = riga.trim();
        let m;
        if ((m = r.match(/^negozio\s*:\s*(.*)$/i))) { s.negozio = m[1].trim(); return; }
        if ((m = r.match(/^data\s*:\s*(.*)$/i))) { s.data = dataIt(m[1]); return; }
        if ((m = r.match(/^totale\s*:\s*(.*)$/i))) { s.totale = numIt(m[1]); return; }
        if (!/^[-•–]\s*/.test(r) || !r.includes("|")) return;
        const campi = r.replace(/^[-•–]\s*/, "").split("|").map(x => x.trim()).filter(Boolean);
        const o = { testo: campi[0], prezzo: null, sconto: 0, n: null, kg: null, tipo: "cibo", nome: "", nuovo: "", categoria: null, nessuno: false };
        campi.slice(1).forEach(c => {
          const cl = c.toLowerCase().replace(/\s+/g, " ");
          if (/^(sconto|coupon|buono)\b/.test(cl)) o.sconto += Math.abs(numIt(c) || 0);
          else if (/^casa\b/.test(cl)) o.tipo = /budget/.test(cl) ? "casaBudget" : "casa";
          else if (/^nuovo\s*:/.test(cl)) o.nuovo = c.replace(/^nuovo\s*:\s*/i, "").trim();
          else if ((m = cl.replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*(kg|g)$/))) o.kg = m[2] === "kg" ? Number(m[1]) : Number(m[1]) / 1000;
          else if ((m = cl.match(/^(\d+)\s*(pz|pezzi|conf\.?|confezioni)$/)) || (m = cl.match(/^(\d+)\s*x$/))) o.n = Number(m[1]);
          else if (/€|\beur\b/.test(cl) && o.prezzo == null) o.prezzo = numIt(c);
          else if (gruppoDaTesto(c)) o.categoria = gruppoDaTesto(c);
          else if (c === "?" || /^nessuno$/i.test(c)) o.nessuno = true;
          else if (!o.nome) o.nome = c;
        });
        if (o.prezzo == null && o.sconto) { o.prezzo = 0; o.tipo = "sconto"; }   // buono o sconto sul totale
        if (o.testo && o.prezzo != null) s.righe.push(o);
      });
      if (!s.data) s.data = oggiISO();
      return s;
    }).filter(s => s.righe.length);
  }

  /* abbinamento di una riga: prodotto della dispensa (meglio) → ingrediente del catalogo → prodotto nuovo da proporre */
  function abbinaRigaScontrino(o) {
    const r = Object.assign({}, o, { prodId: null, alimId: null, modo: null, dispensa: false, nConf: Math.max(1, Math.min(30, o.n || 1)), nuovoProd: null });
    if (o.tipo === "casa" || o.tipo === "sconto") return r;
    const pr = !o.nuovo && o.nome && prodotti.find(p => normNome(p.nome) === normNome(o.nome));
    if (pr) { r.prodId = pr.id; r.alimId = pr.alimentoId || null; r.modo = "auto"; r.dispensa = true; return r; }
    if (!o.nessuno && !o.nuovo && o.nome) {
      const ab = abbinaAlimentoNome(o.nome);
      if (ab) {
        r.alimId = ab.alimId; r.modo = ab.modo;
        const p2 = prodotti.find(p => p.alimentoId === ab.alimId && !finito(p)) || prodotti.find(p => p.alimentoId === ab.alimId);
        if (p2) { r.prodId = p2.id; r.dispensa = true; return r; }
      }
    }
    if (o.tipo === "casaBudget") return r;   // carta igienica e Scottex: in dispensa solo se ci sono già
    proponiNuovoProdotto(r);
    return r;
  }
  function proponiNuovoProdotto(r) {
    const al = r.alimId && alimenti.find(a => a.id === r.alimId);
    const cat = r.categoria || (al && GRUPPI_ALIM.includes(al.gruppo) ? al.gruppo : null);
    r.prodId = null;
    r.nuovoProd = { nome: r.nuovo || (al ? al.nome : r.nome || r.testo), marca: "", luogo: luogoPerCategoria(cat), categoria: cat, conf: Array(r.nConf).fill(3) };
    r.dispensa = !saltaSempre(r);
  }

  /* ultimo prezzo pagato per un ingrediente: prezzo pieno della riga (prima degli sconti), a confezione e, se si sa il peso, al kg */
  function prezzoDaRiga(r, s) {
    const pr = r.prodId && prodotti.find(p => p.id === r.prodId);
    const confG = pr && Number(pr.pesoConf) > 0 ? Number(pr.pesoConf) : null;
    const pieno = Number(r.prezzo) || 0;
    if (!pieno) return null;
    const out = { euro: null, perKg: null, confG, ultimo: arr2(pagatoRiga(r)), kg: r.kg || null, n: r.kg ? null : r.nConf, data: s.data, negozio: s.negozio || "", testo: r.testo, sconto: Number(r.sconto) || 0, aggiornato: new Date().toISOString() };
    if (r.kg) out.perKg = arr2(pieno / r.kg);
    else { out.euro = arr2(pieno / r.nConf); if (confG) out.perKg = arr2(out.euro / confG * 1000); }
    return out;
  }
  function costoAbituale(r) {
    const pr = prezzi[r.id]; if (!pr) return null;
    const g = r.manca != null ? r.manca : r.g + (r.pz && r.al && pesoPezzoAl(r.al) ? r.pz * pesoPezzoAl(r.al) : 0);
    const p = prodottoDi(r.id), confG = pr.confG || (p ? Number(p.pesoConf) : 0);
    if (pr.euro && confG && g) return Math.max(1, Math.ceil(g / confG - 0.05)) * pr.euro;
    if (pr.perKg && g && !pr.euro) return g / 1000 * pr.perKg;
    if (pr.euro) return pr.euro;
    return pr.ultimo != null ? pr.ultimo : null;
  }
  /* stima di una riga della lista dal piano: prima l'offerta, poi l'ultimo prezzo dello scontrino */
  function costoRiga(r) {
    const o = offertaPer(r.id), c = costoStimato(r, o);
    if (c != null) return { c, da: "offerta" };
    const a = costoAbituale(r);
    return a != null ? { c: a, da: "scontrino" } : null;
  }

  function testoScontrinoPerClaude() {
    const perGruppo = GRUPPI_ALIM.map(g => [g, alimenti.filter(a => (GRUPPI_ALIM.includes(a.gruppo) ? a.gruppo : "Altro") === g).map(a => a.nome).sort((x, y) => x.localeCompare(y, "it"))]).filter(([, l]) => l.length);
    const disp = [...new Set(prodotti.map(p => p.nome))].sort((x, y) => x.localeCompare(y, "it"));
    return `APP PASTI · scontrino per Claude (${new Date().toLocaleDateString("it-IT")})

Ti mando lo scontrino della spesa: lo screenshot dello scontrino digitale di Lidl Plus oppure la foto di quello di carta. Trascrivilo tra #SCONTRINO e #FINE, una riga per prodotto:

#SCONTRINO
negozio: Lidl
data: 12/12/2026
totale: 74,35 €
- YOGURT GRECO 0% | 2 pz | 2,38 € | Yogurt greco 0%
- PETTO DI POLLO | 0,734 kg | 7,27 € | Petto di pollo
- PANETTONE CLASSICO | 4,49 € | sconto 0,50 € | nuovo: Panettone | Colazione e snack
- CARTA IGIENICA 10 ROTOLI | 3,49 € | casa nel budget
- DETERSIVO PIATTI | 1,99 € | casa
#FINE

In alto: negozio, data e il totale pagato come è scritto sullo scontrino.
Campi della riga, separati da "|":
1. il nome come è scritto sullo scontrino
2. quantità, solo se serve: "2 pz" per più pezzi uguali, oppure il peso in kg per quello venduto a peso (frutta, verdura, carne, formaggi)
3. prezzo della riga in €, prima degli sconti (per 2 pezzi, il prezzo dei 2 pezzi)
4. "sconto 0,50 €" se sotto il prodotto c'è uno sconto o un coupon Lidl Plus: non toglierlo dal prezzo, scrivilo qui. Uno sconto sul totale (buono) va in una riga a parte: "- BUONO | sconto 2,00 €"
5. a cosa corrisponde:
   - il nome esatto di un prodotto della mia dispensa (lista qui sotto): è la scelta migliore
   - altrimenti il nome esatto di un ingrediente del catalogo (lista qui sotto)
   - altrimenti "nuovo: nome generico senza marca" e poi la categoria, una di: ${GRUPPI_ALIM.join(", ")}
   - "casa nel budget" per carta igienica e Scottex (carta da cucina)
   - "casa" per tutto il resto che non si mangia (detersivi, igiene, sacchetti, cose per la casa): resta fuori dal budget
Non inventare: se una riga non si legge, scrivi quello che si legge e metti ? al posto dell'abbinamento. Alla fine controlla che la somma delle righe, meno gli sconti, faccia il totale.

PRODOTTI NELLA MIA DISPENSA:
${disp.length ? disp.join("; ") : "(ancora nessuno)"}

INGREDIENTI NEL CATALOGO:
${perGruppo.map(([g, l]) => g + ": " + l.join("; ")).join("\n")}`;
  }

  function importaScontrino() {
    apriScheda(`<h3>🧾 Scontrino</h3>
      <p class="muted small" style="margin:-6px 0 8px">1. "Copia formato per Claude" e incollalo in una chat del Project con lo screenshot dello scontrino digitale di Lidl Plus (o la foto di quello di carta). 2. Incolla qui la risposta: prima di salvare controlli tutto.</p>
      <textarea id="isTesto" rows="10" placeholder="#SCONTRINO&#10;data: …&#10;totale: …&#10;- PRODOTTO | prezzo | …&#10;#FINE"></textarea>
      <p class="muted small" id="isMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="isCopia">Copia formato per Claude</button><button class="btn primario" id="isLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#isCopia", s).onclick = () => copiaTestoClaude(testoScontrinoPerClaude(), "Copiato: incollalo nella chat con Claude insieme allo scontrino");
      $("#isLeggi", s).onclick = () => {
        const letti = leggiScontrinoClaude($("#isTesto", s).value);
        if (!letti.length) { $("#isMsg", s).textContent = "Non trovo righe: servono righe che iniziano con “-”, con almeno nome | prezzo."; return; }
        chiudi(); setTimeout(() => anteprimaScontrino(letti, 0), 60);
      };
    });
  }

  function anteprimaScontrino(letti, k) {
    const sc = letti[k];
    const righe = sc.righe.map(abbinaRigaScontrino);
    const doppio = sc.totale != null && scontrini.find(x => x.data === sc.data && Math.abs((Number(x.totale) || 0) - sc.totale) < 0.01);
    apriScheda(`<div id="asCorpo"></div>`, (s, chiudi) => {
      const disegna = () => {
        const tot = sommaScontrino({ righe }), bud = budgetScontrino({ righe }), sett = settBudget(sc.data);
        const nonTorna = sc.totale != null && Math.abs(tot - sc.totale) > 0.02;
        const nDisp = righe.filter(r => r.dispensa && (r.prodId || r.nuovoProd)).length;
        const gruppi = [
          ["Nuovi: li aggiungo in dispensa?", righe.map((r, i) => [r, i]).filter(([r]) => r.nuovoProd)],
          ["Già in dispensa", righe.map((r, i) => [r, i]).filter(([r]) => !r.nuovoProd && r.prodId)],
          ["Altro nel budget", righe.map((r, i) => [r, i]).filter(([r]) => !r.nuovoProd && !r.prodId && r.tipo !== "casa")],
          ["Casa: fuori dal budget", righe.map((r, i) => [r, i]).filter(([r]) => r.tipo === "casa")]
        ].filter(([, l]) => l.length);
        $("#asCorpo", s).innerHTML = `
          <h3>🧾 ${esc(sc.negozio || "Scontrino")} · ${esc(giornoBreve(sc.data))}</h3>
          ${letti.length > 1 ? `<p class="small muted" style="margin:-8px 0 6px">Scontrino ${k + 1} di ${letti.length}</p>` : ""}
          <div class="sc-riepilogo">
            <div><span class="small muted">Nel budget</span><b id="asBudget">${euro(bud)}</b><span class="small muted">settimana dal ${esc(giornoMese(sett))}</span></div>
            <div><span class="small muted">Totale</span><b>${euro(sc.totale != null ? sc.totale : tot)}</b><span class="small muted">${righe.length} righe</span></div>
          </div>
          ${nonTorna ? `<p class="avviso-sc">⚠️ La somma delle righe (${euro(tot)}) non fa il totale (${euro(sc.totale)}): forse manca una riga o uno sconto. Puoi salvare lo stesso o chiedere a Claude di ricontrollare.</p>` : ""}
          ${doppio ? `<p class="avviso-sc">⚠️ Uno scontrino con la stessa data e lo stesso totale è già salvato.</p>` : ""}
          <p class="muted small" style="margin:6px 2px 8px">Spunta quello che va in dispensa (+ confezioni piene). Il prezzo si salva per l'ingrediente collegato e serve alla stima della lista dal piano.</p>
          ${gruppi.map(([t, l]) => `<p class="sotto-gruppo">${esc(t)}</p>${l.map(([r, i]) => rigaAnteprima(r, i)).join("")}`).join("")}
          <div class="azioni"><button class="btn" id="asAnnulla">Annulla</button><button class="btn primario" id="asOk">Salva${nDisp ? ` · ${nDisp} in dispensa` : ""}</button></div>`;
        s.querySelectorAll("[data-asdisp]").forEach(c => c.onchange = () => { righe[Number(c.dataset.asdisp)].dispensa = c.checked; disegna(); });
        s.querySelectorAll("[data-asn]").forEach(b => b.onclick = async () => {
          const r = righe[Number(b.dataset.asn)];
          const q = await chiediQuantita({ titolo: r.testo, testo: "Quante confezioni vanno in dispensa?", valore: r.nConf, unita: "conf.", conferma: "Ok" });
          if (q && q.qta > 0) { r.nConf = Math.min(30, Math.round(q.qta)); if (r.nuovoProd) r.nuovoProd.conf = Array(r.nConf).fill(3); }
          disegna();
        });
        s.querySelectorAll("[data-asmod]").forEach(b => b.onclick = () => {
          const r = righe[Number(b.dataset.asmod)], np = r.nuovoProd;
          modificaRigaDispensa(Object.assign(np, { es: null }), () => {
            if (np.es) { r.prodId = np.es.id; r.alimId = r.alimId || np.es.alimentoId || null; r.nuovoProd = null; r.dispensa = true; r.modo = "auto"; }
            else { if (np.alimId && !r.alimId) { r.alimId = np.alimId; r.modo = np.modoAl; } r.nConf = Math.max(1, np.conf.length); }
            disegna();
          });
        });
        s.querySelectorAll("[data-ascam]").forEach(b => b.onclick = () => cambiaRigaScontrino(righe[Number(b.dataset.ascam)], disegna));
        $("#asAnnulla", s).onclick = chiudi;
        $("#asOk", s).onclick = async () => {
          const btn = $("#asOk", s); btn.disabled = true; btn.textContent = "Salvo…";
          try {
            const n = await salvaScontrino(sc, righe);
            chiudi(); toast(`Scontrino salvato · ${euro(budgetScontrino({ righe }))} nel budget${n ? ` · ${n} in dispensa` : ""}`);
            if (k + 1 < letti.length) setTimeout(() => anteprimaScontrino(letti, k + 1), 300);
          } catch (e) { btn.disabled = false; btn.textContent = "Salva"; errore(e); }
        };
      };
      disegna();
    });
  }
  function rigaAnteprima(r, i) {
    const al = r.alimId && alimenti.find(a => a.id === r.alimId), pr = r.prodId && prodotti.find(p => p.id === r.prodId);
    const qta = r.kg ? fmtG(r.kg * 1000) : r.n > 1 ? `${r.n} pz` : "";
    const prezzo = `${qta ? esc(qta) + " · " : ""}<b>${euro(r.tipo === "sconto" ? -r.sconto : pagatoRiga(r))}</b>${r.sconto && r.tipo !== "sconto" ? ` <span class="muted">(${euro(r.prezzo)} − sconto ${euro(r.sconto)})</span>` : ""}`;
    const stato = r.tipo === "casa" || r.tipo === "sconto" ? "spento" : r.nuovoProd ? "nuovo" : r.modo === "proposto" ? "forse" : r.prodId || al ? "ok" : "";
    let dove = "";
    if (r.tipo === "casa") dove = `<span class="muted">casa · fuori dal budget</span>`;
    else if (r.tipo === "sconto") dove = `<span class="muted">sconto sul totale</span>`;
    else if (pr) dove = `→ 🧺 ${esc(pr.nome)} <span class="muted">· ora ${esc(descrConf(confDi(pr)))}</span>`;
    else if (r.nuovoProd) dove = `→ 🆕 ${esc(r.nuovoProd.nome)} <span class="muted">· ${esc(nomeLuogo(r.nuovoProd.luogo))}${r.nuovoProd.categoria ? " · " + esc(r.nuovoProd.categoria) : ""}</span>`;
    else dove = `<span class="muted">${r.tipo === "casaBudget" ? "casa · nel budget" : "non in dispensa"}</span>`;
    const ingr = r.tipo === "casa" || r.tipo === "sconto" ? "" : al ? `<div class="small">💶 prezzo per: ${esc(al.nome)}${r.modo === "proposto" ? ` <span class="tag warn">da confermare</span>` : ""}</div>` : r.tipo === "cibo" ? `<div class="small muted">💶 nessun ingrediente collegato: il prezzo non si salva</div>` : "";
    const spunta = r.prodId || r.nuovoProd ? `<div class="sc-disp"><label class="spunta piccola" style="margin:0"><input type="checkbox" data-asdisp="${i}" ${r.dispensa ? "checked" : ""}> ${r.nuovoProd ? "Aggiungi in dispensa" : "In dispensa"}</label><button type="button" class="btn piccolo" data-asn="${i}"${r.dispensa ? "" : " disabled"}>+${r.nConf} conf.</button></div>` : "";
    return `<div class="ab-riga ${stato}${r.nuovoProd && !r.dispensa ? " saltato" : ""}">
      <div class="ab-testo"><b>${esc(r.testo)}</b> <span class="small">${prezzo}</span>
        <div class="small">${dove}</div>${ingr}${spunta}</div>
      <div class="ab-azioni">${r.nuovoProd ? `<button type="button" class="btn piccolo" data-asmod="${i}">Modifica</button>` : ""}${r.tipo !== "sconto" ? `<button type="button" class="btn piccolo" data-ascam="${i}">Cambia</button>` : ""}</div></div>`;
  }
  /* "Cambia": prodotto della dispensa, ingrediente per il prezzo, tipo (alimentare / casa nel budget / casa) */
  function cambiaRigaScontrino(r, poi) {
    apriScheda(`<h3 style="text-transform:none">${esc(r.testo)}</h3>
      <div class="menu-voci">
        <button type="button" class="menu-voce" id="crProd"><b>🧺 Prodotto della dispensa</b><span class="small muted">${r.prodId ? esc((prodotti.find(p => p.id === r.prodId) || {}).nome || "") : "Collega a un prodotto che hai già"}</span></button>
        ${r.prodId ? `<button type="button" class="menu-voce" id="crNuovo"><b>🆕 Prodotto nuovo</b><span class="small muted">Non è nessuno di quelli in dispensa</span></button>` : ""}
        <button type="button" class="menu-voce" id="crIngr"><b>💶 Ingrediente per il prezzo</b><span class="small muted">${r.alimId ? esc(nomeAlimId(r.alimId)) : "Scegli dal catalogo (o crealo)"}</span></button>
      </div>
      <div class="campo" style="margin-top:12px"><span>Che cos'è</span><div class="scelta" id="crTipo"><button type="button" data-v="cibo">Alimentare</button><button type="button" data-v="casaBudget">Casa nel budget</button><button type="button" data-v="casa">Casa, fuori</button></div></div>
      <div class="azioni"><button class="btn primario" id="crOk">Fatto</button></div>`, (s, chiudi) => {
      const fine = () => { chiudi(); poi(); };
      scelta($("#crTipo", s), r.tipo, v => {
        r.tipo = v;
        if (v === "casa") { r.prodId = null; r.nuovoProd = null; r.dispensa = false; }
        else if (v === "cibo" && !r.prodId && !r.nuovoProd) proponiNuovoProdotto(r);
      });
      $("#crOk", s).onclick = fine;
      $("#crProd", s).onclick = () => { chiudi(); scegliProdotto(r.nome || r.testo, p => { if (p) { r.prodId = p.id; r.nuovoProd = null; r.dispensa = true; if (r.tipo === "casa") r.tipo = "cibo"; if (p.alimentoId) { r.alimId = p.alimentoId; r.modo = "auto"; } } poi(); }); };
      const bn = $("#crNuovo", s); if (bn) bn.onclick = () => { if (r.tipo === "casa") r.tipo = "cibo"; proponiNuovoProdotto(r); r.dispensa = true; fine(); };
      $("#crIngr", s).onclick = () => { chiudi(); scegliAlimento(r.nome || r.testo, al => { if (al && !al.prep) { r.alimId = al.id; r.modo = "auto"; if (r.nuovoProd && !r.nuovo) r.nuovoProd.nome = al.nome; if (r.nuovoProd && !r.nuovoProd.categoria && GRUPPI_ALIM.includes(al.gruppo)) { r.nuovoProd.categoria = al.gruppo; r.nuovoProd.luogo = luogoPerCategoria(al.gruppo); } } poi(); }); };
    });
  }
  function scegliProdotto(cercaIniziale, onScelta) {
    apriScheda(`<h3>Scegli dalla dispensa</h3>
      <input class="cerca" id="spCerca" type="search" placeholder="Cerca un prodotto…" value="${esc(cercaIniziale || "")}" autocomplete="off">
      <div id="spLista" class="lista" style="margin-top:8px"></div>
      <div class="azioni"><button class="btn" id="spAnnulla">Annulla</button></div>`, (s, chiudi) => {
      const disegna = () => {
        const parole = normNome($("#spCerca", s).value).split(" ").filter(w => w.length > 2 && !PAROLE_VUOTE.includes(w));
        const punti = p => { const n = normNome(p.nome); return parole.filter(w => n.includes(w.slice(0, 5))).length; };
        const lista = prodotti.map(p => [p, punti(p)]).filter(([, k]) => !parole.length || k > 0).sort((a, b) => b[1] - a[1] || (a[0].nome || "").localeCompare(b[0].nome || "", "it")).slice(0, 40).map(([p]) => p);
        const tutti = !lista.length && parole.length ? prodotti.slice().sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it")) : lista;
        $("#spLista", s).innerHTML = (!lista.length && parole.length ? `<p class="muted small" style="margin:8px">Nessun prodotto con questo nome: eccoli tutti.</p>` : "") + tutti.map(p => `<div class="riga"><div class="info"><button class="apri" data-spp="${p.id}"><div class="nome">${esc(p.nome)}</div><div class="sotto"><span>${esc(nomeLuogo(p.luogo))}</span><span>${esc(descrConf(confDi(p)))}</span></div></button></div></div>`).join("");
        s.querySelectorAll("[data-spp]").forEach(b => b.onclick = () => { chiudi(); onScelta(prodotti.find(p => p.id === b.dataset.spp)); });
      };
      $("#spCerca", s).oninput = disegna; disegna();
      $("#spAnnulla", s).onclick = () => { chiudi(); onScelta(null); };
    });
  }

  async function salvaScontrino(sc, righe) {
    const ora = new Date().toISOString();
    let nDisp = 0;
    for (const r of righe) {
      if (r.tipo === "casa" || r.tipo === "sconto" || !r.dispensa) continue;
      if (r.prodId) {
        const p = prodotti.find(x => x.id === r.prodId); if (!p) continue;
        if (await salvaConf(p, confDi(p).concat(Array(r.nConf).fill(3)), { tipo: "comprato", separato: true, patch: { inLista: false } })) nDisp++;
      } else if (r.nuovoProd) {
        const np = r.nuovoProd;
        const dati = { nome: np.nome, marca: np.marca || null, luogo: np.luogo, modo: "conf", conf: ordinaConf(np.conf && np.conf.length ? np.conf : Array(r.nConf).fill(3)), base: false, categoria: np.categoria || null, alimentoId: r.alimId || null, pesoConf: null, scadenza: null, orto: false, note: "", creato: ora, aggiornato: ora };
        const ref = await store.collection("prodotti").add(dati);
        r.prodId = ref && ref.id;
        registra({ tipo: "nuovo", separato: true, prodId: r.prodId, nome: np.nome, a: dati.conf, livello: true });
        nDisp++;
      }
    }
    /* in Spesa: le voci aggiunte a mano o dal piano per questi ingredienti diventano spuntate */
    const ids = new Set(righe.filter(r => r.alimId && r.tipo !== "casa").map(r => r.alimId));
    for (const x of extra.filter(x => !x.fatto && x.alimId && ids.has(x.alimId))) await store.collection("spesa_extra").doc(x.id).update({ fatto: true });
    /* ultimo prezzo per ingrediente (lo scontrino più recente vince) */
    for (const r of righe) {
      if (!r.alimId || r.tipo === "casa" || r.tipo === "sconto" || (prezzi[r.alimId] && (prezzi[r.alimId].data || "") > sc.data)) continue;
      const pz = prezzoDaRiga(r, sc); if (pz) { await store.collection("prezzi").doc(r.alimId).set(pz); prezzi[r.alimId] = pz; }
    }
    /* prodotti nuovi saltati: la prossima volta partono già saltati */
    const salta = new Set((configScontrino && configScontrino.salta) || []);
    righe.filter(r => r.nuovoProd).forEach(r => { if (r.dispensa) salta.delete(chiaveSalta(r)); else salta.add(chiaveSalta(r)); });
    await store.collection("config").doc("scontrino").set(Object.assign({}, configScontrino || {}, { salta: [...salta] }));
    const doc = {
      data: sc.data, negozio: sc.negozio || "", totale: sc.totale != null ? sc.totale : sommaScontrino({ righe }), creato: ora,
      righe: righe.map(r => ({ testo: r.testo, prezzo: Number(r.prezzo) || 0, sconto: Number(r.sconto) || 0, n: r.n || null, kg: r.kg || null, tipo: r.tipo, alimId: r.alimId || null, prodId: r.prodId || null, dispensa: !!(r.dispensa && r.prodId) }))
    };
    doc.budget = budgetScontrino(doc);
    await store.collection("scontrini").add(doc);
    return nDisp;
  }

  /* riquadro in cima a Spesa: quanto è stato speso nella settimana (scontrini) rispetto al budget */
  function htmlBudget() {
    const da = settBudget(oggiISO()), lista = scontriniSett(da);
    const spesi = arr2(lista.reduce((t, s) => t + budgetScontrino(s), 0));
    const [min, max] = BUDGET_SETT, perc = Math.min(100, Math.round(spesi / max * 100));
    const stato = spesi > max ? `<span class="tag warn">${euro(arr2(spesi - max))} sopra</span>` : lista.length ? `<span class="muted">restano ${euro(arr2(Math.max(0, min - spesi)))}–${euro(arr2(max - spesi))}</span>` : "";
    return `<div class="budget-sett">
      <div class="bs-testa"><span>🧾 Spesa della settimana dal ${esc(giornoMese(da))}</span><b>${euro(spesi)}</b></div>
      <div class="giro-barra bs-barra${spesi > max ? " sopra" : ""}" aria-hidden="true"><i style="width:${perc}%"></i><span class="bs-min" style="left:${Math.round(min / max * 100)}%"></span></div>
      <div class="small bs-info"><span class="muted">budget ${min}–${max} € · ${lista.length ? `${lista.length} ${lista.length === 1 ? "scontrino" : "scontrini"}` : "nessuno scontrino"}</span>${stato}</div>
      ${!lista.length ? `<p class="small muted" style="margin:6px 0 0">Dopo la spesa: screenshot dello scontrino digitale di Lidl Plus (o foto di quello di carta) a Claude, poi importa qui la risposta.</p>` : ""}
      <div class="azioni-valori" style="margin:8px 0 0"><button class="btn primario piccolo" id="scImporta">🧾 Scontrino</button>${scontrini.length ? `<button class="btn piccolo" id="scStorico">Storico</button>` : ""}<button class="btn piccolo" id="scFormato">Copia formato per Claude</button></div>
    </div>`;
  }
  function collegaBudget(root) {
    const bi = $("#scImporta", root); if (bi) bi.onclick = importaScontrino;
    const bs = $("#scStorico", root); if (bs) bs.onclick = storicoScontrini;
    const bf = $("#scFormato", root); if (bf) bf.onclick = () => copiaTestoClaude(testoScontrinoPerClaude(), "Copiato: incollalo nella chat con Claude insieme allo scontrino");
  }
  function storicoScontrini() {
    const sett = [...new Set(scontrini.map(s => settBudget(s.data || "")))].sort().reverse();
    apriScheda(`<h3>Scontrini</h3>
      <p class="muted small" style="margin:-6px 0 8px">Per settimana, da domenica a sabato (lo scontrino del sabato conta per la settimana dopo). Nel budget: alimentari, carta igienica e Scottex.</p>
      ${sett.map(da => {
        const l = scontriniSett(da), tot = arr2(l.reduce((t, s) => t + budgetScontrino(s), 0));
        return `<p class="sotto-gruppo">Dal ${esc(giornoMese(da))} · ${euro(tot)}${tot > BUDGET_SETT[1] ? " ⚠️" : ""}</p><div class="lista">${l.map(s => `<div class="riga"><div class="info"><button class="apri" data-sco="${s.id}"><div class="nome">${esc(giornoBreve(s.data))} · ${esc(s.negozio || "Scontrino")}</div><div class="sotto"><span><b>${euro(budgetScontrino(s))}</b> nel budget</span><span class="muted">totale ${euro(s.totale)} · ${(s.righe || []).length} righe</span></div></button></div></div>`).join("")}</div>`;
      }).join("")}
      <div class="azioni"><button class="btn primario" id="ssChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#ssChiudi", s).onclick = chiudi;
      s.querySelectorAll("[data-sco]").forEach(b => b.onclick = () => { chiudi(); setTimeout(() => vediScontrino(b.dataset.sco), 60); });
    });
  }
  function vediScontrino(id) {
    const sc = scontrini.find(x => x.id === id); if (!sc) return;
    const tipo = r => r.tipo === "casa" ? "casa, fuori" : r.tipo === "casaBudget" ? "casa nel budget" : r.tipo === "sconto" ? "sconto" : "";
    apriScheda(`<h3>🧾 ${esc(sc.negozio || "Scontrino")} · ${esc(giornoBreve(sc.data))}</h3>
      <p class="small" style="margin:-6px 0 8px"><b>${euro(budgetScontrino(sc))}</b> nel budget · totale ${euro(sc.totale)}</p>
      <div class="lista">${(sc.righe || []).map(r => `<div class="riga"><div class="info"><div class="nome" style="white-space:normal">${esc(r.testo)}</div><div class="sotto"><span><b>${euro(valoreRiga(r))}</b></span>${r.kg ? `<span>${fmtG(r.kg * 1000)}</span>` : r.n > 1 ? `<span>${r.n} pz</span>` : ""}${r.alimId ? `<span>→ ${esc(nomeAlimId(r.alimId))}</span>` : ""}${tipo(r) ? `<span class="tag casa">${tipo(r)}</span>` : ""}${r.dispensa ? `<span class="tag ok-tag">in dispensa</span>` : ""}</div></div></div>`).join("")}</div>
      <div class="azioni"><button class="btn pericolo" id="vsElimina">Elimina</button><button class="btn" id="vsIndietro">‹ Scontrini</button></div>`, (s, chiudi) => {
      $("#vsIndietro", s).onclick = () => { chiudi(); setTimeout(storicoScontrini, 60); };
      $("#vsElimina", s).onclick = async () => {
        if (!confirm("Eliminare questo scontrino? Esce dal budget; la dispensa e i prezzi salvati restano come sono.")) return;
        try { await store.collection("scontrini").doc(id).delete(); chiudi(); toast("Scontrino eliminato"); } catch (e) { errore(e); }
      };
    });
  }

  function renderSpesa() {
    const bassi = prodotti.filter(inSpesa).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    const daRifare = prep.filter(prepBassa).sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "it"));
    const aMano = extra.slice().sort((a, b) => (a.fatto === b.fatto ? (a.creato || "").localeCompare(b.creato || "") : a.fatto ? 1 : -1));
    view.innerHTML = `
      ${configPiano && configPiano.stimaSpesa != null ? `<div class="stima-spesa">🤖 Stima di Claude per la settimana dal ${esc(new Date(configPiano.settimana + "T12:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "short" }))}: <b>~${nInt(configPiano.stimaSpesa)} €</b> <span class="muted">(budget 70–80 €)</span></div>` : ""}
      <div id="budgetSett">${htmlBudget()}</div>
      <div id="listaPiano">${htmlListaPiano()}</div>
      <div id="offerte">${sezioneOfferte()}</div>
      <div class="due" style="grid-template-columns:1fr auto;margin:14px 0 6px">
        <input class="cerca" id="nuovoExtra" placeholder="Aggiungi qualcosa a mano…" autocomplete="off" style="margin:0">
        <button class="btn primario piccolo" id="addExtra">Aggiungi</button>
      </div>
      ${daRifare.length ? `<h2 class="gruppo">Da rifare in casa</h2><div class="lista">${daRifare.map(x => `
        <div class="riga"><div class="info"><div class="nome">${esc(x.nome)}</div>
          <div class="sotto"><span>ne restano ${fmtQta(x)}</span></div></div>
          <button class="btn piccolo" data-rifatto="${x.id}">Rifatto</button></div>`).join("")}</div>` : ""}
      ${bassi.length ? `<h2 class="gruppo">Dalla dispensa</h2><div class="lista">${bassi.map(p => `
        <div class="riga"><div class="info"><div class="nome">${esc(p.nome)}</div>
          <div class="sotto"><span>${esc(nomeLuogo(p.luogo))}</span><span>· ${descrConf(confDi(p))}</span></div></div>
          <button class="btn piccolo" data-preso="${p.id}">Preso</button></div>`).join("")}</div>` : ""}
      ${aMano.length ? `<h2 class="gruppo">Aggiunti a mano</h2><div class="lista">${aMano.map(x => `
        <label class="riga"><input type="checkbox" data-extra="${x.id}" ${x.fatto ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--acc)">
          <div class="info"><div class="nome" style="${x.fatto ? "text-decoration:line-through;opacity:.55" : ""}">${esc(x.nome)}</div></div></label>`).join("")}</div>
        ${aMano.some(x => x.fatto) ? `<div class="azioni"><button class="btn" id="pulisci">Togli quelli spuntati</button></div>` : ""}` : ""}
      ${!bassi.length && !aMano.length && !daRifare.length ? `<div class="vuoto"><b>Niente nella lista</b>Qui finiscono da sole le basi quasi finite, più quello che aggiungi a mano.</div>` : ""}`;

    const aggiungi = async () => {
      const inp = $("#nuovoExtra"); const nome = inp.value.trim(); if (!nome) return;
      try { await store.collection("spesa_extra").add({ nome, fatto: false, creato: new Date().toISOString() }); } catch (e) { errore(e); }
    };
    $("#addExtra").onclick = aggiungi;
    collegaOfferte($("#offerte"));
    collegaBudget($("#budgetSett"));
    collegaListaPiano(view);
    $("#nuovoExtra").onkeydown = e => { if (e.key === "Enter") aggiungi(); };
    view.querySelectorAll("[data-preso]").forEach(b => b.onclick = () => preso(b.dataset.preso));
    view.querySelectorAll("[data-rifatto]").forEach(b => b.onclick = () => rifatto(b.dataset.rifatto));
    view.querySelectorAll("[data-extra]").forEach(c => c.onchange = () => store.collection("spesa_extra").doc(c.dataset.extra).update({ fatto: c.checked }).catch(errore));
    const pul = $("#pulisci");
    if (pul) pul.onclick = async () => { try { for (const x of extra.filter(x => x.fatto)) await store.collection("spesa_extra").doc(x.id).delete(); } catch (e) { errore(e); } };
  }

  /* "Preso": chiede quante confezioni nuove (piene) sono state comprate */
  async function preso(id) {
    const p = prodotti.find(x => x.id === id); if (!p) return;
    const r = await chiediQuantita({ titolo: p.nome, testo: "Quante confezioni hai comprato?", valore: 1, unita: "conf.", conferma: "Aggiungi" });
    if (!r || !(r.qta > 0)) return;
    const nuove = confDi(p).concat(Array(Math.min(30, Math.round(r.qta))).fill(3));
    if (await salvaConf(p, nuove, { tipo: "comprato", separato: true, patch: { inLista: false } })) toast(`${p.nome} aggiornato`);
  }

  /* ---------- ABBINAMENTI (v0.28.0) ----------
     Galleria di ingredienti (collezione "sapori": nome, tipo, emoji, abb) divisi per tipo (config "sapori".tipi, modificabili).
     abb = { idAltroIngrediente: { pref, piace: "G"|"F"|"GF"|"no"|null, nota } } ed è copiato su tutti e due gli ingredienti:
     un abbinamento vale nei due sensi. Collegati al catalogo per nome. Base di partenza da Claude (#ABBINAMENTI). */
  const TIPI_SAPORI_BASE = [
    { id: "spezie", nome: "Spezie", emoji: "🌶️" }, { id: "erbe", nome: "Erbe aromatiche", emoji: "🌿" }, { id: "sali", nome: "Sali", emoji: "🧂" },
    { id: "verdure", nome: "Verdure", emoji: "🥕" }, { id: "frutta", nome: "Frutta", emoji: "🍎" }, { id: "carne", nome: "Carne", emoji: "🍗" },
    { id: "pesce", nome: "Pesce", emoji: "🐟" }, { id: "latticini", nome: "Latticini e formaggi", emoji: "🧀" }, { id: "uova", nome: "Uova", emoji: "🥚" },
    { id: "legumi", nome: "Legumi", emoji: "🫘" }, { id: "cereali", nome: "Cereali e pasta", emoji: "🌾" }, { id: "secca", nome: "Frutta secca e semi", emoji: "🥜" },
    { id: "condimenti", nome: "Condimenti e salse", emoji: "🫒" }, { id: "dolci", nome: "Dolci", emoji: "🍫" }, { id: "altro", nome: "Altro", emoji: "✨" }
  ];
  let sapori = [], configSapori = null, filtroTipoS = "", cercaS = "";
  const tipiSapori = () => (configSapori && Array.isArray(configSapori.tipi) && configSapori.tipi.length ? configSapori.tipi : TIPI_SAPORI_BASE);
  const tipoSapore = id => tipiSapori().find(t => t.id === id) || tipiSapori().find(t => t.id === "altro") || { id: "altro", nome: "Altro", emoji: "✨" };
  const emojiSapore = x => x.emoji || tipoSapore(x.tipo).emoji;
  const coloreTipo = id => COLORI_SCH[Math.max(0, tipiSapori().findIndex(t => t.id === id)) % COLORI_SCH.length];
  const abbDi = x => Object.entries(x.abb || {}).map(([id, v]) => [sapori.find(y => y.id === id), v || {}]).filter(([y]) => y);
  const PIACE = { G: "Giada", F: "Francesco", GF: "Tutti e due", no: "Non ci piace" };
  function tipoDaTesto(t) {
    const x = normNome(t); if (!x) return null;
    const l = tipiSapori();
    const k = l.find(y => normNome(y.nome) === x) || l.find(y => normNome(y.nome).split(" ")[0] === x.split(" ")[0]) || l.find(y => normNome(y.nome).startsWith(x.slice(0, 5)));
    return k ? k.id : null;
  }
  const saporeDaNome = n => sapori.find(s => normNome(s.nome) === normNome(n));
  const alimentoDiSapore = s => alimenti.find(a => normNome(a.nome) === normNome(s.nome)) || alimenti.find(a => normNome(a.nome).split(" ")[0] === normNome(s.nome));
  const saporeDiAlimento = a => a && (saporeDaNome(a.nome) || sapori.find(s => normNome(a.nome).split(" ")[0] === normNome(s.nome)));
  const salvaTipiSapori = tipi => store.collection("config").doc("sapori").update({ tipi });

  function renderAbbinamenti() {
    view.innerHTML = `
      <div class="cerca-altro"><input class="cerca" id="cercaS" type="search" placeholder="Cerca un ingrediente…" value="${esc(cercaS)}" autocomplete="off"><button type="button" class="btn piccolo" id="sapAltro">⋯ Altro</button></div>
      <div class="chips" id="chipsS" style="margin-top:10px"></div>
      <div id="galleria"></div>`;
    $("#cercaS").oninput = e => { cercaS = e.target.value; renderGalleria(); };
    $("#sapAltro").onclick = menuSapori;
    renderChipsSapori();
    renderGalleria();
  }
  function renderChipsSapori() {
    const el = $("#chipsS"); if (!el) return;
    const conta = id => sapori.filter(s => tipoSapore(s.tipo).id === id).length;
    if (filtroTipoS && !conta(filtroTipoS)) filtroTipoS = "";
    el.innerHTML = `<button class="chip" data-v="">Tutti<span class="n">${sapori.length}</span></button>` + tipiSapori().map(t => { const n = conta(t.id); return n ? `<button class="chip" data-v="${t.id}">${esc(t.nome)}<span class="n">${n}</span></button>` : ""; }).join("");
    scelta(el, filtroTipoS, v => { filtroTipoS = v; renderGalleria(); });
  }
  function renderGalleria() {
    const el = $("#galleria"); if (!el) return;
    if (!sapori.length) {
      el.innerHTML = `<div class="vuoto"><b>Ancora nessun ingrediente</b>Qui costruisci il vocabolario degli abbinamenti: apri un ingrediente e vedi con cosa sta bene, diviso per tipo.<br><br><button class="btn primario" id="sapVuotoClaude">Base di partenza con Claude</button><br><br><span class="small">Oppure premi + per aggiungerne uno a mano.</span></div>`;
      $("#sapVuotoClaude", el).onclick = menuSapori;
      return;
    }
    const q = normNome(cercaS);
    const lista = sapori.filter(s => (!filtroTipoS || tipoSapore(s.tipo).id === filtroTipoS) && (!q || normNome(s.nome).includes(q))).sort((a, b) => a.nome.localeCompare(b.nome, "it"));
    if (!lista.length) { el.innerHTML = `<div class="vuoto">Nessun ingrediente trovato.${cercaS.trim() ? `<br><br><button class="btn" id="sapNuovoCerca">Aggiungi “${esc(cercaS.trim())}”</button>` : ""}</div>`; const b = $("#sapNuovoCerca", el); if (b) b.onclick = () => formSapore(null, { nome: cercaS.trim() }); return; }
    el.innerHTML = tipiSapori().map(t => [t, lista.filter(s => tipoSapore(s.tipo).id === t.id)]).filter(([, l]) => l.length).map(([t, l]) =>
      `<h2 class="gruppo">${esc(t.nome)}</h2><div class="galleria">${l.map(s => {
        const n = Object.keys(s.abb || {}).length;
        return `<button class="tessera" data-sap="${s.id}" style="background:${coloreTipo(t.id)}"><span class="t-nome">${esc(s.nome)}</span><span class="t-n">${n ? n + " abbinament" + (n === 1 ? "o" : "i") : "nessun abbinamento"}</span></button>`;
      }).join("")}</div>`).join("");
    el.querySelectorAll("[data-sap]").forEach(b => b.onclick = () => vediSapore(b.dataset.sap));
  }
  function menuSapori() {
    apriScheda(`<h3>Abbinamenti</h3>
      <div class="menu-voci">
        <button type="button" class="menu-voce" id="msCopia"><b>Base con Claude</b><span class="small muted">Copia le istruzioni e incollale in una chat del Project: Claude prepara gli abbinamenti, un gruppo alla volta</span></button>
        <button type="button" class="menu-voce" id="msImporta"><b>Importa abbinamenti</b><span class="small muted">Incolla la risposta di Claude (#ABBINAMENTI) e controlla l'anteprima</span></button>
        <button type="button" class="menu-voce" id="msTipi"><b>Tipi della galleria</b><span class="small muted">Rinomina, aggiungi o togli i tipi</span></button>
      </div>
      <div class="azioni"><button class="btn" id="msChiudi">Chiudi</button></div>`, (s, chiudi) => {
      $("#msChiudi", s).onclick = chiudi;
      $("#msCopia", s).onclick = () => { chiudi(); copiaTestoClaude(testoSaporiPerClaude(), "Copiato: incollalo in una chat con Claude"); };
      $("#msImporta", s).onclick = () => { chiudi(); setTimeout(importaSapori, 60); };
      $("#msTipi", s).onclick = () => { chiudi(); setTimeout(gestisciTipiSapori, 60); };
    });
  }

  /* scheda di un ingrediente: i suoi abbinamenti raggruppati per tipo */
  function vediSapore(id) {
    apriScheda(`<div id="spCorpo"></div>`, (s, chiudi) => {
      const disegna = () => {
        const x = sapori.find(y => y.id === id); if (!x) { chiudi(); return; }
        const t = tipoSapore(x.tipo), lista = abbDi(x), al = alimentoDiSapore(x);
        const ordine = ([a, va], [b, vb]) => (vb.pref ? 1 : 0) - (va.pref ? 1 : 0) || (va.piace === "no" ? 1 : 0) - (vb.piace === "no" ? 1 : 0) || a.nome.localeCompare(b.nome, "it");
        const gruppi = tipiSapori().map(tt => [tt, lista.filter(([y]) => tipoSapore(y.tipo).id === tt.id).sort(ordine)]).filter(([, l]) => l.length);
        $("#spCorpo", s).innerHTML = `
          <div class="sap-testa" style="background:${coloreTipo(t.id)}"><div class="sap-titolo"><h3>${esc(x.nome)}</h3><span class="small">${esc(t.nome)} · ${lista.length} ${lista.length === 1 ? "abbinamento" : "abbinamenti"}</span></div><button type="button" class="btn piccolo" id="spMod">Modifica</button></div>
          ${al ? `<p class="small muted" style="margin:8px 4px 0">Nel catalogo: ${esc(al.nome)} · ${fmtN(al.kcal)} kcal per 100 g</p>` : ""}
          ${gruppi.length ? gruppi.map(([tt, l]) => `<p class="sotto-gruppo">${esc(tt.nome)}</p><div class="abb-chips">${l.map(([y, v]) =>
            `<button type="button" class="abb-chip${v.pref ? " pref" : ""}${v.piace === "no" ? " no" : ""}" data-abb="${y.id}">${esc(y.nome)}${v.pref ? " ❤️" : ""}${v.piace && v.piace !== "no" ? ` <span class="chi">${v.piace === "GF" ? "G F" : v.piace}</span>` : ""}${v.nota ? " ✎" : ""}</button>`).join("")}</div>`).join("")
            : `<p class="muted small" style="margin:12px 4px">Ancora nessun abbinamento.</p>`}
          <p class="muted small" style="margin:10px 4px 0">❤️ preferito · G/F a chi piace · barrato = non ci piace · ✎ con nota. Tocca un abbinamento per segnarlo o per aprirlo.</p>
          <div class="azioni"><button class="btn" id="spChiudi">Chiudi</button><button class="btn primario" id="spAgg">+ Abbinamento</button></div>`;
        $("#spChiudi", s).onclick = chiudi;
        $("#spMod", s).onclick = () => formSapore(x, { poi: disegna });
        $("#spAgg", s).onclick = () => aggiungiAbbinamento(x, disegna);
        s.querySelectorAll("[data-abb]").forEach(b => b.onclick = () => vediAbbinamento(x.id, b.dataset.abb, disegna, altro => { chiudi(); setTimeout(() => vediSapore(altro), 60); }));
      };
      disegna();
    });
  }
  async function scriviAbbinamento(idA, idB, valore) {   // valore null = togli
    for (const [da, a] of [[idA, idB], [idB, idA]]) {
      const x = sapori.find(y => y.id === da); if (!x) continue;
      const abb = Object.assign({}, x.abb || {});
      if (valore) abb[a] = valore; else delete abb[a];
      await store.collection("sapori").doc(da).update({ abb });
      x.abb = abb;
    }
  }
  function vediAbbinamento(idA, idB, poi, apri) {
    const x = sapori.find(y => y.id === idA), y = sapori.find(z => z.id === idB); if (!x || !y) return;
    const v = Object.assign({ pref: false, piace: null, nota: "" }, (x.abb || {})[idB] || {});
    let piace = v.piace || "";
    apriScheda(`<h3>${esc(x.nome)} + ${esc(y.nome)}</h3>
      <label class="spunta"><input type="checkbox" id="vaPref" ${v.pref ? "checked" : ""}> ❤️ Preferito</label>
      <div class="campo"><span>A chi piace</span><div class="scelta" id="vaPiace"><button type="button" data-v="G">Giada</button><button type="button" data-v="F">Francesco</button><button type="button" data-v="GF">Tutti e due</button><button type="button" data-v="no">Non ci piace</button><button type="button" data-v="">Non segnato</button></div></div>
      <label class="campo"><span>Nota</span><textarea id="vaNota" rows="2" placeholder="es. tostare prima le noci, poca perché è forte">${esc(v.nota || "")}</textarea></label>
      <button type="button" class="btn" id="vaApri" style="width:100%;margin-top:4px">Apri ${esc(y.nome)} →</button>
      <div class="azioni"><button class="btn pericolo" id="vaTogli">Togli abbinamento</button><button class="btn primario" id="vaOk">Salva</button></div>`, (s, chiudi) => {
      scelta($("#vaPiace", s), piace, val => { piace = val; });
      $("#vaApri", s).onclick = () => { chiudi(); apri(y.id); };
      $("#vaTogli", s).onclick = async () => {
        if (!confirm(`Togliere l'abbinamento ${x.nome} + ${y.nome}?`)) return;
        try { await scriviAbbinamento(x.id, y.id, null); chiudi(); poi(); } catch (e) { errore(e); }
      };
      $("#vaOk", s).onclick = async () => {
        try { await scriviAbbinamento(x.id, y.id, { pref: $("#vaPref", s).checked, piace: piace || null, nota: $("#vaNota", s).value.trim() }); chiudi(); poi(); } catch (e) { errore(e); }
      };
    });
  }
  function aggiungiAbbinamento(x, poi) {
    apriScheda(`<h3>Abbina a ${esc(x.nome)}</h3>
      <input class="cerca" id="aaCerca" type="search" placeholder="Cerca o scrivi un ingrediente…" autocomplete="off" style="background:#F1EBDF">
      <div id="aaLista"></div>`, (s, chiudi) => {
      const disegna = () => {
        const q = $("#aaCerca", s).value.trim(), nq = normNome(q);
        const gia = new Set(Object.keys(x.abb || {}).concat(x.id));
        const l = sapori.filter(y => !gia.has(y.id) && (!nq || normNome(y.nome).includes(nq))).sort((a, b) => a.nome.localeCompare(b.nome, "it")).slice(0, 40);
        const esiste = q && sapori.some(y => normNome(y.nome) === nq);
        $("#aaLista", s).innerHTML = (q && !esiste ? `<button type="button" class="menu-voce" id="aaNuovo" style="margin:8px 0"><b>+ Nuovo ingrediente: “${esc(q)}”</b><span class="small muted">Lo aggiungo alla galleria e lo abbino</span></button>` : "") +
          (l.length ? `<div class="lista">${l.map(y => `<div class="riga"><button class="apri" data-aa="${y.id}"><div class="nome">${esc(y.nome)}</div><div class="sotto"><span>${esc(tipoSapore(y.tipo).nome)}</span></div></button></div>`).join("")}</div>` : (q ? "" : `<p class="muted small">Scrivi il nome di un ingrediente.</p>`));
        s.querySelectorAll("[data-aa]").forEach(b => b.onclick = async () => { try { await scriviAbbinamento(x.id, b.dataset.aa, { pref: false, piace: null, nota: "" }); chiudi(); poi(); toast("Abbinamento aggiunto"); } catch (e) { errore(e); } });
        const n = $("#aaNuovo", s);
        if (n) n.onclick = () => formSapore(null, { nome: q, onSalvato: async nuovo => { try { await scriviAbbinamento(x.id, nuovo.id, { pref: false, piace: null, nota: "" }); chiudi(); poi(); toast("Abbinamento aggiunto"); } catch (e) { errore(e); } } });
      };
      $("#aaCerca", s).oninput = disegna;
      disegna();
      setTimeout(() => $("#aaCerca", s).focus(), 60);
    });
  }
  function formSapore(x, opz = {}) {
    const nuovo = !x;
    const d = Object.assign({ nome: opz.nome || "", tipo: filtroTipoS || "verdure", emoji: "" }, x || {});
    let tipo = tipoSapore(d.tipo).id;
    apriScheda(`<h3>${nuovo ? "Nuovo ingrediente" : "Modifica ingrediente"}</h3>
      <label class="campo"><span>Nome</span><input id="sfNome" value="${esc(d.nome)}" placeholder="es. Zucca" autocomplete="off"></label>
      <div class="campo"><span>Tipo</span><div class="scelta" id="sfTipo">${tipiSapori().map(t => `<button type="button" data-v="${t.id}">${esc(t.nome)}</button>`).join("")}</div></div>
      <div class="azioni">${nuovo ? `<button class="btn" id="sfAnnulla">Annulla</button>` : `<button class="btn pericolo" id="sfElimina">Elimina</button>`}<button class="btn primario" id="sfOk">Salva</button></div>`, (s, chiudi) => {
      scelta($("#sfTipo", s), tipo, v => { tipo = v; });
      if (nuovo) { $("#sfAnnulla", s).onclick = chiudi; setTimeout(() => $("#sfNome", s).focus(), 50); }
      else $("#sfElimina", s).onclick = async () => {
        if (!confirm(`Eliminare "${x.nome}" e i suoi abbinamenti?`)) return;
        try { for (const id of Object.keys(x.abb || {})) await scriviAbbinamento(x.id, id, null); await store.collection("sapori").doc(x.id).delete(); chiudi(); document.querySelectorAll(".velo").forEach(v => v.remove()); aggiornaVista(); toast("Eliminato"); } catch (e) { errore(e); }
      };
      $("#sfOk", s).onclick = async () => {
        const nome = $("#sfNome", s).value.trim(); if (!nome) return toast("Scrivi il nome");
        const doppio = sapori.find(y => normNome(y.nome) === normNome(nome) && (!x || y.id !== x.id));
        if (doppio) return toast(`C'è già: ${doppio.nome}`);
        const dati = { nome, tipo };
        try {
          if (nuovo) { const ref = await store.collection("sapori").add(Object.assign({ abb: {}, creato: new Date().toISOString() }, dati)); const n = Object.assign({ id: ref.id, abb: {} }, dati); if (!sapori.some(y => y.id === n.id)) sapori.push(n); chiudi(); if (opz.onSalvato) opz.onSalvato(n); }
          else { await store.collection("sapori").doc(x.id).update(dati); Object.assign(x, dati); chiudi(); if (opz.poi) opz.poi(); }
        } catch (e) { errore(e); }
      };
    });
  }
  function gestisciTipiSapori() {
    let tipi = tipiSapori().map(t => Object.assign({}, t));
    apriScheda(`<h3>Tipi della galleria</h3><p class="muted small" style="margin:-6px 0 8px">Togliendo un tipo, i suoi ingredienti passano in "Altro".</p><div id="gtLista"></div>
      <button type="button" class="btn" id="gtNuovo" style="width:100%;margin-top:6px">+ Nuovo tipo</button>
      <div class="azioni"><button class="btn" id="gtAnnulla">Annulla</button><button class="btn primario" id="gtOk">Salva</button></div>`, (s, chiudi) => {
      const disegna = () => {
        $("#gtLista", s).innerHTML = tipi.map((t, i) => `<div class="tipo-riga"><input data-gtn="${i}" value="${esc(t.nome)}" aria-label="Nome">${t.id === "altro" ? `<span style="width:38px"></span>` : `<button type="button" class="btn piccolo" data-gtx="${i}" aria-label="Togli ${esc(t.nome)}">✕</button>`}</div>`).join("");
        s.querySelectorAll("[data-gtn]").forEach(e => e.oninput = () => { tipi[Number(e.dataset.gtn)].nome = e.value; });
        s.querySelectorAll("[data-gtx]").forEach(b => b.onclick = () => { tipi.splice(Number(b.dataset.gtx), 1); disegna(); });
      };
      disegna();
      $("#gtNuovo", s).onclick = () => { tipi.splice(Math.max(0, tipi.findIndex(t => t.id === "altro")), 0, { id: "t" + Date.now().toString(36), nome: "Nuovo tipo", emoji: "🍽️" }); disegna(); };
      $("#gtAnnulla", s).onclick = chiudi;
      $("#gtOk", s).onclick = async () => {
        tipi = tipi.map(t => Object.assign(t, { nome: (t.nome || "").trim() || "Senza nome", emoji: t.emoji || "🍽️" }));
        if (!tipi.some(t => t.id === "altro")) tipi.push({ id: "altro", nome: "Altro", emoji: "✨" });
        try {
          const ids = new Set(tipi.map(t => t.id));
          for (const x of sapori.filter(y => !ids.has(y.tipo))) await store.collection("sapori").doc(x.id).update({ tipo: "altro" });
          await salvaTipiSapori(tipi); configSapori = Object.assign({}, configSapori, { tipi });
          chiudi(); toast("Tipi salvati");
        } catch (e) { errore(e); }
      };
    });
  }

  /* --- base da Claude --- */
  function testoSaporiPerClaude() {
    const tipi = tipiSapori();
    const gia = tipi.map(t => [t, sapori.filter(s => tipoSapore(s.tipo).id === t.id).map(s => s.nome).sort((a, b) => a.localeCompare(b, "it"))]).filter(([, l]) => l.length);
    const usati = alimenti.map(a => a.nome).sort((a, b) => a.localeCompare(b, "it"));
    const no = [], pref = [];
    sapori.forEach(x => abbDi(x).forEach(([y, v]) => { if (x.nome.localeCompare(y.nome, "it") < 0) { if (v.piace === "no") no.push(`${x.nome} + ${y.nome}`); if (v.pref) pref.push(`${x.nome} + ${y.nome}`); } }));
    return `APP PASTI · abbinamenti per Claude (${new Date().toLocaleDateString("it-IT")})

Aiutami a costruire un vocabolario di abbinamenti tra ingredienti (sapori che stanno bene insieme), da importare nella mia app. Prima chiedimi da quale tipo o da quali ingredienti partire, poi prepara un blocco alla volta (al massimo 10 ingredienti principali per blocco).
Per ogni ingrediente principale dammi TANTI abbinamenti (15–20), di tipi diversi: spezie, erbe, latticini, verdure, frutta, carne, pesce, frutta secca, condimenti…

#ABBINAMENTI
= Zucca | Verdure
salvia (Erbe aromatiche); rosmarino (Erbe aromatiche); noce moscata (Spezie); amaretti (Dolci); ricotta (Latticini e formaggi); gorgonzola (Latticini e formaggi); noci (Frutta secca e semi); ceci (Legumi); …
= Ceci | Legumi
rosmarino; cumino (Spezie); limone (Frutta); …
#FINE

Regole:
- Una riga "= nome | tipo" per ogni ingrediente principale; sotto, i suoi abbinamenti separati da ";".
- Dopo ogni abbinamento scrivi il tipo tra parentesi, tranne quando l'ingrediente ha già la sua riga "=" o è già nella galleria qui sotto.
- Nomi semplici e al singolare quando ha senso, senza marca (salvia, non "foglie di salvia fresca").
- Tipi possibili: ${tipi.map(t => t.nome).join(", ")}.
- Gli abbinamenti valgono nei due sensi: non serve ripeterli.
- Usa i nomi esatti degli ingredienti già nella galleria o nel nostro catalogo.
${no.length ? `- NON proporre questi abbinamenti, non ci piacciono: ${no.join("; ")}.\n` : ""}${pref.length ? `- I nostri preferiti (per capire i gusti): ${pref.join("; ")}.\n` : ""}
GIÀ NELLA GALLERIA:
${gia.length ? gia.map(([t, l]) => `${t.nome}: ${l.join("; ")}`).join("\n") : "(ancora vuota)"}

INGREDIENTI CHE USIAMO (catalogo dell'app):
${usati.length ? usati.join("; ") : "(nessuno)"}`;
  }
  function leggiSaporiClaude(testo) {
    const t = String(testo || "").replace(/\r/g, "").replace(/[*`_]/g, "");
    const blocchi = /#\s*ABBINAMENTI/i.test(t) ? t.split(/#\s*ABBINAMENTI/i).slice(1).map(b => b.split(/#\s*FINE/i)[0]) : [t];
    const ingr = new Map(), coppie = new Map();
    const metti = (nome, tipo, emoji, principale) => {
      nome = String(nome || "").trim().replace(/[.;,]+$/, ""); if (!nome) return null;
      const k = normNome(nome); if (!k) return null;
      const e = ingr.get(k);
      if (e) { if (tipo && (!e.tipo || principale)) e.tipo = tipo; if (emoji && !e.emoji) e.emoji = emoji; if (principale) e.principale = true; return k; }
      ingr.set(k, { nome: nome.charAt(0).toUpperCase() + nome.slice(1), tipo: tipo || null, emoji: emoji || null, principale: !!principale });
      return k;
    };
    blocchi.forEach(b => {
      let corrente = null;
      b.split("\n").forEach(riga => {
        const r = riga.trim().replace(/^[-•–]\s*/, ""); if (!r) return;
        const m = r.match(/^=\s*(.+)$/);
        if (m) { const c = m[1].split("|").map(x => x.trim()); corrente = metti(c[0], tipoDaTesto(c[1]), c[2] || null, true); return; }
        if (!corrente) return;
        r.split(/;|,(?![^(]*\))/).forEach(pezzo => {
          const p = pezzo.trim().replace(/…|\.\.\./g, "").trim(); if (!p) return;
          const mm = p.match(/^(.+?)\s*(?:\(([^)]*)\))?$/); if (!mm) return;
          const k = metti(mm[1], mm[2] ? tipoDaTesto(mm[2]) : null, null, false);
          if (k && k !== corrente) coppie.set([corrente, k].sort().join("|"), [corrente, k]);
        });
      });
    });
    return { ingr, coppie: [...coppie.values()] };
  }
  function importaSapori() {
    apriScheda(`<h3>Importa abbinamenti</h3>
      <p class="muted small" style="margin:-6px 0 8px">1. "Copia istruzioni per Claude" e incollale in una chat del Project. 2. Incolla qui la risposta (anche più blocchi #ABBINAMENTI insieme).</p>
      <textarea id="isTesto" rows="10" placeholder="#ABBINAMENTI&#10;= Zucca | Verdure&#10;salvia (Erbe aromatiche); …&#10;#FINE"></textarea>
      <p class="muted small" id="isMsg" style="margin:6px 2px 0"></p>
      <div class="azioni"><button class="btn" id="isCopia">Copia istruzioni per Claude</button><button class="btn primario" id="isLeggi">Leggi</button></div>`, (s, chiudi) => {
      $("#isCopia", s).onclick = () => copiaTestoClaude(testoSaporiPerClaude(), "Copiato: incollalo in una chat con Claude");
      $("#isLeggi", s).onclick = () => {
        const l = leggiSaporiClaude($("#isTesto", s).value);
        if (!l.coppie.length) { $("#isMsg", s).textContent = "Non trovo abbinamenti: servono righe “= ingrediente | tipo” seguite dagli abbinamenti separati da “;”."; return; }
        chiudi(); setTimeout(() => anteprimaSapori(l), 60);
      };
    });
  }
  function anteprimaSapori(l) {
    const via = new Set();
    const voci = [...l.ingr.entries()].map(([k, v]) => {
      const es = sapori.find(s => normNome(s.nome) === k) || null;
      return Object.assign({ k, es, tipoFin: es ? tipoSapore(es.tipo).id : (v.tipo || "altro") }, v);
    });
    const conta = () => {
      const ok = l.coppie.filter(([a, b]) => !via.has(a) && !via.has(b));
      const nuove = ok.filter(([a, b]) => { const x = voci.find(v => v.k === a).es, y = voci.find(v => v.k === b).es; return !(x && y && (x.abb || {})[y.id]); });
      return { ok, nuove };
    };
    apriScheda(`<h3>Anteprima abbinamenti</h3><p class="small" id="asRiass" style="margin:-4px 4px 8px"></p>
      <p class="muted small" style="margin:0 4px 8px">Ingredienti principali in grassetto. Tocca ✕ per lasciare fuori un ingrediente nuovo (e i suoi abbinamenti). Quelli già nella galleria tengono le loro note e i preferiti.</p>
      <div id="asLista"></div>
      <div class="azioni"><button class="btn" id="asAnnulla">Annulla</button><button class="btn primario" id="asOk">Importa</button></div>`, (s, chiudi) => {
      const disegna = () => {
        const { nuove } = conta(), nNuovi = voci.filter(v => !v.es && !via.has(v.k)).length;
        $("#asRiass", s).innerHTML = `<b>${nNuovi}</b> ingredienti nuovi · <b>${voci.filter(v => v.es).length}</b> già nella galleria · <b>${nuove.length}</b> abbinamenti nuovi`;
        $("#asOk", s).textContent = "Importa";
        $("#asLista", s).innerHTML = tipiSapori().map(t => [t, voci.filter(v => v.tipoFin === t.id)]).filter(([, x]) => x.length).map(([t, x]) =>
          `<p class="sotto-gruppo">${esc(t.nome)}</p><div class="abb-chips">${x.sort((a, b) => (b.principale ? 1 : 0) - (a.principale ? 1 : 0) || a.nome.localeCompare(b.nome, "it")).map(v => {
            const n = l.coppie.filter(c => c.includes(v.k)).length;
            return `<span class="abb-chip${via.has(v.k) ? " no" : ""}${v.es ? " gia" : ""}">${v.principale ? `<b>${esc(v.nome)}</b>` : esc(v.nome)} <span class="chi">${n}</span>${v.es ? ` <span class="chi">già</span>` : `<button type="button" class="x" data-asv="${esc(v.k)}" aria-label="${via.has(v.k) ? "Rimetti" : "Lascia fuori"} ${esc(v.nome)}">${via.has(v.k) ? "↺" : "✕"}</button>`}</span>`;
          }).join("")}</div>`).join("");
        s.querySelectorAll("[data-asv]").forEach(b => b.onclick = () => { const k = b.dataset.asv; if (via.has(k)) via.delete(k); else via.add(k); disegna(); });
      };
      disegna();
      $("#asAnnulla", s).onclick = chiudi;
      $("#asOk", s).onclick = async () => {
        const { ok } = conta();
        if (!ok.length) return toast("Nessun abbinamento da importare");
        const btn = $("#asOk", s); btn.disabled = true;
        try {
          /* id per gli ingredienti nuovi, poi una sola scrittura per ingrediente con tutta la sua lista */
          const ora = new Date().toISOString(), idDi = {}, mappe = {};
          voci.forEach((v, i) => { if (via.has(v.k)) return; idDi[v.k] = v.es ? v.es.id : "s" + Date.now().toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6); mappe[v.k] = Object.assign({}, v.es ? v.es.abb || {} : {}); });
          ok.forEach(([a, b]) => { if (!mappe[a][idDi[b]]) mappe[a][idDi[b]] = { pref: false, piace: null, nota: "" }; if (!mappe[b][idDi[a]]) mappe[b][idDi[a]] = { pref: false, piace: null, nota: "" }; });
          const lavori = voci.filter(v => !via.has(v.k) && (!v.es || Object.keys(mappe[v.k]).length !== Object.keys(v.es.abb || {}).length));
          for (let i = 0; i < lavori.length; i += 10) {
            btn.textContent = `Importo… ${Math.min(i + 10, lavori.length)} di ${lavori.length}`;
            await Promise.all(lavori.slice(i, i + 10).map(v => v.es
              ? store.collection("sapori").doc(v.es.id).update({ abb: mappe[v.k] })
              : store.collection("sapori").doc(idDi[v.k]).set({ nome: v.nome, tipo: v.tipoFin, emoji: v.emoji || null, abb: mappe[v.k], creato: ora })));
          }
          chiudi(); toast(`Importati ${ok.length} abbinamenti`);
        } catch (e) { btn.disabled = false; btn.textContent = "Importa"; errore(e); }
      };
    });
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
        <button class="btn" id="iChi">Chi sei: ${esc((configPersone || {})[utente.id] || "scegli (per lo Storico)")}</button>
        <button class="btn" id="iPorz">Porzioni di Francesco</button>
        <button class="btn" id="iObiettivi">Obiettivi giornalieri</button>
        <button class="btn" id="iStime">Stime veloci (pizza, fuori, asporto)</button>
        <button class="btn" id="iNotifiche">Notifiche su questo telefono: …</button>
        <button class="btn" id="iEsporta">Esporta dati (copia di sicurezza)</button>
        <button class="btn pericolo" id="iEsci">Esci</button>
      </div>
      <p class="versione">App pasti · versione ${VERSIONE_APP}</p>`, (s) => {
      $("#iEsporta", s).onclick = esporta;
      $("#iPorz", s).onclick = () => { formFattori(); };
      $("#iChi", s).onclick = () => { formChiSono(); };
      $("#iStime", s).onclick = () => { formStimeBase(); };
      $("#iObiettivi", s).onclick = () => { formObiettivi(); };
      const bN = $("#iNotifiche", s);
      const aggiornaBN = async () => { bN.textContent = "Notifiche su questo telefono: " + ((await notificheAttive()) ? "attive ✓ (tocca per spegnere)" : "spente (tocca per attivare)"); };
      aggiornaBN();
      bN.onclick = async () => { bN.disabled = true; try { if (await notificheAttive()) await pushSpegni(); else await pushAttiva(); } catch (e) { errore(e); } bN.disabled = false; aggiornaBN(); };
      $("#iEsci", s).onclick = async () => { try { localStorage.removeItem("ap-casa"); } catch (e) {} await sb.auth.signOut(); location.reload(); };
    });
  }

  function formFattori() {
    const a = fattoriCalcolati(), mano = Object.assign({}, config.fattoriMano || {});
    const fmt = n => n.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    apriScheda(`<h3>Porzioni di Francesco</h3>
      <p class="muted small" style="margin:-6px 0 10px">Le ricette sono scritte con la porzione di Giada. Per Francesco i grammi si moltiplicano per un fattore calcolato da quello che vi resta per pranzo e cena: obiettivo − colazione e snack della routine.</p>
      ${a.usaRoutine ? "" : `<p class="small avviso-giorno">Manca la routine di colazione e snack fatta con "+ Alimento" per almeno uno di voi: per ora uso gli obiettivi interi.</p>`}
      ${Object.entries(NOMI_FATTORI).map(([k, [nome]]) => { const r = a.resti[k]; return `<div class="persona">
        <div class="gt" style="display:flex;justify-content:space-between;align-items:baseline"><b>${nome}</b><span class="small">automatico <b>×${fmt(a[k])}</b></span></div>
        <p class="muted small" style="margin:2px 0 6px">${r.ok ? `per pranzo e cena restano: Giada ${nInt(r.G)} g · Francesco ${nInt(r.F)} g` : "uso il rapporto tra gli obiettivi interi"}</p>
        <label class="riga-ob" style="grid-template-columns:1fr 100px"><span>Ritocco a mano</span><input inputmode="decimal" data-fm="${k}" value="${mano[k] ? String(mano[k]).replace(".", ",") : ""}" placeholder="auto"></label></div>`; }).join("")}
      <p class="muted small" style="margin:4px 2px 0">Verdure, frutta, condimenti e ingredienti a occhio: ×1. "Altro" e preparazioni fatte in casa usate come ingrediente: un mix dei tre fattori in base a quanto contano carboidrati, proteine e grassi nelle loro kcal. Sopra i 20 g i grammi di Francesco sono arrotondati a 5 g.</p>
      <div class="azioni"><button class="btn" id="fAuto">Tutti automatici</button><button class="btn primario" id="fSalva">Salva</button></div>`, (s, chiudi) => {
      $("#fAuto", s).onclick = () => s.querySelectorAll("[data-fm]").forEach(i => i.value = "");
      $("#fSalva", s).onclick = async () => {
        const nuovi = {}; let ok = true;
        s.querySelectorAll("[data-fm]").forEach(i => {
          const v = i.value.trim(); if (!v) { nuovi[i.dataset.fm] = null; return; }
          const n = Number(v.replace(",", ".")); if (!isFinite(n) || n <= 0 || n > 5) ok = false; else nuovi[i.dataset.fm] = Math.round(n * 100) / 100;
        });
        if (!ok) return toast("Il ritocco va da 0,1 a 5 (vuoto = automatico)");
        try { await store.collection("config").doc("porzioni").update({ fattoriMano: nuovi }); config.fattoriMano = nuovi; chiudi(); toast("Porzioni di Francesco salvate"); } catch (e) { errore(e); }
      };
    });
  }

  async function esporta() {
    try {
      const out = { app: "app-pasti", versione: VERSIONE_APP, esportato: new Date().toISOString(), dati: {} };
      for (const c of ["pasti", "prodotti", "alimenti", "spesa_extra", "preparazioni", "infornate", "offerte", "movimenti", "promemoria", "ricette", "sapori", "scontrini", "prezzi", "config"]) {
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
    store.collection("prodotti").onSnapshot(r => { prodotti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); caricatiProdotti = true; migraConfezioni(); aggiornaVista(); }, errore);
    store.collection("config").onSnapshot(r => { config = {}; routine = {}; configStime = null; configObiettivi = null; configPersone = null; r.docs.forEach(d => { if (d.id === "persone") configPersone = d.data(); if (d.id === "porzioni") config = d.data(); if (d.id === "stime") configStime = d.data(); if (d.id === "obiettivi") configObiettivi = d.data(); if (d.id === "routine") routine = d.data(); if (d.id === "ricette") configRicette = d.data(); if (d.id === "migrazioni") configMigrazioni = d.data(); if (d.id === "piano") configPiano = d.data(); if (d.id === "sapori") configSapori = d.data(); if (d.id === "giro") configGiro = d.data(); if (d.id === "listaPiano") configListaPiano = d.data(); if (d.id === "scontrino") configScontrino = d.data(); }); caricataConfig = true; migraUova(); migraConfezioni(); assicuraPromGiro(); aggiornaVista(); }, errore);
    store.collection("ricette").onSnapshot(r => { ricette = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("varianti").onSnapshot(r => { varianti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("promemoria").onSnapshot(r => { prom = r.docs.map(d => Object.assign({ id: d.id }, d.data())); caricatiProm = true; assicuraPromGiro(); aggiornaVista(); }, errore);
    store.collection("pasti").onSnapshot(r => { pasti = {}; r.docs.forEach(d => pasti[d.id] = d.data()); aggiornaVista(); }, errore);
    store.collection("alimenti").onSnapshot(r => { alimenti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); caricatiAlimenti = true; migraUova(); aggiornaVista(); }, errore);
    store.collection("movimenti").onSnapshot(r => { movimenti = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("sapori").onSnapshot(r => { sapori = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("offerte").onSnapshot(r => { offerte = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("infornate").onSnapshot(r => { infornate = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("preparazioni").onSnapshot(r => { prep = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("spesa_extra").onSnapshot(r => { extra = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("scontrini").onSnapshot(r => { scontrini = r.docs.map(d => Object.assign({ id: d.id }, d.data())); aggiornaVista(); }, errore);
    store.collection("prezzi").onSnapshot(r => { prezzi = {}; r.docs.forEach(d => prezzi[d.id] = d.data()); aggiornaVista(); }, errore);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") store.ricarica(); });
    pushRinnova();
    render();
  }

  /* Aggiorna senza perdere il testo che stai scrivendo nella ricerca */
  function aggiornaVista() {
    if (document.querySelector(".velo")) { if (vista === "dispensa") renderElencoSicuro(); else if (vista === "ricette" && vistaRic === "ingredienti" && $("#elencoIngr")) renderAlimenti($("#elencoIngr"), cercaIngr); else if (vista === "abbinamenti" && $("#galleria")) { renderChipsSapori(); renderGalleria(); } return; }
    if (vista === "ricette" && vistaRic === "ingredienti" && $("#elencoIngr")) { renderAlimenti($("#elencoIngr"), cercaIngr); return; }
    if (vista === "abbinamenti" && $("#galleria")) { renderChipsSapori(); renderGalleria(); return; }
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
    $("#fab").onclick = () => vista === "abbinamenti" ? formSapore(null, { onSalvato: n => vediSapore(n.id) }) : vista === "promemoria" ? formPromemoria(null) : vista === "ricette" ? (vistaRic === "ingredienti" ? formAlimento(null, cercaIngr.trim()) : menuNuovaRicetta()) : filtroLuogo === "casa" ? formPrep(null) : formProdotto(null);
    $("#btnImpostazioni").onclick = impostazioni;
    avvia().catch(errore);
  }
  init();
})();
