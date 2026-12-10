import { Router } from 'express';

import previewRouter from './discord/preview.js';
import importRouter from './discord/import.js';
import syncRouter from './discord/sync.js';
import settingsRouter from './discord/settings.js';
import draftsRouter from './discord/drafts.js';
import messageParseRouter from './discord/messageParse.js';
import messagesRouter from './discord/messages.js';
import roleMappingsRouter from './discord/roleMappings.js';
import parseBatchRouter from './discord/parse-batch.js';
import discoveryRouter from './discord/discovery.js';
import fetchRouter from './discord/fetch.js';
import sourcesRouter from './discord/sources.js';

import correctionRouter from './discord/corrections.js';
import metricsRouter from './discord/metrics.js';
import automationRouter from './discord/automation.js';
import duplicatesRouter, { duplicatesRouter as duplicateCandidatesRouter } from './discord/duplicates.js';

const router = Router();

router.use('/discovery', discoveryRouter);
router.use('/', fetchRouter);
router.use('/sources', sourcesRouter);
router.use('/settings', settingsRouter);
// duplicatesRouter antes de draftsRouter: GET /drafts/duplicate-counts não pode cair no GET /drafts/:id.
router.use('/drafts', duplicatesRouter);
router.use('/drafts', draftsRouter);
router.use('/drafts', correctionRouter);
router.use('/duplicate-candidates', duplicateCandidatesRouter);
router.use('/messages', messageParseRouter);
router.use('/messages', parseBatchRouter);
router.use('/messages', messagesRouter);
// Spec 099: revisão dos ids de role/emoji que o parser aprendeu a observar.
router.use('/role-mappings', roleMappingsRouter);
router.use('/', syncRouter);
router.use('/import-json', previewRouter);
router.use('/import-json', importRouter);
router.use('/metrics', metricsRouter);
router.use('/automation', automationRouter);

export default router;
