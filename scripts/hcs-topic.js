// Create the HCS audit topic (one-time) and print its ID.
import 'dotenv/config';
import { appendFileSync, readFileSync } from 'node:fs';
import { createAuditTopic } from '../lib/hcs.js';

const envText = readFileSync('.env', 'utf8');
if (/^HCS_TOPIC_ID=0\.0\.\d+/m.test(envText)) {
  console.log('HCS_TOPIC_ID already in .env, skipping');
  process.exit(0);
}
const topicId = await createAuditTopic();
console.log('audit topic:', topicId);
appendFileSync('.env', `HCS_TOPIC_ID=${topicId}\n`);
