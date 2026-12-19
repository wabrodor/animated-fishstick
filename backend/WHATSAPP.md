# WhatsApp Cloud API

The integration uses Meta's official Cloud API and is disabled by default. The public callback is `POST/GET /api/v1/webhooks/whatsapp`. It is mounted before Express JSON parsing so POST signatures are checked against the original body. The existing `apexcare-reminders` BullMQ worker sends queued templates and processes durable webhook events.

## Configure locally

Copy the WhatsApp entries from `.env.example` into the backend environment. Keep credentials server-side and leave `WHATSAPP_ENABLED=false` until the callback is verified and an approved template is configured. Supply Phone Number ID, WABA ID, a Meta access token, App Secret, and a separate random verify token of at least 24 characters. Development requires an exact comma-separated E.164 recipient allow-list. Use a permanent least-privilege system-user token and a stable HTTPS URL for production.

In development, the server now defaults to Meta's `hello_world` sample template when no template name is configured. You can also set `WHATSAPP_TEMPLATE_CARE_REMINDER_EN=hello_world` explicitly. This is for a test WABA and test recipients only; it is not the production reminder. The dev recipient must also be listed exactly in `WHATSAPP_TEST_RECIPIENTS`.

## Production template pack

Create these templates in the **same WhatsApp Business Account (WABA)** used by the configured sender. Use the names shown below, request the Utility category, and add both language variants under the same name. The sender uses `en_US` for English and `ml` for Malayalam. Meta reviews template status per language; configure only variants whose status is `APPROVED`. Meta's API creates templates on the WABA endpoint and returns their status. When submitting through the API, `allow_category_change: true` lets Meta reclassify a template if its wording does not fit the requested category. [Meta template API](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates)

All six bodies are static and contain no variables. Submit a BODY component only: no header, footer, buttons, or sample values. That matches the current send payload, which supplies only the template name and language. The wording contains no diagnoses, medicines, measurements, or other patient-specific clinical details. The STOP instruction matches the inbound opt-out handling. Have a Malayalam-speaking care-team member review the translations before submission.

| Purpose | Template name | Environment variables | English (`en_US`) body | Malayalam (`ml`) body |
| --- | --- | --- | --- | --- |
| Care plan activated | `apexcare_care_plan_active` | `WHATSAPP_TEMPLATE_CARE_PLAN_ACTIVE_EN` / `WHATSAPP_TEMPLATE_CARE_PLAN_ACTIVE_ML` | Your ApexCare care plan is ready. Please open the ApexCare app to review it. For help, contact your care team. Reply STOP to stop WhatsApp reminders. | നിങ്ങളുടെ ApexCare പരിചരണ പദ്ധതി തയ്യാറാണ്. അത് പരിശോധിക്കാൻ ApexCare ആപ്പ് തുറക്കുക. സഹായത്തിന് നിങ്ങളുടെ പരിചരണ സംഘവുമായി ബന്ധപ്പെടുക. WhatsApp ഓർമ്മപ്പെടുത്തലുകൾ നിർത്താൻ STOP എന്ന് മറുപടി നൽകുക. |
| Care task reminder | `apexcare_care_task_reminder` | `WHATSAPP_TEMPLATE_CARE_TASK_REMINDER_EN` / `WHATSAPP_TEMPLATE_CARE_TASK_REMINDER_ML` | You have an ApexCare care task to complete. Please open the ApexCare app to review it. For help, contact your care team. Reply STOP to stop WhatsApp reminders. | ApexCare-ൽ ഒരു പരിചരണ പ്രവർത്തി പൂർത്തിയാക്കാനുണ്ട്. അത് പരിശോധിക്കാൻ ApexCare ആപ്പ് തുറക്കുക. സഹായത്തിന് നിങ്ങളുടെ പരിചരണ സംഘവുമായി ബന്ധപ്പെടുക. WhatsApp ഓർമ്മപ്പെടുത്തലുകൾ നിർത്താൻ STOP എന്ന് മറുപടി നൽകുക. |
| Patient review reminder | `apexcare_patient_review` | `WHATSAPP_TEMPLATE_PATIENT_REVIEW_EN` / `WHATSAPP_TEMPLATE_PATIENT_REVIEW_ML` | Your clinic has a care review ready for you. Please open ApexCare or contact your care team to continue. Reply STOP to stop WhatsApp reminders. | നിങ്ങളുടെ ക്ലിനിക്കിൽ നിന്നുള്ള പരിചരണ അവലോകനം തയ്യാറാണ്. തുടരാൻ ApexCare ആപ്പ് തുറക്കുകയോ നിങ്ങളുടെ പരിചരണ സംഘവുമായി ബന്ധപ്പെടുകയോ ചെയ്യുക. WhatsApp ഓർമ്മപ്പെടുത്തലുകൾ നിർത്താൻ STOP എന്ന് മറുപടി നൽകുക. |

