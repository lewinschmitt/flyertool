# Flyer-Tool Kreise 6 und 10

Koordiniert, wer in welchem Gebiet Flyer verteilt – mit Karte, mehreren parallelen Kampagnen und ohne Login-Hürde.

## Was es kann

- **Karte und Liste** aller Gebiete: pink = frei, gelb = vergeben, grün = verteilt
- **Filter «Nur freie Gebiete»** auf Karte und Liste: hebt hervor, was noch niemand übernommen hat; alles andere tritt in den Hintergrund
- **Die Karte merkt sich den letzten Ausschnitt** (auch ob 2D oder 3D) und öffnet beim nächsten Besuch wieder dort; «Ausloggen» setzt ihn zurück. **Gebiete öffnet man über ihre Marke** (Kürzel wie «W6»): Ist das Gebiet auf dem Bildschirm noch klein (unter ca. 80 Pixel), zoomt die Karte dorthin, sonst öffnen sich seine Angaben. Tippen auf die Fläche selbst tut nichts; Doppeltippen zoomt immer hinein. Die Marken wandern mit: Sie stehen jeweils in der Mitte des sichtbaren Teils ihres Gebiets, sodass man auch nah herangezoomt sieht, wo man ist.
- **Kampagnen-Umschalter** oben: jede Kampagne hat ihren eigenen Verteilstand, die Gebiete bleiben dieselben
- **Für Freiwillige**: Link öffnen, Name + Team-Passwort (einmalig), Gebiet antippen, «Ich übernehme dieses Gebiet», später «Fertig verteilt»
- **Beim Übernehmen** fragt das Tool, wie viele Flyer jemand nimmt und woher sie kommen: «Ich habe die Flyer schon» oder Abholung bei einem der Abholorte, mit Wunschtermin. Die Abholorte (Name, Adresse, Kontakt) legst du unter «Verwalten» an; dort stehen auch die offenen Abholungen pro Ort.
- **Beim Abschliessen** gibt es neben der Anzahl verteilter Flyer ein Textfeld «Zu wenig Flyer gehabt?» – der Eintrag erscheint gelb markiert beim Gebiet, in der Liste und im CSV-Export.
- **PDF zum Ausdrucken**: Im Gebietsblatt erstellt «PDF zum Ausdrucken» ein A4-PDF mit zwei Seiten: die Karte des Gebiets (OpenStreetMap, Umgebung aufgehellt, Nachbargebiete gestrichelt, mit Massstab) und alle Strassen mit ihren Hausnummern – mit Kästchen zum Abhaken auf Papier; bereits markierte Häuser erscheinen grün, gelb oder rot. Unter «Meine Gebiete» fasst «Meine offenen Gebiete als PDF» alle übernommenen, noch nicht verteilten Gebiete in einem PDF zusammen. Das PDF entsteht im Browser; die Bibliothek dafür (jsPDF, ca. 360 kB, `public/vendor/jspdf.*`) wird erst beim ersten Export geladen.
- **3D-Ansicht**: Der Knopf «3D» unten rechts zeigt die Gebiete schräg von oben auf der Basiskarte von swisstopo, mit den Gebäuden in ihrer Höhe – praktisch, um sich vor dem Losgehen zu orientieren. Gebiete antippen funktioniert wie in 2D; «2D» führt zurück. Die Gebäude verdecken Strassen und Bäume dahinter; ab Zoom 16 sind aneinandergebaute Häuser leicht unterschiedlich getönt, damit eine Häuserzeile nicht wie ein einziger Block wirkt; die Beschriftungen stehen zur Betrachterin hin aufrecht und bleiben auch bei starker Neigung lesbar. Bearbeiten und Häuser abhaken laufen in 2D (das Tool wechselt dafür selbst zurück). Die 3D-Bibliothek (MapLibre, ca. 1 MB, `public/vendor/maplibre-gl.*`) wird erst beim ersten Antippen geladen; Karte und Gebäudehöhen kommen von `vectortiles.geo.admin.ch` (© swisstopo). Ein Gelände mit Hügeln zeigt die Ansicht nicht – swisstopo bietet dafür keine passenden Daten an.
- **Häuser abhaken** (freiwillig): Wer ein Gebiet übernommen hat, kann unterwegs festhalten, wo die Flyer schon sind – auf der Karte ein Haus antippen (es wird grün und zeigt kurz seine Adresse) oder in der Liste «Strassen» eine ganze Strasse bzw. einzelne Hausnummern. Nochmals antippen macht das Haus gelb (Problem, z. B. Briefkasten nicht zugänglich), dann rot (keine gültige Adresse, z. B. eine Firma), dann wieder offen; gelbe und rote Adressen stehen im Gebietsblatt, damit jemand nachprüfen kann. Doppeltippen zoomt auch hier hinein. Das Gebiet zeigt dann «23 von 144 Häusern» (gelbe und rote zählen als erledigt); sind alle abgehakt, fragt das Tool, ob das Gebiet fertig verteilt ist. Andere sehen den Fortschritt und können die abgehakten Häuser anschauen, aber nicht ändern. Die Markierungen bleiben auch erhalten, wenn das Gebiet freigegeben und später wieder übernommen wird; löschen lassen sie sich nur bewusst mit «Alle Häkchen zurücksetzen» (wer das Gebiet hat, oder Admin), beim Leeren der Kampagne oder beim Löschen des Gebiets.
- **«Meine Gebiete»** zeigt zuerst die eigenen Gebiete der gewählten Kampagne, darunter abgesetzt jene aus anderen Kampagnen – erst laufende, dann abgeschlossene
- **Notizen pro Gebiet** bleiben über Kampagnen hinweg erhalten (z. B. «Briefkästen im Innenhof»)
- **Vergessene Häuser** (Verwalten → «Vergessene Häuser finden»): zeigt rot alle Häuser, die in keinem Gebiet liegen, aber von Gebieten umgeben sind. Antippen → nächstgelegenes Gebiet wählen (mit Abstand) und das Haus allein oder samt den benachbarten vergessenen Häusern anfügen; die Grenze wächst dann um die Häuser samt etwas Rand, ohne die Nachbarn zu überlappen. Häuser, die bewusst nicht dazugehören, lassen sich ausblenden (grau gestrichelt, wieder einblendbar). «Nächstes» springt von Haus zu Haus.
- **Verwalten** (mit Admin-Passwort): Kampagnen anlegen/abschliessen/leeren, Gebiete bearbeiten, Flächen einzeichnen, GeoJSON importieren, CSV exportieren, Einladungslink erzeugen

