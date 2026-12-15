# Uptime ecomaioffice.nl

Elke 5 minuten checkt GitHub Actions of `https://ecomaioffice.nl/health` en de homepage status 200 geven (timeout 10 s, 2 herkansingen).

- **Twee checks achter elkaar mis** (60 s ertussen): een issue met label `storing` (nooit een tweede zolang er één open staat) en een mail.
- **Weer online**: het issue gaat dicht en je krijgt een mail "weer online".

Deze repo is bewust publiek: dan zijn de Actions-minuten gratis. Er staat geen code van de app in en geen geheimen.

## Instellen (eenmalig)

Settings → Secrets and variables → Actions → New repository secret:

| Secret | Wat |
|---|---|
| `RESEND_API_KEY` | Een Resend-sleutel met alleen "Sending access" voor ecomaioffice.nl |
| `ALERT_MAIL_TO` | Het adres dat de meldingen krijgt (meerdere: met komma's) |
| `ALERT_MAIL_FROM` | Optioneel. Standaard `Ecom AI Office <storing@ecomaioffice.nl>` |

## Testen

- `node --test test/*.test.mjs` (geen installatie nodig)
- Droogloop: Actions → Uptime ecomaioffice.nl → Run workflow, eventueel met een ander adres. Die laat alleen zien wat er zou gebeuren.
