# App pasti

PWA per la cucina di casa: **dispensa** (5 luoghi, confezioni o livelli, scadenze, soglie), lista **da comprare**, e presto **preparazioni di casa** e **promemoria** (scongela, marina, ammollo).

- Frontend: HTML/CSS/JS senza build, installabile su Android
- Dati: Supabase (login, casa condivisa con codice invito, regole RLS, tempo reale)
- Hosting: GitHub Pages

## Configurazione
1. Supabase → SQL Editor → incolla `supabase/1_setup.sql` → Run (una volta sola).
2. Supabase → Authentication → URL Configuration → Site URL: `https://giadajennyqafalia.github.io/app-pasti/`
3. GitHub → Settings → Pages → Deploy from branch `main`, cartella `/ (root)`.