## Deployment: GitHub → Vercel → Neon

1. Diesen Ordner als Repository auf GitHub pushen.
2. In Vercel **Add New → Project**, das Repo importieren. Framework-Preset «Other», keine Build-Einstellungen nötig.
3. Im Vercel-Projekt unter **Storage → Create Database → Neon** eine Datenbank anlegen und mit dem Projekt verbinden. Vercel setzt `DATABASE_URL` automatisch.
4. Unter **Settings → Environment Variables** setzen:
   - `TEAM_PASSWORD` – das Passwort für alle Freiwilligen
   - `ADMIN_PASSWORD` – dein Passwort für die Verwaltung (muss sich vom Team-Passwort unterscheiden)
5. **Redeploy** auslösen. Beim ersten Aufruf legt das Tool die Tabellen selbst an und spielt die 34 Gebiete ein.

## Lokal ausprobieren

```
npm install
npm run dev
```

Läuft auf http://localhost:3000 mit einer eingebetteten Datenbank in `./.localdb`. Passwörter lokal: Team `gruen`, Admin `admin`.

## Aufbau

| Datei | Zweck |
| --- | --- |
| `public/` | Oberfläche (HTML, CSS, JavaScript ohne Build-Schritt; Leaflet, MapLibre und jsPDF liegen in `public/vendor`) |
| `api/data.js` | Die einzige Server-Funktion: liefert den Stand und führt Aktionen aus |
| `lib/db.js` | Datenbankzugriff und Tabellenschema |
| `lib/seed.js` | Startdaten der 34 Gebiete |
| `lib/altnotizen.js` | Kommentare aus dem bisherigen Tool, werden einmalig als Notizen eingespielt |
| `lib/grenzen.js` | Grenzen der Gebiete als GeoJSON-Flächen |
| `lib/flaechen.js` | Regel «Gebiete überlappen sich nicht»: schneidet neue Flächen an den Nachbarn ab |
| `public/karten/` | Detailpläne der Gebiete (PNG) |
| `public/gebaeude/` | Gebäude mit Adressen aus OpenStreetMap zum Abhaken, in einem Raster von ca. 380 × 280 m (erzeugt von `scripts/gebaeude.js`) |
| `dev.js` | Lokaler Entwicklungsserver |

