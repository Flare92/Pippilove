# PippiLove ♥

Un’app privata per due: esplorare la vostra sessualità con **Selene**, una guida AI con l’approccio di una sessuologa.

- **Colloquio con Selene** — domande aperte, una alla volta, che scavano a partire da quello che rispondi. Le risposte compaiono mentre le scrive. Selene prende appunti (il tuo *ritratto*), li corregge quando cambi idea e ogni tanto rilegge tutto per conoscerti meglio. Il ritratto lo vedi solo tu: puoi correggerlo, aggiungere limiti, cancellare o escludere dalle missioni.
- **Check-in del giorno** — racconti com’è andata, che energia e che voglia hai, cosa vorresti dall’altra persona. Selene adatta il consiglio di oggi (gesto, domanda per la sera, se è il momento giusto per la missione) a come state *entrambi*.
- **Missioni settimanali** — ogni lunedì Selene scrive una missione a testa: una cosa da fare per l’altra persona, pensata su ciò che la accende. Ne immagina tre, un secondo controllo scarta quelle che toccano un limite (anche riservato), una confidenza o un tema già usato, e tiene la migliore. Chi riceve la scopre solo a missione fatta (busta che si apre) e la vota. Se non te la senti, la cambi spiegando cosa non va (fino a 5 volte a settimana).
- **Busta segreta** — se sai già cosa vorresti, scrivilo: Selene ci costruirà una missione.
- **Privacy** — colloqui, ritratto e check-in sono leggibili solo da chi li scrive (regole di sicurezza del database). L’AI li usa per ispirare missioni senza mai riportare le parole dell’altra persona.

Tecnica: PWA (HTML/CSS/JS senza build) su GitHub Pages · database e login su Supabase · AI tramite una funzione Supabase, così la chiave non sta mai sul telefono.

---

## Messa in funzione (circa 15 minuti, una volta sola)

### 1. Supabase (gratis)
1. Crea un progetto su [supabase.com](https://supabase.com) (regione consigliata: *Frankfurt*). Annota la **password del database**.
2. *Authentication → Sign In / Providers → Email*: disattiva **Confirm email** (così vi registrate subito, senza mail di conferma).
3. *Project Settings → API*: copia **Project URL** e la chiave **anon / publishable**. Il **Project ref** è il codice in `https://<ref>.supabase.co`.
4. Dal tuo account Supabase: *Account → Access Tokens → Generate new token* (serve a GitHub per pubblicare database e funzione).

### 2. Chiave AI gratuita (Groq)
Crea una chiave su [console.groq.com/keys](https://console.groq.com/keys).
Il piano gratuito ha un tetto per modello (a dicembre 2026: 100 richieste al giorno e 8.000 token al minuto). Selene divide il lavoro tra più modelli e passa da sola a un altro quando uno è al limite. Con `AI_MODEL` puoi indicarne uno da provare per primo.

> Vuoi usare Claude (più bravo, a consumo, pochi centesimi al mese con Haiku)? Metti la chiave di [platform.claude.com](https://platform.claude.com) in `AI_API_KEY` e la variabile `AI_PROVIDER = anthropic`.

### 3. GitHub → Settings → Secrets and variables → Actions
**Secrets**
| Nome | Valore |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | il token del punto 1.4 |
| `AI_API_KEY` | la chiave Groq (o Anthropic) |

**Variables** (tutte facoltative)
| Nome | Valore |
|---|---|
| `SUPABASE_PROJECT_REF` | il codice del progetto. Serve solo se il progetto Supabase non ha “pippi” nel nome, o se ce n’è più di uno |
| `AI_PROVIDER` | `groq` (predefinito) o `anthropic` |

Indirizzo e chiave *anon* di Supabase l’app li chiede al primo avvio e restano sul telefono: meglio così che pubblicarli nel sito, che è visibile a tutti.

### 4. GitHub Pages
*Settings → Pages → Build and deployment → Source: **GitHub Actions***.
Con repository **privato** GitHub Pages richiede un piano a pagamento (GitHub Pro). In alternativa rendi il repository pubblico: nel codice non c’è nessun dato personale (i vostri dati stanno solo su Supabase, protetti da login).

### 5. Pubblica
*Actions → Pubblica PippiLove → Run workflow* (poi parte da sola a ogni modifica: prove, database, Selene, app). Al termine trovi il link dell’app nel riepilogo del job **sito**.

### 6. Sui telefoni
Apri il link → **iPhone**: Safari → Condividi → *Aggiungi alla schermata Home* · **Android**: Chrome → ⋮ → *Installa app*.
Uno dei due si registra e crea la coppia, l’altra persona si registra ed entra con il codice.
Quando siete registrati entrambi, su Supabase spegni *Authentication → Sign In / Providers → Allow new users to sign up*: nessun altro potrà più creare un account. Usate password lunghe: per entrare bastano nome e password.

---

## Senza GitHub Actions (a mano)
1. Supabase → *SQL Editor*: incolla ed esegui (*Run*), uno dopo l’altro, i file di `supabase/migrations/` in ordine di data. Se il primo l’hai già eseguito, basta il secondo.
2. Supabase → *Edge Functions → Deploy a new function → Via editor*: nome `selene`, incolla `supabase/functions/selene/index.ts`, disattiva *Verify JWT*.
3. *Edge Functions → Secrets*: aggiungi `AI_API_KEY` (e se vuoi `AI_PROVIDER`).
4. Apri l’app: al primo avvio chiede URL e chiave Supabase. In *Altro → Stato di Selene* vedi se tutto è aggiornato.

## Struttura
```
index.html · css/ · js/app.js · js/motion.js · js/vendor/ · fonts/ · sw.js · manifest.webmanifest · icons/
supabase/migrations/                  database e regole di privacy (si possono rieseguire senza danni)
supabase/functions/selene/index.ts    Selene: conversazione, memoria, riflessione, consiglio, missioni
scripts/supabase.mjs                  trova il progetto e aggiorna il database
tests/selene.test.ts                  prove automatiche (persone inventate, nessuna chiamata vera all’AI)
.github/workflows/deploy.yml          pubblicazione automatica
```
Prove: `deno run --allow-env --allow-read --allow-net tests/selene.test.ts`

Caratteri Fraunces e Inter: licenza SIL OFL 1.1. supabase-js: licenza MIT.

Nota: Selene non è una terapeuta. Se emergono dolore, disagio o difficoltà importanti, il consiglio giusto è parlarne con un medico o una/un sessuologa/o.
