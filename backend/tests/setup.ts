// Tests use isolated filesystem storage and must not inherit a developer's
// S3 selection/credentials from backend/.env. Production runtime config is unchanged.
process.env.DOCUMENT_STORAGE_PROVIDER = 'local';
process.env.PRESCRIPTION_STORAGE_PROVIDER = 'local';
// External provider credentials are never required by the isolated test suite.
process.env.WHATSAPP_ENABLED = 'false';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test-phone-number-id';
process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = 'test-business-account-id';
process.env.WHATSAPP_ACCESS_TOKEN = 'test-access-token';
process.env.WHATSAPP_APP_SECRET = 'test-app-secret';
process.env.WHATSAPP_VERIFY_TOKEN = 'test-webhook-verification-token-long-enough';
process.env.WHATSAPP_TEMPLATE_CARE_REMINDER_EN = 'test_care_reminder';
process.env.WHATSAPP_TEMPLATE_CARE_REMINDER_ML = 'test_care_reminder_ml';
