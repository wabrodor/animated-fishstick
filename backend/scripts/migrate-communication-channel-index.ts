import { connectDatabase, disconnectDatabase } from '../db.js';
import { PatientCommunication } from '../models.js';

/**
 * Replaces the old one-communication-per-care-task index with a per-channel
 * index so a patient can receive both an in-app notification and WhatsApp
 * reminder for the same task. No documents are read, updated, or deleted.
 */
async function migrate(): Promise<void> {
  await connectDatabase();
  const collection = PatientCommunication.collection;
  const indexes = await collection.indexes();

  for (const index of indexes) {
    const keys = Object.keys(index.key ?? {});
    const isOldTaskReminderIndex = Boolean(index.unique)
      && keys.length === 3
      && keys.includes('organizationId')
      && keys.includes('taskId')
      && keys.includes('purpose')
      && !keys.includes('channel')
      && (!index.partialFilterExpression
        || (index.partialFilterExpression as Record<string, unknown>).purpose === 'CARE_TASK_REMINDER');

    if (isOldTaskReminderIndex && index.name) {
      console.log(`Dropping obsolete index ${index.name}; communication records are retained.`);
      await collection.dropIndex(index.name);
    }
  }

  await collection.createIndex(
    { organizationId: 1, taskId: 1, purpose: 1, channel: 1 },
    {
      unique: true,
      partialFilterExpression: { taskId: { $exists: true }, purpose: 'CARE_TASK_REMINDER' },
      name: 'uniq_task_reminder_per_channel',
    },
  );

  console.log('Communication channel index migration completed. No database documents were modified.');
}

migrate()
  .catch((error) => {
    console.error('Communication channel index migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase().catch((error) => console.error('MongoDB disconnect failed:', error));
  });
