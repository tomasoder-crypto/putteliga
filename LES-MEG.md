# PuttLiga 2.0 – personlig konto og livekonkurranser

**Prosjekt:** `putteliga-cbc2d` – Firebase-konfigurasjonen er allerede lagt inn i `firebase-config.js`.

## Viktig: Dette skal du gjøre i Firebase

1. Firebase Authentication → Sign-in method → **Email/Password** skal være aktivert (du har gjort dette).
2. Firestore → **Rules**: Åpne filen `firestore.rules`, kopier ALT innhold, erstatt gjeldende regler og trykk **Publish**. Ikke bruk åpne testregler. Produksjonsmodus er normalt stengt for skriving fram til du publiserer.
3. Sørg for at du har opprettet Firestore som **Standard** i region `europe-north1` (du har gjort dette).
4. Authentication → Settings → **Authorized domains**: GitHub Pages-domenet (`DITTBRUKERNAVN.github.io`) må være oppført dersom Firebase krever det. Du behøver ikke legge til sti eller https://. E-post/passord fungerer ofte uten denne whitelist-sjekken, men det anbefales å autorisere det faktiske domenet.

## Publiser via GitHub Pages

1. Opprett gratis konto på https://github.com og opprett et **public** repository `puttliga`.
2. Last opp **alle filene i denne mappen** til repositoryets rot (ikke mappen i seg selv): `index.html`, `app.js`, `styles.css`, `firebase-config.js`, `manifest.webmanifest`, `sw.js`, `firestore.rules`, og `icons/`.
3. Repository → Settings → Pages → Deploy from a branch → `main` / `(root)` → Save.
4. Appen blir tilgjengelig på `https://DITTBRUKERNAVN.github.io/puttliga/` når GitHub Pages er ferdig. Denne adressen kan deles med alle.
5. Man kan legge adressen på hjemskjermen via nettleserens Del-meny. Dette er en mobilvennlig nettapp, ikke en App Store-app.

## Slik fungerer PutteLiga

- Førstegangsbesøk: Opprett konto med e-post, passord (minst seks tegn) og visningsnavn.
- Senere: Logg inn på hvilken som helst telefon for å få tilbake dine egne økter.
- **Egentrening:** Start økt fra Hjem, velg 5–10 m og antall putter, registrer treff og bom. Alt lagres i `/users/{uid}/sessions`.
- **Felles konkurranse:** Mer → Opprett fellesrom → Del lenken eller romkoden. Deltakerne logger inn, registrerer egne putter og ser live-tavle.
- Når man registrerer putter i et fellesrom, arkiveres samme resultat samtidig privat under brukerens konto. Trening og konkurranser vises i **Utvikling** samlet.
- **Tilbake til egen trening:** Mer → Tilbake til min trening. Der kan man starte og lagre egne økter.
- **Eksport:** Mer → CSV gir oversikt over alle putter i din private historikk.

## Viktig om sikkerhet og begrensninger

- `firebase-config.js` inneholder kun **offentlig konfigurasjon for nettappen**, ikke hemmelig administratortilgang. Firestore-reglene er den faktiske datatilgangskontrollen.
- Profiler og personlige økter er private for kontoeieren. Andre innloggede spillere kan lese resultatene fra fellesrom der de kjenner romkoden, men de får ikke se din e-postadresse.
- Ikke legg service-account-nøkler, passord eller andre hemmeligheter i filene.
- Sletting av private økter er tillatt i databasen, men det finnes ennå ikke et slettevalg i appen. Firebase-konto-sletting og GDPR-rutiner bør bygges før offentlig lansering utenfor treningsgjengen.
- Denne løsningen er beregnet på en liten, kjent treningsgruppe. Romkoden er en invitasjon, ikke en sterk adgangskontroll. Ved større utrulling bør rommedlemskap og strengere datavalidering legges til, og Firestore-reglene testes i emulator før produksjon.
- **Krever nettforbindelse** for å registrere skybaserte putter. Nettleserens service worker lagrer statiske appfiler, men ikke nødvendigvis data mens du er offline.
- Firebase-kvoter kan endres. Følg med på Firestore-Usage. Firestore-klientsikkerhetsregler hindrer ikke at kontoeieren endrer egne registreringer manuelt via API.

**Obs:** Den tidligere lokaldemoen er beholdt som egen fil; denne appversjonen bruker ekte Firebase-kontoer og vil ikke opprette anonyme brukere.
