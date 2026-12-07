/* App pasti · valori nutrizionali da codice a barre (Open Food Facts) o da foto dell'etichetta.
   - scansiona(): apre la fotocamera e legge il codice a barre (BarcodeDetector di Chrome); si può anche scrivere il numero a mano.
   - cercaOFF(codice): chiede i valori a Open Food Facts (database libero e gratuito).
   - leggiFoto(file): legge il testo della tabella con Tesseract.js (caricato solo quando serve) e prova a estrarre i valori.
   - estraiValori(testo): dal testo della tabella ricava kcal, proteine, carboidrati e grassi per 100 g. */
(function () {
  "use strict";

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const codiceValido = c => /^\d{8,14}$/.test(c);

  /* ---------- Fotocamera + codice a barre ---------- */
  function scansiona() {
    return new Promise(resolve => {
      const box = document.createElement("div");
      box.className = "scanner";
      box.innerHTML = `
        <div class="scanner-video"><video playsinline muted></video><div class="mirino"></div></div>
        <p class="scanner-msg" id="scMsg">Inquadra il codice a barre</p>
        <div class="scanner-manuale">
          <input id="scCodice" inputmode="numeric" placeholder="…oppure scrivi i numeri sotto le barre" autocomplete="off">
          <button class="btn primario" id="scOk">Cerca</button>
        </div>
        <button class="btn" id="scChiudi" style="width:100%">Annulla</button>`;
      document.body.appendChild(box);
      const video = box.querySelector("video"), msg = box.querySelector("#scMsg");
      let stream = null, finito = false, timer = null;
      const fine = valore => {
        if (finito) return; finito = true;
        clearTimeout(timer);
        if (stream) stream.getTracks().forEach(t => t.stop());
        box.remove();
        resolve(valore);
      };
      box.querySelector("#scChiudi").onclick = () => fine(null);
      const manuale = () => {
        const c = box.querySelector("#scCodice").value.replace(/\D/g, "");
        if (!codiceValido(c)) { msg.textContent = "Il codice ha da 8 a 14 cifre: controlla"; return; }
        fine(c);
      };
      box.querySelector("#scOk").onclick = manuale;
      box.querySelector("#scCodice").onkeydown = e => { if (e.key === "Enter") manuale(); };

      if (!("BarcodeDetector" in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        box.querySelector(".scanner-video").hidden = true;
        msg.textContent = "Questo browser non legge i codici a barre: scrivi i numeri qui sotto.";
        return;
      }
      let rilevatore;
      try { rilevatore = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] }); }
      catch (e) { box.querySelector(".scanner-video").hidden = true; msg.textContent = "Non riesco a usare il lettore: scrivi i numeri qui sotto."; return; }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false })
        .then(s => {
          if (finito) { s.getTracks().forEach(t => t.stop()); return; }
          stream = s; video.srcObject = s; return video.play();
        })
        .then(() => {
          const giro = async () => {
            if (finito) return;
            try {
              const trovati = await rilevatore.detect(video);
              const c = trovati.map(x => x.rawValue).find(codiceValido);
              if (c) { if (navigator.vibrate) navigator.vibrate(60); return fine(c); }
            } catch (e) { /* fotogramma non pronto: riprova */ }
            timer = setTimeout(giro, 250);
          };
          giro();
        })
        .catch(() => { box.querySelector(".scanner-video").hidden = true; msg.textContent = "Non ho accesso alla fotocamera: scrivi i numeri qui sotto."; });
    });
  }

  /* ---------- Open Food Facts ---------- */
  async function cercaOFF(codice) {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(codice)}.json?fields=product_name,product_name_it,generic_name_it,brands,quantity,nutriments`;
    let r;
    try { r = await fetch(url, { headers: { Accept: "application/json" } }); }
    catch (e) { throw new Error("Open Food Facts non risponde: controlla internet"); }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("Open Food Facts non risponde (" + r.status + ")");
    const j = await r.json();
    if (!j || j.status !== 1 || !j.product) return null;
    return daProdottoOFF(j.product);
  }

  /* Trasforma un prodotto di Open Food Facts nei valori per 100 g dell'app */
  function daProdottoOFF(p) {
    const n = p.nutriments || {};
    const val = k => { const v = n[k]; return v === undefined || v === null || v === "" ? null : Math.round(Number(v) * 10) / 10; };
    let kcal = val("energy-kcal_100g");
    if (kcal == null && val("energy_100g") != null && (n.energy_unit || "kJ") === "kJ") kcal = Math.round(val("energy_100g") / 4.184);
    const nomeBase = (p.product_name_it || p.product_name || p.generic_name_it || "").trim();
    const marca = (p.brands || "").split(",")[0].trim();
    const nome = [nomeBase, marca && !nomeBase.toLowerCase().includes(marca.toLowerCase()) ? marca : ""].filter(Boolean).join(" ");
    return {
      nome, marca, codice: p.code || "", quantita: p.quantity || "",
      kcal: kcal == null ? null : Math.round(kcal),
      p: val("proteins_100g"), c: val("carbohydrates_100g"), g: val("fat_100g"),
      completo: [kcal, val("proteins_100g"), val("carbohydrates_100g"), val("fat_100g")].every(x => x != null)
    };
  }

  /* Ricerca per nome (prodotti di marca): restituisce solo quelli con almeno qualche valore */
  async function cercaOFFNome(testo) {
    const q = String(testo || "").trim(); if (!q) return [];
    const url = "https://world.openfoodfacts.org/cgi/search.pl?search_simple=1&action=process&json=1&page_size=20&lc=it&search_terms=" + encodeURIComponent(q) +
      "&fields=code,product_name,product_name_it,generic_name_it,brands,quantity,nutriments";
    let r;
    try { r = await fetch(url, { headers: { Accept: "application/json" } }); }
    catch (e) { throw new Error("Open Food Facts non risponde: controlla internet"); }
    if (!r.ok) throw new Error("Open Food Facts non risponde (" + r.status + ")");
    const j = await r.json();
    return (j.products || []).map(daProdottoOFF).filter(x => x.nome && [x.kcal, x.p, x.c, x.g].some(v => v != null)).slice(0, 15);
  }

  /* ---------- Foto della tabella (OCR) ---------- */
  let tesseractPronto = null;
  function caricaTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (!tesseractPronto) tesseractPronto = new Promise((ok, ko) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      s.onload = ok; s.onerror = () => { tesseractPronto = null; ko(new Error("Non riesco a scaricare il lettore di testo: controlla internet")); };
      document.head.appendChild(s);
    });
    return tesseractPronto;
  }
  /* Rimpicciolisce la foto: l'OCR è più veloce e la memoria del telefono ringrazia */
  function rimpicciolisci(file, lato = 1600) {
    return new Promise((ok, ko) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, lato / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const x = c.getContext("2d");
        x.filter = "grayscale(1) contrast(1.4)";
        x.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        ok(c);
      };
      img.onerror = () => ko(new Error("Non riesco ad aprire la foto"));
      img.src = URL.createObjectURL(file);
    });
  }
  async function leggiFoto(file, avanzamento) {
    await caricaTesseract();
    const immagine = await rimpicciolisci(file);
    const ris = await window.Tesseract.recognize(immagine, "ita+eng", {
      logger: m => { if (avanzamento && m.status === "recognizing text") avanzamento(Math.round((m.progress || 0) * 100)); }
    });
    const testo = (ris && ris.data && ris.data.text) || "";
    return Object.assign({ testo }, estraiValori(testo));
  }

  /* Dal testo di una tabella nutrizionale italiana (o inglese) ricava i valori per 100 g.
     Prende il primo numero dopo la voce: in etichetta la prima colonna è "per 100 g". */
  function estraiValori(testo) {
    const righe = String(testo || "").replace(/\r/g, "").split("\n").map(r => r.trim()).filter(Boolean);
    const numeri = r => (r.replace(/(\d)\s*[,.]\s*(\d)/g, "$1.$2").match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const primoDopo = (r, re) => { const m = r.match(re); return m ? numeri(r.slice(m.index + m[0].length))[0] ?? null : null; };
    const cerca = (re, escludi) => {
      for (let i = 0; i < righe.length; i++) {
        const r = righe[i];
        if (!re.test(r) || (escludi && escludi.test(r))) continue;
        let v = primoDopo(r, re);
        if (v == null && righe[i + 1]) v = numeri(righe[i + 1])[0] ?? null;   // a volte il numero va a capo
        if (v != null) return v;
      }
      return null;
    };
    let kcal = null;
    const tutto = righe.join(" ");
    const mk = tutto.match(/(\d+(?:[.,]\d+)?)\s*k\s*cal/i);
    if (mk) kcal = Number(mk[1].replace(",", "."));
    if (kcal == null) { const mj = tutto.match(/(\d+(?:[.,]\d+)?)\s*kj/i); if (mj) kcal = Math.round(Number(mj[1].replace(",", ".")) / 4.184); }
    const g = cerca(/\b(grassi|fat|lipidi|materie grasse)\b/i, /saturi|saturates|di cui|of which|insaturi|trans/i);
    const c = cerca(/\b(carboidrati|carbohydrates?|glucidi)\b/i, /di cui|of which|zuccheri|sugars/i);
    const p = cerca(/\b(proteine|protein[ei]?|protidi)\b/i, null);
    const ok = x => x != null && x >= 0 && x <= 100;
    return {
      kcal: kcal != null && kcal >= 0 && kcal <= 950 ? Math.round(kcal) : null,
      p: ok(p) ? p : null, c: ok(c) ? c : null, g: ok(g) ? g : null
    };
  }

  window.APValori = { scansiona, cercaOFF, cercaOFFNome, leggiFoto, estraiValori, codiceValido, esc };
})();