After approval, put the exact approved template name in the matching environment variable. Malayalam is optional at rollout; until its variant is approved and configured, Malayalam-preferring patients receive the English variant. The legacy `WHATSAPP_TEMPLATE_CARE_REMINDER_EN`/`_ML` values are development/migration fallbacks only; remove them after all required event-specific variants are configured. The `hello_world` sample remains for test WABAs and is not a production template. Meta's reference describes the template status values, language and WABA relationship. [Template status and WABA reference](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates)

Start the API and worker in separate terminals:

```powershell
cd backend
npm run dev
```

```powershell
cd backend
npm run worker
```

Review reminders are queued automatically from the existing due-milestone workflow only when the patient has a WhatsApp number and separately recorded care-reminder opt-in. After Meta accepts a reminder, a 24-hour no-reply check is scheduled; if no inbound reply arrives, clinic coordinators receive an in-app alert to call. Meta acceptance is shown separately from sent/delivered/read webhook states. Patients can opt out by replying `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, or `QUIT`; a number-level suppression is checked before every send. A fresh explicit WhatsApp opt-in during enrollment clears the number-level suppression.

## Meta callback setup

Expose the local API through a temporary HTTPS tunnel for development. In the Meta app's WhatsApp webhook configuration, set the callback URL to `<current-tunnel-url>/api/v1/webhooks/whatsapp`, enter the same value as `WHATSAPP_VERIFY_TOKEN`, verify it, then subscribe the WhatsApp Business Account to the `messages` field. Quick Tunnel URLs change and are for test data only. Do not configure production patient traffic through a temporary tunnel.

## Current scope and production prerequisites

The webhook handles batched inbound text and message statuses; it deduplicates by provider event identity, stores matched patient messages for coordinator review, and does not provide an automated clinical response. Messages matching zero or multiple active patient contacts are not linked. Before production, provision a permanent sender/token, approve the neutral utility template(s), use a stable HTTPS domain, review consent and retention wording with privacy/legal stakeholders, and add operational monitoring for webhook/queue failures. Existing lab notification and S3 storage flows are not part of this feature.


## Medication-document request template

The medication-document collection workflow uses the existing WhatsApp sender, `apexcare-reminders` queue, delivery webhook and opt-out suppression. Add and obtain approval for this additional static Utility template in the same WABA:

- Name: `apexcare_medication_document_request`
- English environment variable: `WHATSAPP_TEMPLATE_MEDICATION_DOCUMENT_REQUEST_EN`
- Malayalam environment variable: `WHATSAPP_TEMPLATE_MEDICATION_DOCUMENT_REQUEST_ML`
- English (`en_US`): "Your ApexCare care team needs supporting medication documents. Please contact your care team to arrange secure submission. Do not send medical documents in this chat. Reply STOP to stop WhatsApp reminders."
- Malayalam (`ml`): "നിങ്ങളുടെ ApexCare പരിചരണ സംഘത്തിന് മരുന്നുകളുമായി ബന്ധപ്പെട്ട രേഖകൾ ആവശ്യമാണ്. സുരക്ഷിതമായി രേഖകൾ കൈമാറുന്നതിനായി നിങ്ങളുടെ പരിചരണ സംഘവുമായി ബന്ധപ്പെടുക. ഈ ചാറ്റിൽ മെഡിക്കൽ രേഖകൾ അയക്കരുത്. WhatsApp ഓർമ്മപ്പെടുത്തലുകൾ നിർത്താൻ STOP എന്ന് മറുപടി നൽകുക."

Submit a BODY-only template without variables. Configure only language variants that Meta has approved. WhatsApp is selected only when the patient has no activated app identity (ACTIVE status, activation ID, activation timestamp and verified phone), WhatsApp is enabled, the patient's WhatsApp preference and existing WhatsApp consent are granted, the number is valid, and the number is not opted out. If those checks fail, the request is stored as `MANUAL_FOLLOW_UP` and the coordinator sees the specific reason. The app is preferred and WhatsApp is not sent in parallel. The current webhook processes inbound text and message status events; it does not ingest inbound WhatsApp media. Therefore this template asks the patient to arrange secure submission with the care team rather than implying that a photo sent in WhatsApp will be attached automatically. The app is preferred and WhatsApp is not sent in parallel.
