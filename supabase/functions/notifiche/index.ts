// App pasti · notifiche push
// Si avvia ogni 5 minuti (pg_cron → pg_net). Per ogni casa con almeno un telefono iscritto (collezione "push" nella tabella docs):
//  - manda i PROMEMORIA arrivati all'ora scelta (scongela, marina, ammollo, cuoci…) a tutti i telefoni della casa;
//  - avvisa quando una PREPARAZIONE DI CASA scende sotto la soglia ("da rifare").
// Segreti richiesti (Edge Functions → Secrets): VAPID_PUBLIC, VAPID_PRIVATE, CRON_SECRET.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const HOUR = 3600000, DAY = 24 * HOUR;
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
webpush.setVapidDetails("https://giadajennyqafalia.github.io/app-pasti/", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);

type Doc = { id: string; data: any; casa_id?: string };
async function tutti(coll: string, casa?: string): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let da = 0; ; da += 1000) {
    let q = sb.from("docs").select("id,data,casa_id").eq("coll", coll);
    if (casa) q = q.eq("casa_id", casa);
    const { data, error } = await q.order("id").range(da, da + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
async function salva(casa: string, coll: string, id: string, data: any) {
  const { error } = await sb.from("docs").upsert({ casa_id: casa, coll, id, data, updated_at: new Date().toISOString() });
  if (error) throw error;
}
const haSoglia = (x: any) => x.soglia !== null && x.soglia !== undefined && x.soglia !== "";
const bassa = (x: any) => haSoglia(x) && (Number(x.qta) || 0) <= Number(x.soglia);

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) return new Response("no", { status: 401 });
  const now = Date.now();
  const subs = await tutti("push");
  const perCasa = new Map<string, Doc[]>();
  for (const s of subs) if (s.casa_id && s.data?.sub && s.data?.on !== false) { if (!perCasa.has(s.casa_id)) perCasa.set(s.casa_id, []); perCasa.get(s.casa_id)!.push(s); }
  let inviate = 0, tolte = 0;
  for (const [casa, lista] of perCasa) {
    try { const r = await giroCasa(casa, lista, now); inviate += r.inviate; tolte += r.tolte; }
    catch (e) { console.error("casa", casa, e); }
  }
  return Response.json({ iscritti: subs.length, case: perCasa.size, inviate, tolte });
});

async function giroCasa(casa: string, subs: Doc[], now: number) {
  const [promL, prepL, logL] = await Promise.all(["promemoria", "preparazioni", "pushlog"].map((c) => tutti(c, casa)));
  const log: any = logL.find((l) => l.id === "stato")?.data || {};
  log.prom ||= {}; log.prep ||= {};

  const messaggi: { chiave: string; titolo: string; testo: string; tag: string; dove: "prom" | "prep" }[] = [];
  // Promemoria arrivati (non quelli vecchi di oltre 12 ore: non ha senso mandarli in ritardo)
  for (const p of promL) {
    const d = p.data;
    const chiave = p.id + "|" + d.ts;   // se cambi l'orario, il promemoria riparte
    if (d.fatto || !d.ts || d.ts > now || now - d.ts > 12 * HOUR || log.prom[chiave]) continue;
    messaggi.push({ chiave, titolo: d.titolo || "Promemoria", testo: d.testo || "", tag: "prom-" + p.id, dove: "prom" });
  }
  // Preparazioni sotto soglia: un avviso solo, finché non la rifai
  for (const x of prepL) {
    const d = x.data, chiave = x.id + "|" + (d.fatto || "");
    if (!bassa(d) || log.prep[chiave]) continue;
    const unita = (d.unita || "").trim();
    messaggi.push({ chiave, titolo: `Da rifare: ${d.nome}`, testo: `Ne restano ${Number(d.qta) || 0}${unita ? " " + unita : ""}.`, tag: "prep-" + x.id, dove: "prep" });
  }

  let inviate = 0, tolte = 0;
  if (messaggi.length) {
    const morte = new Set<string>();
    for (const s of subs) {
      for (const m of messaggi) {
        try {
          await webpush.sendNotification(s.data.sub, JSON.stringify({ title: m.titolo, body: m.testo, tag: m.tag }), { TTL: 6 * 3600, urgency: "high" });
          inviate++;
        } catch (er: any) {
          if (er?.statusCode === 404 || er?.statusCode === 410) { morte.add(s.id); break; }
          console.error("invio", s.id, er?.statusCode || er);
        }
      }
    }
    for (const id of morte) { await sb.from("docs").delete().eq("casa_id", casa).eq("coll", "push").eq("id", id); tolte++; }
    for (const m of messaggi) log[m.dove][m.chiave] = now;
  }
  // pulizia del registro
  for (const k of Object.keys(log.prom)) if (now - log.prom[k] > 30 * DAY) delete log.prom[k];
  for (const k of Object.keys(log.prep)) if (now - log.prep[k] > 60 * DAY) delete log.prep[k];
  await salva(casa, "pushlog", "stato", log);
  return { inviate, tolte };
}
