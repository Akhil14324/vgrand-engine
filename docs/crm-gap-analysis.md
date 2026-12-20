# CatGPT CRM: feature comparison and gap analysis (2026-12-14)

Compared against the official documentation of HubSpot (lead scoring tool, score thresholds and history),
Zoho CRM (scoring rules with -100..100 points per rule, AND/OR field criteria), Pipedrive (multiple pipelines,
stage probability, weighted value, rotting deals), monday.com CRM (trigger → condition → action automations,
"after N days" triggers, status colours), Salesforce (stage-specific required fields through validation rules,
duplicate + matching rules, manual merge) and Freshsales (scorecard of factors behind a score, next best action).

Legend: **Had** = already in CatGPT before this work, **Built** = added now, **Not built** = left out (reason given).

| Area | Leading CRMs | CatGPT before | Gap closed now |
|---|---|---|---|
| Lead store | One record, many views | `CrmLead`, CRM View + Sheets View on the same rows | Had. Pipeline and Analytics views read the same rows |
| Temperature categories | HubSpot High/Medium/Low labels, Freshsales fit stars | Only "hot" pseudo-filter (score 70+ or High priority) | Built: Hot/Warm/Cold/Unqualified/Not interested/Converted, renamable, reorderable, colours, manual override, separate from stage and priority |
| Lead score | HubSpot fit + engagement, Zoho rule points, score history | WhatsApp `scoreLead` (budget fit, timeline, purpose, BHK, location), no reasons shown, no history | Built: configurable 0-100 engine over real data (replies, enquiries, budget fit, visits, timeline, calls, follow-up replies, recency, inactivity, custom rules on any column), reasons per point, history, thresholds, manual override with reason that automatic runs never overwrite |
| Custom fields | Zoho/monday: many field types, required, read-only, permissions | 4 types (text, number, date, dropdown) | Built: long text, currency, percent, date & time, phone, email, URL, multi-select, status, checkbox, rating, user, tags, formula, file link, linked lead; default, required, read-only, managers-only, description, option colours, duplicate column, + button |
| Conditional colour | monday/Sheets rules | One-condition rules, 6 colours | Built: multi-condition (all/any), fill and text colour, cell / chosen columns / row, priority order, on/off, preview, icon marker so colour is never the only signal, duplicate / missing-required / overdue / not-contacted pseudo conditions |
| Pipelines | Pipedrive multiple pipelines, probability, rotting | One fixed bot stage list | Built: many pipelines, stages add/rename/reorder/colour/probability, required fields per stage, allowed-from rules, rotting days, deal value, expected close date, Kanban view |
| Smart views | HubSpot saved filters, Salesforce list views | 8 presets + saved private/shared views | Built: the 15 requested presets, grouping (with group headers and counts) per view |
| Spreadsheet | Google Sheets | Inline edit, paste, fill, undo/redo, filters, sort, import/export, live sync | Had. Added grouping, formula columns, new cell editors |
| Follow-ups | Pipedrive activities, HubSpot tasks | Follow-up date, daily reminders, digest | Built: next action, recurring follow-ups, "done" with history, completion rate, inactive detection, alerts for high-priority leads |
| Activity timeline | 360° record | Side panel with history, notes, WhatsApp chat | Built: score history, meetings (site visits), calls, pipeline and deal fields, custom fields, attachments column values |
| Duplicates | Salesforce matching/duplicate rules | Unique phone per brand, email check on sheet create | Built: brand-wide scan (phone tail, email, normalised name + company), review and merge that keeps notes and history; never auto-deletes |
| Automations | monday trigger/condition/action | None | Built: triggers (created, stage, temperature, field change, overdue, inactive, won, assigned), conditions, actions (notify, assign incl. round robin, set field, tag, follow-up, note, pipeline move), run history, on/off, dedupe, error capture |
| AI assistant | Freddy next best action, HubSpot AI | Marketing agents only | Built: CRM assistant (questions over this brand's data only), lead summary, reply draft (never sent), next action; deterministic answers for the common questions work without an AI key |
| Analytics | Pipedrive/HubSpot reports | Counts only | Built: totals, temperature split, new leads over time, conversion, source and campaign performance, pipeline and weighted value, won/lost, follow-up completion, response and conversion time, team, expected and actual revenue, filters, Excel export |
| Marketing agents | — | Agents use WhatsApp funnel data | Built: campaign conversion from the CRM in the agents' context; saving a CRM insight as an unconfirmed marketing learning |

## Not built (and why)

- **Email history / sending email**: CatGPT has no email inbox integration; showing an "Email" section would be a placeholder. Leads keep an email address.
- **Automatic messages to customers**: automations only notify the team and change CRM data. Messaging customers needs consent and approved WhatsApp templates, which the WhatsApp module already governs.
- **Agents adding leads on their own**: agents never run without the owner; leads come in through the WhatsApp/Instagram/missed-call capture with campaign codes, which already attributes them.
- **AI-trained (predictive) scores**: HubSpot needs 50+ converted/non-converted samples; the rule engine is explainable and works from day one.
