import { publicRouter, protectedRouter, isKnownValidationError } from './routes/shared.js';
import './routes/auth-admin.routes.js';
import './routes/patient-auth.routes.js';
import './routes/clinic-admin.routes.js';
import './routes/patient-records.routes.js';
import './routes/patient-portal.routes.js';
import './routes/coordinator-work.routes.js';
import './routes/care-plans.routes.js';
import './routes/apexcare-intake.routes.js';
import './routes/apexcare-coordinator-dashboard.routes.js';
import './routes/medication-review.routes.js';
import './routes/medicine-catalogue.routes.js';
import './routes/medicine-catalogue-research.routes.js';
import './routes/medicine-safety-review.routes.js';
import './routes/apexcare-team.routes.js';
import './routes/appointments.routes.js';
import './routes/expert-opinions.routes.js';
import { platformRouter } from './routes/platform-admin.routes.js';

protectedRouter.use('/platform', platformRouter);

export { publicRouter, protectedRouter, isKnownValidationError };