## Gut zu wissen

- Die **Grenzen** der Gebiete (`lib/grenzen.js`) folgen den Strassenachsen von OpenStreetMap: ein Gebiet reicht bis zur Strassenmitte, Nachbarn teilen sich dort genau dieselbe Linie. Welche Häuserblöcke zu einem Gebiet gehören, bestimmen die eingefärbten Flächen der Detailpläne. Wo ein Plan mitten durch einen Block schneidet (oder an Wald und Fluss endet), folgt die Grenze dem Plan.
- **Gebiete überlappen sich nicht.** Das gilt auch beim Bearbeiten: Eine neu gezeichnete oder importierte Fläche wird an den bestehenden Gebieten abgeschnitten. Man kann also grosszügig über die Nachbarn hinaus zeichnen; liegt die Fläche ganz in anderen Gebieten, wird sie abgelehnt. Beim Zeichnen rasten die Eckpunkte an bestehenden Grenzen ein.
- **H5 Segantinistrasse** hat keinen Detailplan. Seine Fläche ist eine Schätzung: der Block zwischen den Nachbargebieten, auf den die alte Übersichtskarte zeigt. Bitte prüfen und bei Bedarf neu zeichnen.
- Bestehende Datenbanken erhalten die neuen Grenzen beim nächsten Aufruf automatisch – ausser bei Gebieten, deren Fläche von Hand geändert wurde.
- Die **Detailpläne** (33 PNG-Bilder) liegen in `public/karten/` und gehören zum Repository; das Tool ist damit von der alten Seite unabhängig. `npm run karten` lädt nur noch fehlende Bilder von `ps-ps.ch/gruene-6-10/karten/` nach.
- **Gebäude zum Abhaken** stammen aus OpenStreetMap (© OpenStreetMap-Mitwirkende, ODbL) und liegen als statische Dateien in `public/gebaeude/` – rund 19 000 Gebäude, davon gut 6 900 in den 34 Gebieten. Zu einem Gebiet gehört ein Gebäude, wenn seine Mitte in der Fläche liegt; neu gezeichnete Grenzen wirken sich also sofort aus. Garagen, Schuppen und kleine Nebenbauten ohne Adresse sind weggelassen. `npm run gebaeude` holt den aktuellen Stand von OpenStreetMap (ca. 2 Minuten). Die Häkchen gehören zur Übernahme: Beim Freigeben eines Gebiets oder Leeren der Kampagne verschwinden sie, bei «Rückgängig: doch noch nicht fertig» bleiben sie.
- **Als «vergessen» gilt ein Haus**, wenn seine Mitte in keinem Gebiet liegt, das nächste Gebiet höchstens 60 m entfernt ist und in mindestens 6 von 8 Himmelsrichtungen innert 150 m ein Gebiet liegt. So erscheinen Lücken zwischen Gebieten, nicht aber Häuser am äusseren Rand der Kreise 6 und 10. Die Werte stehen in `public/app.js` (`NEAR_M`, `AROUND_M`). Mit den heutigen Grenzen sind es gut 300 Häuser.
- **Namen**: Gefragt wird einfach nach dem Namen – ob Vorname, Spitzname oder ganzer Name, entscheidet jede Person selbst. Wer auch einen Nachnamen eintippt, erscheint mit dessen erstem Buchstaben («Anna Muster» → «Anna M.»); der ganze Nachname wird nie gespeichert oder angezeigt. Bestehende Einträge werden einmalig angepasst.
- **Schutz vor Passwort-Raten**: Nach 10 falschen Passwörtern innert 15 Minuten wird der Absender (IP-Adresse) gesperrt, bis die Fehlversuche aus dem Zeitfenster gefallen sind – auch für das richtige Passwort. Die Werte stehen oben in `api/data.js` (`MAX_FAILURES`, `WINDOW_MIN`). Wer hinter derselben Adresse sitzt (z. B. gemeinsames WLAN), ist mitgesperrt. Gegen Angriffe von sehr vielen Adressen hilft nur ein langes Passwort.
- Das Team-Passwort schützt vor zufälligen Besuchern, ist aber kein Konto-System: Wer es kennt, kann Gebiete übernehmen und freigeben.
